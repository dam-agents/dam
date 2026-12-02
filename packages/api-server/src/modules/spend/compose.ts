import type { Meter } from "@opentelemetry/api";
import type { Db } from "db";
import type { Redis } from "ioredis";
import { exhaustMap, timer, type Subscription } from "rxjs";
import { CALL_ROWS_RETENTION_DAYS, type SpendService } from "api-server-api";
import { formatError } from "../../core/format-error.js";
import { getLogger } from "../../core/logger.js";
import {
  deployPricedProviders,
  LISTED_PROVIDERS,
  type PriceBook,
} from "./domain/prices.js";
import { loadAnthropicPriceTable } from "./infrastructure/anthropic-price-table.js";
import { createRedisCallStates } from "./infrastructure/call-states.js";
import { createRedisDayCounters } from "./infrastructure/day-counters.js";
import {
  dollarsToMicros,
  operatorPrices,
  type OperatorPriceInput,
} from "./infrastructure/operator-prices.js";
import { PLATFORM_SEARCH_CONNECTION } from "./domain/ledger.js";
import { createLastKnownNames } from "./infrastructure/last-known-names.js";
import { createOtelPriceMetrics } from "./infrastructure/price-metrics.js";
import {
  createModelInfoPriceFetch,
  hasPriceListing,
} from "./infrastructure/model-info-prices.js";
import { createProviderPriceStore } from "./infrastructure/provider-prices.js";
import { createLivePriceBook } from "./infrastructure/price-book.js";
import { startReadPricesOnConnectionSaga } from "./sagas/read-prices-on-connection.js";
import { createCountDay } from "./services/count-day.js";
import { createRepricer } from "./services/reprice.js";
import {
  createPriceReader,
  type PriceReader,
  type PricedConnections,
} from "./services/price-reader.js";
import { createSpendLedger } from "./infrastructure/spend-ledger.js";
import { createSpendLimits } from "./infrastructure/spend-limits.js";
import { createSpendCeilingStore } from "./infrastructure/spend-ceilings.js";
import {
  startExtendOnContinueSaga,
  type SpendQuestions,
} from "./sagas/extend-on-continue.js";
import { startDropConnectionLimitsSaga } from "./sagas/drop-connection-limits.js";
import { startKeepLastKnownNameSaga } from "./sagas/keep-last-known-name.js";
import {
  createDayTotals,
  createSpendCheck,
  type GrantedConnections,
  type SpendCheck,
} from "./services/spend-check.js";
import {
  createSpendIngest,
  type AgentOwners,
  type SessionOwnership,
  type SpendIngest,
} from "./services/spend-ingest.js";
import {
  createSpendService,
  type AgentNames,
  type AgentPayers,
  type ConnectionNames,
  type InvocationTasks,
  type OwnedAgentAges,
  type SessionCategories,
  type SpendQuestionCloser,
} from "./services/spend-service.js";
import type { SpawnedSubAgents } from "./services/session-spend.js";
import {
  createAgentSpend,
  type AgentSpendReader,
} from "./services/agent-spend.js";
import {
  createSpendCeilingsAdmin,
  type CeilingUsers,
  type SpendCeilingsForOperator,
} from "./services/spend-ceilings-admin.js";

const PRICE_BOOK_RELOAD_MS = 60_000;

function fixedPrices(
  priceOverrides: readonly OperatorPriceInput[],
): Omit<PriceBook, "lists"> {
  return {
    operatorPrices: operatorPrices(priceOverrides),
    anthropicTable: loadAnthropicPriceTable(),
  };
}

export interface SpendSystem {
  ingest: SpendIngest;
  prices: PriceReader;
  readAllPrices(): Promise<void>;
  readPricesIfEmpty(): Promise<void>;
  repriceDeployPriced(): Promise<void>;
  readPricesSaga: Subscription;
  priceBookReload: Subscription;
  openCalls(agentId: string): Promise<number>;
  check: SpendCheck;
  extendSaga: Subscription;
  lastKnownNameSaga: Subscription;
  connectionLimitsSaga: Subscription;
  agentSpend: AgentSpendReader;
  callRowsRetentionTick(): Promise<void>;
  forOwner(deps: {
    ownerSub: string;
    agentBinding: readonly string[] | "*";
    isAgentOwnedBy(agentId: string, ownerSub: string): Promise<boolean>;
  }): SpendService;
  ceilingsForOperator: SpendCeilingsForOperator;
}

const PLATFORM_SEARCH_NAME = "Web search";

