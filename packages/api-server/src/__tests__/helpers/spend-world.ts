import type { SpendConnectionTotal } from "api-server-api";

import {
  dayCountersOf,
  utcDay,
  type DayCounter,
  type SpendRow,
} from "../../modules/spend/domain/ledger.js";
import {
  sameScope,
  type LimitScope,
  type SpendLimit,
} from "../../modules/spend/domain/limits.js";
import type { DayRefusal } from "../../modules/spend/domain/stopped.js";
import type { DayCounters } from "../../modules/spend/infrastructure/day-counters.js";
import type { SpendLedger } from "../../modules/spend/infrastructure/spend-ledger.js";
import type { SpendLimits } from "../../modules/spend/infrastructure/spend-limits.js";
import type {
  DayTotals,
  GrantedConnections,
} from "../../modules/spend/services/spend-check.js";

export const DOLLAR = 1_000_000;

const keyOf = (counter: DayCounter) =>
  JSON.stringify(
    Object.entries(counter).sort(([a], [b]) => a.localeCompare(b)),
  );

/* UNIT_BOUNDARY_DESCRIPTION: one owner's spend in memory, for the tests of the spend gate and the spend service. `parents` names each sub-agent's parent, which pays for its calls; `granted` names the Connections each Agent holds, by template. A call spent here moves the day counters the real ledger row moves, and the limits are read as the real store reads them: the owner's limits for all agents, and the limits set on the Agents named. A call the spend intake books lands in the same ledger and moves the same counters. */
export function spendWorld(input: {
  owner: string;
  parents: Readonly<Record<string, string>>;
  granted: Readonly<Record<string, Readonly<Record<string, string>>>>;
}) {
  const { owner, parents, granted } = input;
  const day = utcDay(new Date());
  const stored: SpendLimit[] = [];
  const counters = new Map<string, number>();
  const spent: (SpendRow & { costMicros: number })[] = [];
  const refusals: DayRefusal[] = [];
  const closedQuestions: string[] = [];
  let ids = 0;

  const payerOf = (agentId: string) => parents[agentId] ?? agentId;

  const rowOf = (caller: string, connectionId: string): SpendRow => ({
    day,
    payer: payerOf(caller),
    ownerSub: owner,
    connectionId,
    model: "a-model",
    sessionId: "",
    callingAgentId: caller,
    provider: granted[caller]?.[connectionId] ?? "anthropic",
    unit: "usd",
  });

  const limits: SpendLimits = {
    applying: async ({ agentIds, ownerSub }) =>
      stored.filter(
        (limit) =>
          limit.ownerSub === ownerSub &&
          (!("agentId" in limit.scope) ||
            agentIds.includes(limit.scope.agentId)),
      ),
    set: async ({ ownerSub, scope, unit, amountMicros }) => {
      const at = stored.findIndex((limit) => sameScope(limit.scope, scope));
      const id = at >= 0 ? stored[at]!.id : `limit-${String(++ids)}`;
      const limit = { id, ownerSub, scope, unit, amountMicros, extensions: 0 };
      if (at >= 0) stored[at] = limit;
      else stored.push(limit);
      return id;
    },
    clear: async (_ownerSub, scope) => {
      const at = stored.findIndex((limit) => sameScope(limit.scope, scope));
      if (at < 0) return null;
      return stored.splice(at, 1)[0]!.id;
    },
    extend: async () => {
      throw new Error("this test continues no limit");
    },
    deleteForConnection: async () => {
      throw new Error("this test deletes no Connection");
    },
  };

  const totals: DayTotals = {
    spentToday: async (counter) => counters.get(keyOf(counter)) ?? 0,
  };

  const dayCounters: DayCounters = {
    read: async (counter) => counters.get(keyOf(counter)) ?? 0,
    addIfPresent: async (counter, deltaMicros) => {
      const key = keyOf(counter);
      counters.set(key, (counters.get(key) ?? 0) + deltaMicros);
      return true;
    },
    setIfMissing: async () => {},
    drop: async () => {},
  };

  const connections: GrantedConnections = {
    templateOf: async (agentId, connectionId) =>
      granted[agentId]?.[connectionId] ?? null,
    ownedTemplateOf: async () => null,
    grantedTo: async (agentId) =>
      Object.entries(granted[agentId] ?? {}).map(
        ([connectionId, templateId]) => ({ connectionId, templateId }),
      ),
  };

  const ledger = {
    add: async (row: SpendRow, delta: { costMicros: number }) => {
      spent.push({ ...row, costMicros: delta.costMicros });
    },
    putCall: async () => {},
    total: async () => 0,
    addRefusal: async (row: SpendRow) => {
      refusals.push({
        payerAgentId: row.payer,
        callingAgentId: row.callingAgentId,
        connectionId: row.connectionId,
        sessionId: row.sessionId,
        unit: row.unit,
      });
    },
    refusals: async ({ agentIds }: { agentIds: readonly string[] | null }) =>
      refusals.filter(
        (refusal) =>
          agentIds === null ||
          agentIds.includes(refusal.payerAgentId) ||
          agentIds.includes(refusal.callingAgentId),
      ),
    daily: async () => [],
    byConnection: async ({ agentId }: { agentId: string | null }) =>
      spent
        .filter(
          (row) =>
            agentId === null ||
            row.payer === agentId ||
            row.callingAgentId === agentId,
        )
        .map((row): SpendConnectionTotal => ({
          connectionId: row.connectionId,
          unit: row.unit,
          costMicros: row.costMicros,
          estimatedCalls: 0,
          awaitingCalls: 0,
        })),
  } as unknown as SpendLedger;

  return {
    day,
    limits,
    totals,
    counters: dayCounters,
    connections,
    ledger,
    spent,
    payers: { payerOf: async (agentId: string) => payerOf(agentId) },
    questions: {
      closePending: async ({ limitId }: { limitId: string }) => {
        closedQuestions.push(limitId);
      },
    },
    closedQuestions,
    refusals,
    /* UNIT_BOUNDARY_DESCRIPTION: a limit as the owner set it, written straight to the store. */
    given(scope: LimitScope, dollars: number): void {
      stored.push({
        id: `limit-${String(++ids)}`,
        ownerSub: owner,
        scope,
        unit: "usd",
        amountMicros: dollars * DOLLAR,
        extensions: 0,
      });
    },
    /* UNIT_BOUNDARY_DESCRIPTION: a call an Agent made today, counted as the platform counts a ledger row. */
    spend(caller: string, dollars: number, connectionId: string): void {
      const row = rowOf(caller, connectionId);
      spent.push({ ...row, costMicros: dollars * DOLLAR });
      for (const counter of dayCountersOf(row)) {
        const key = keyOf(counter);
        counters.set(key, (counters.get(key) ?? 0) + dollars * DOLLAR);
      }
    },
    /* UNIT_BOUNDARY_DESCRIPTION: a call the gate refused today, recorded as the gate records it. */
    async refuse(caller: string, connectionId: string): Promise<void> {
      await ledger.addRefusal(rowOf(caller, connectionId));
    },
    limitOf(scope: LimitScope): number | null {
      const limit = stored.find((one) => sameScope(one.scope, scope));
      return limit ? limit.amountMicros / DOLLAR : null;
    },
  };
}
