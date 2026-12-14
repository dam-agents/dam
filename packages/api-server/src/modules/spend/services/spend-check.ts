import { match } from "ts-pattern";
import { formatError } from "../../../core/format-error.js";
import { getLogger } from "../../../core/logger.js";
import { emit, EventType, type SpendStoppedWork } from "../../../events.js";
import type { ApiDialect } from "../domain/call.js";
import {
  UNKNOWN_CONNECTION,
  UNKNOWN_MODEL,
  utcDay,
  type DayCounter,
} from "../domain/ledger.js";
import {
  blockOf,
  ceilingCounter,
  countsInCeiling,
  limitCounter,
  limitsOnCall,
  readCeiling,
  readLimit,
  stopOf,
  type CeilingReading,
  type LimitedCall,
  type LimitReading,
  type LimitScope,
  type SpendBlock,
  type OwnerToldWork,
} from "../domain/limits.js";
import {
  CEILING_TEXT,
  refusalFor,
  softLimitText,
  type Refusal,
} from "../domain/refusal.js";
import { payingProvider, unitOf, type SpendUnit } from "../domain/units.js";
import type { DayCounters } from "../infrastructure/day-counters.js";
import type { SpendLimits } from "../infrastructure/spend-limits.js";
import type { SpendLedger } from "../infrastructure/spend-ledger.js";
import type { SpendCeilings } from "../infrastructure/spend-ceilings.js";
import type { AgentPayers } from "./spend-service.js";
import {
  checkedSession,
  type AgentOwners,
  type SessionOwnership,
  type SpendIngest,
  type StartedCall,
} from "./spend-ingest.js";

export type CheckedCall = Omit<StartedCall, "payer"> & {
  readonly dialect: ApiDialect;
};

export interface SpendLimitQuestion {
  readonly limitId: string;
  readonly scope: LimitScope;
  readonly unit: SpendUnit;
  readonly day: string;
  readonly amountMicros: number;
  readonly extensions: number;
}

export type SpendVerdict =
  | { readonly verdict: "allow" }
  | {
      readonly verdict: "refuse";
      readonly payer: string;
      readonly reason: SpendBlock;
      readonly response: Refusal;
      readonly questions: readonly SpendLimitQuestion[];
    };

export interface SpendHold {
  readonly reason: SpendBlock;
  readonly ownerSub: string;
  readonly questions: readonly SpendLimitQuestion[];
}

export interface SpendCheck {
  /* UNIT_BOUNDARY_DESCRIPTION: the payer of a call is decided here from the calling Agent alone, by the api-server's own record of who pays for that Agent, so no field of the request can name who pays or whose limits count the call. */
  checkCall(call: CheckedCall): Promise<SpendVerdict>;
  holdFor(input: {
    payer: string;
    caller: string;
    connectionId?: string;
    tellOwner?: OwnerToldWork;
  }): Promise<SpendHold | null>;
}

function questionsOf(
  limits: readonly LimitReading[],
  day: string,
): SpendLimitQuestion[] {
  return limits
    .filter((reading) => reading.state === "reached")
    .map(({ limit }) => ({
      limitId: limit.id,
      scope: limit.scope,
      unit: limit.unit,
      day,
      amountMicros: limit.amountMicros,
      extensions: limit.extensions,
    }));
}

export interface DayTotals {
  spentToday(counter: DayCounter): Promise<number>;
}

export interface GrantedConnections {
  templateOf(agentId: string, connectionId: string): Promise<string | null>;
  ownedTemplateOf(
    ownerSub: string,
    connectionId: string,
  ): Promise<string | null>;
  grantedTo(
    agentId: string,
  ): Promise<readonly { connectionId: string; templateId: string }[]>;
}

export function createDayTotals(deps: {
  counters: DayCounters;
  ledger: SpendLedger;
}): DayTotals {
  return {
    async spentToday(counter) {
      try {
        const counted = await deps.counters.read(counter);
        if (counted !== null) return counted;
        const total = await deps.ledger.total(counter);
        await deps.counters.setIfMissing(counter, total);
        return total;
      } catch (err) {
        getLogger().warn(
          { counter, reason: formatError(err) },
          "spend.counter_read_failed",
        );
        return deps.ledger.total(counter);
      }
    },
  };
}