export function composeSpendSystem(deps: {
  db: Db;
  redis: Redis;
  meter: Meter;
  priceOverrides: readonly OperatorPriceInput[];
  /* UNIT_BOUNDARY_DESCRIPTION: the install's price of one platform search, in dollars. */
  platformSearchDollars: number;
  owners: AgentOwners;
  payers: AgentPayers;
  questions: SpendQuestions & SpendQuestionCloser;
  connections: GrantedConnections;
  users: CeilingUsers;
  defaultCeilingMicros: number | null;
  brandName: string;
  connectionNames: ConnectionNames;
  agentNames: AgentNames;
  invocationTasks: InvocationTasks;
  ownedAgents: OwnedAgentAges;
  sessions: SessionOwnership & SessionCategories;
  subAgents: SpawnedSubAgents;
  telemetryStoreOn: boolean;
  pricedConnections: PricedConnections;
}): SpendSystem {
  const ledger = createSpendLedger(deps.db);
  const counters = createRedisDayCounters(deps.redis);
  const limits = createSpendLimits(deps.db);
  const lastKnownNames = createLastKnownNames(deps.db);
  const ceilings = createSpendCeilingStore({
    db: deps.db,
    defaultMicros: deps.defaultCeilingMicros,
  });
  const totals = createDayTotals({ counters, ledger });
  let startedAt: Promise<Date> | null = null;
  const meteringStart = () =>
    (startedAt ??= ledger.meteringStart().catch((error: unknown) => {
      startedAt = null;
      throw error;
    }));
  const calls = createRedisCallStates(deps.redis);
  const fixed = fixedPrices(deps.priceOverrides);
  const metrics = createOtelPriceMetrics(deps.meter);
  const priceStore = createProviderPriceStore(deps.db);
  const priceBook = createLivePriceBook({
    fixed,
    store: priceStore,
    providers: LISTED_PROVIDERS,
  });
  const repricer = createRepricer({
    ledger,
    calls,
    countDay: createCountDay({ counters, ledger }),
    priceBook: () => priceBook.current(),
    metrics,
  });
  const prices = createPriceReader({
    connections: deps.pricedConnections,
    fetch: createModelInfoPriceFetch(),
    store: priceStore,
    operatorPrices: fixed.operatorPrices,
    metrics,
    onWritten: async ({ full }) => {
      await priceBook.reload();
      for (const provider of LISTED_PROVIDERS) {
        await repricer.repriceAwaiting(provider);
        if (full) await repricer.backfill(provider);
      }
    },
  });
  const ingest = createSpendIngest({
    priceBook: () => priceBook.current(),
    calls,
    ledger,
    counters,
    owners: deps.owners,
    sessions: deps.sessions,
    metrics,
    prices,
    platformSearchMicros: dollarsToMicros(deps.platformSearchDollars),
  });
  return {
    ingest,
    prices,
    async readAllPrices() {
      for (const provider of LISTED_PROVIDERS) await prices.readAll(provider);
    },
    async readPricesIfEmpty() {
      for (const provider of LISTED_PROVIDERS)
        await prices.readAllIfEmpty(provider);
    },
    async repriceDeployPriced() {
      for (const provider of deployPricedProviders(priceBook.current())) {
        await repricer.repriceAwaiting(provider);
        await repricer.repriceGuesses(provider);
      }
    },
    readPricesSaga: startReadPricesOnConnectionSaga({
      reader: prices,
      hasPriceListing,
    }),
    priceBookReload: timer(0, PRICE_BOOK_RELOAD_MS)
      .pipe(
        exhaustMap(() =>
          priceBook
            .reload()
            .catch((err: unknown) =>
              getLogger().warn(
                { reason: formatError(err) },
                "spend.price_book_not_reloaded",
              ),
            ),
        ),
      )
      .subscribe(),
    openCalls: (agentId) => calls.openCount(agentId),
    agentSpend: createAgentSpend({
      ledger,
      payers: deps.payers,
      owners: deps.owners,
      subAgents: deps.subAgents,
      meteringStart,
    }),
    async callRowsRetentionTick() {
      const deleted = await ledger.deleteCallsBefore(
        new Date(Date.now() - CALL_ROWS_RETENTION_DAYS * 86_400_000),
      );
      if (deleted > 0)
        getLogger().info(
          { deleted, days: CALL_ROWS_RETENTION_DAYS },
          "spend.call_rows_deleted",
        );
    },
    check: createSpendCheck({
      limits,
      ceilings,
      totals,
      ledger,
      ingest,
      owners: deps.owners,
      sessions: deps.sessions,
      connections: deps.connections,
      brandName: deps.brandName,
    }),
    extendSaga: startExtendOnContinueSaga({
      questions: deps.questions,
      limits,
    }),
    lastKnownNameSaga: startKeepLastKnownNameSaga({ names: lastKnownNames }),
    connectionLimitsSaga: startDropConnectionLimitsSaga({
      limits,
      questions: deps.questions,
    }),
    forOwner: (owner) =>
      createSpendService({
        ledger,
        limits,
        ceilings,
        totals,
        connections: deps.connections,
        questions: deps.questions,
        payers: deps.payers,
        sessions: deps.sessions,
        subAgents: deps.subAgents,
        meteringStart,
        connectionNames: async () =>
          new Map([
            ...(await deps.connectionNames.namesOf(owner.ownerSub)),
            [PLATFORM_SEARCH_CONNECTION, PLATFORM_SEARCH_NAME],
          ]),
        liveAgentNames: () => deps.agentNames.namesOf(owner.ownerSub),
        lastKnownNames: (agentIds) =>
          lastKnownNames.namesOf(owner.ownerSub, agentIds),
        invocationTasks: (agentIds) =>
          deps.invocationTasks.tasksOf(owner.ownerSub, agentIds),
        ownedAgentCreatedBefore: (at) =>
          deps.ownedAgents.anyCreatedBefore(owner.ownerSub, at),
        telemetryStoreOn: deps.telemetryStoreOn,
        ...owner,
      }),
    ceilingsForOperator: createSpendCeilingsAdmin({
      store: ceilings,
      users: deps.users,
      defaultMicros: deps.defaultCeilingMicros,
    }),
  };
}

export function createSpendLimitsCleanupHook(
  db: Db,
): (agentId: string) => Promise<void> {
  const limits = createSpendLimits(db);
  return (agentId) => limits.deleteForAgent(agentId);
}

export function listSpendLimitAgentIds(db: Db): Promise<string[]> {
  return createSpendLimits(db).listAgentIds();
}