export function createSpendCheck(deps: {
  limits: SpendLimits;
  ceilings: SpendCeilings;
  totals: DayTotals;
  ledger: SpendLedger;
  ingest: SpendIngest;
  owners: AgentOwners;
  payers: AgentPayers;
  sessions: SessionOwnership;
  connections: GrantedConnections;
  brandName: string;
}): SpendCheck {
  const read = async (
    call: LimitedCall,
    day: string,
  ): Promise<{
    limits: readonly LimitReading[];
    ceiling: CeilingReading | null;
  }> => {
    const [limits, ceiling] = await Promise.all([
      deps.limits.applying(
        {
          agentIds: [...new Set([call.payer, call.caller])],
          ownerSub: call.ownerSub,
        },
        day,
      ),
      countsInCeiling(call.unit)
        ? deps.ceilings.forOwner(call.ownerSub)
        : Promise.resolve(null),
    ]);
    const [readings, ceilingReading] = await Promise.all([
      Promise.all(
        limitsOnCall(limits, call).map(async (limit) =>
          readLimit(
            limit,
            await deps.totals.spentToday(limitCounter(limit, day)),
          ),
        ),
      ),
      ceiling
        ? deps.totals
            .spentToday(ceilingCounter(call.ownerSub, day))
            .then((spent) => readCeiling(ceiling, spent))
        : Promise.resolve(null),
    ]);
    return { limits: readings, ceiling: ceilingReading };
  };

  const tellStopped = (
    call: LimitedCall,
    day: string,
    readings: {
      limits: readonly LimitReading[];
      ceiling: CeilingReading | null;
    },
    work: SpendStoppedWork,
  ) => {
    const stop = stopOf(readings.ceiling, readings.limits, call.payer);
    if (!stop) return;
    emit({
      type: EventType.SpendWorkStopped,
      ownerSub: call.ownerSub,
      payer: call.payer,
      day,
      level: stop.level,
      near: stop.near,
      work,
    });
  };

  return {
    async checkCall(call) {
      const payer = await deps.payers.payerOf(call.agentId);
      const day = utcDay(call.startedAt);
      const { provider } = payingProvider(call.providers);
      const unit = unitOf(provider);
      const limited: LimitedCall = {
        payer,
        caller: call.agentId,
        ownerSub: call.ownerSub,
        connectionId: call.connectionId,
        unit,
      };
      const readings = await read(limited, day);
      const block = blockOf(readings.ceiling, readings.limits);
      if (block === null) {
        await deps.ingest.callStarted({ ...call, payer });
        return { verdict: "allow" };
      }
      tellStopped(limited, day, readings, {
        kind: "call",
        agentId: call.agentId,
        sessionId: call.sessionId,
      });

      await deps.ledger
        .addRefusal({
          day,
          payer,
          ownerSub: call.ownerSub,
          connectionId: call.connectionId ?? UNKNOWN_CONNECTION,
          model: UNKNOWN_MODEL,
          sessionId: await checkedSession(
            deps.sessions,
            call.agentId,
            call.sessionId,
          ),
          callingAgentId: call.agentId,
          provider,
          unit,
        })
        .catch((err: unknown) =>
          getLogger().warn(
            { callId: call.callId, reason: formatError(err) },
            "spend.refusal_not_counted",
          ),
        );
      return match(block)
        .with("ceiling", (): SpendVerdict => ({
          verdict: "refuse",
          payer,
          reason: "ceiling",
          response: refusalFor(
            { dialect: call.dialect, provider },
            CEILING_TEXT,
            call.startedAt,
          ),
          questions: [],
        }))
        .with("limit", (): SpendVerdict => ({
          verdict: "refuse",
          payer,
          reason: "limit",
          response: refusalFor(
            { dialect: call.dialect, provider },
            softLimitText(deps.brandName),
            call.startedAt,
          ),
          questions: questionsOf(readings.limits, day),
        }))
        .exhaustive();
    },

    async holdFor({ payer, caller, connectionId, tellOwner }) {
      const ownerSub = await deps.owners.ownerOf(payer);
      if (!ownerSub) return null;
      const template = connectionId
        ? await deps.connections.templateOf(caller, connectionId)
        : null;
      const day = utcDay(new Date());
      const limited: LimitedCall = {
        payer,
        caller,
        ownerSub,
        connectionId: template ? (connectionId ?? null) : null,
        unit: template ? unitOf(template) : "usd",
      };
      const readings = await read(limited, day);
      const reason = blockOf(readings.ceiling, readings.limits);
      if (reason === null) return null;
      if (tellOwner) tellStopped(limited, day, readings, tellOwner);
      return {
        reason,
        ownerSub,
        questions: reason === "limit" ? questionsOf(readings.limits, day) : [],
      };
    },
  };
}
