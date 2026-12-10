import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "db";
import {
  dayCountersOf,
  utcDay,
  type CallAmounts,
  type DayCounter,
  type SpendRow,
} from "../../modules/spend/domain/ledger.js";
import { createSpendLedger } from "../../modules/spend/infrastructure/spend-ledger.js";
import { createSpendLimits } from "../../modules/spend/infrastructure/spend-limits.js";
import { freshDatabase, type FreshDatabase } from "./fresh-database.js";

// TEST_OVERVIEW: the spend of a sub-agent, on a real database, read through the real ledger and limit queries. The unit suite proves which counters a call moves and which limits count it, with counters kept in memory; what only a real server can show is that the SQL agrees. The total the ledger sums for a counter is the total of the calls that move that counter, so a counter rebuilt from the ledger equals one moved call by call. A sub-agent's calls are in its own total and in its parent's, once each, and in no other Agent's. The limits read for a sub-agent's call are its own, its parent's and the owner's, and never another Agent's.

const OWNER = "sub-agent-spend-check-owner";
const OTHER_OWNER = "sub-agent-spend-check-other-owner";
const PARENT = "sub-agent-spend-check-parent";
const SUB = "sub-agent-spend-check-sub";
const SIBLING = "sub-agent-spend-check-sibling";
const ALONE = "sub-agent-spend-check-alone";
const STRANGER = "sub-agent-spend-check-stranger";
const KEY = "sub-agent-spend-check-key";
const PLAN = "sub-agent-spend-check-plan";
const DAY = utcDay(new Date());
const DOLLAR = 1_000_000;

let database: FreshDatabase;
let connections: ReturnType<typeof createDb>;
let ledger: ReturnType<typeof createSpendLedger>;
let limits: ReturnType<typeof createSpendLimits>;

beforeAll(async () => {
  database = await freshDatabase();
  connections = createDb(database.url, { poolMax: 4 });
  ledger = createSpendLedger(connections.db);
  limits = createSpendLimits(connections.db);
});

afterAll(async () => {
  await connections?.sql.end({ timeout: 5 });
  await database?.drop();
});

const keyOf = (counter: DayCounter) =>
  JSON.stringify(
    Object.entries(counter).sort(([a], [b]) => a.localeCompare(b)),
  );

const amounts = (costMicros: number): CallAmounts => ({
  costMicros,
  uncachedInputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWrite5mTokens: 0,
  cacheWrite1hTokens: 0,
  webSearches: 0,
  calls: 1,
  estimatedCalls: 0,
  awaitingCalls: 0,
  durationMs: 0,
});

const call = (
  caller: string,
  payer: string,
  connectionId: string,
  ownerSub = OWNER,
): SpendRow => ({
  day: DAY,
  payer,
  ownerSub,
  connectionId,
  model: "a-model",
  sessionId: `session-of-${caller}`,
  callingAgentId: caller,
  provider: "anthropic",
  unit: "usd",
});

describe("the ledger", () => {
  const moved = new Map<string, { counter: DayCounter; total: number }>();

  beforeAll(async () => {
    /* UNIT_BOUNDARY_DESCRIPTION: the calls of one day: the parent's own, two sub-agents' that the parent pays for, on two Connections, an Agent with no sub-agent, an older row that names no calling Agent, and another owner's Agent. Each is also added to the counters it moves, in memory, as the platform moves them call by call. */
    const calls: [SpendRow, number][] = [
      [call(PARENT, PARENT, KEY), 3 * DOLLAR],
      [call(SUB, PARENT, KEY), 2 * DOLLAR],
      [call(SUB, PARENT, PLAN), 0.25 * DOLLAR],
      [call(SIBLING, PARENT, KEY), 1 * DOLLAR],
      [call(ALONE, ALONE, KEY), 5 * DOLLAR],
      [call("", PARENT, KEY), 0.5 * DOLLAR],
      [call(STRANGER, STRANGER, KEY, OTHER_OWNER), 7 * DOLLAR],
    ];
    for (const [row, cost] of calls) {
      await ledger.add(row, amounts(cost), cost);
      for (const counter of dayCountersOf(row)) {
        const entry = moved.get(keyOf(counter)) ?? { counter, total: 0 };
        entry.total += cost;
        moved.set(keyOf(counter), entry);
      }
    }
  });

  it("the ledger sums each counter to what its calls moved", async () => {
    expect(moved.size).toBeGreaterThan(0);
    const disagree: string[] = [];
    for (const { counter, total } of moved.values()) {
      const summed = await ledger.total(counter);
      if (summed !== total)
        disagree.push(`${keyOf(counter)}: summed ${summed}, moved ${total}`);
    }
    expect(disagree, `of ${String(moved.size)} counters`).toEqual([]);
  });

  const agentTotal = (agentId: string) =>
    ledger.total({ scope: "agent", day: DAY, agentId, unit: "usd" });

  it("a sub-agent's total is its own calls", async () => {
    expect(await agentTotal(SUB)).toBe(2.25 * DOLLAR);
  });

  it("a parent's total is its own calls and its sub-agents', each once", async () => {
    expect(await agentTotal(PARENT)).toBe(6.75 * DOLLAR);
  });

  it("a sibling's and another Agent's totals hold no call of the sub-agent", async () => {
    expect(await agentTotal(SIBLING)).toBe(1 * DOLLAR);
    expect(await agentTotal(ALONE)).toBe(5 * DOLLAR);
  });

  it("a sub-agent's total on one Connection is its calls there", async () => {
    expect(
      await ledger.total({
        scope: "connection",
        day: DAY,
        agentId: SUB,
        connectionId: PLAN,
      }),
    ).toBe(0.25 * DOLLAR);
    expect(
      await ledger.total({
        scope: "connection",
        day: DAY,
        agentId: PARENT,
        connectionId: PLAN,
      }),
    ).toBe(0.25 * DOLLAR);
  });

  it("the owner's total counts every call of the owner once", async () => {
    expect(
      await ledger.total({
        scope: "owner",
        day: DAY,
        ownerSub: OWNER,
        unit: "usd",
      }),
    ).toBe(11.75 * DOLLAR);
  });

  const byConnection = async (agentId: string) =>
    (await ledger.byConnection({ ownerSub: OWNER, agentId, day: DAY })).map(
      (total) => [total.connectionId, total.costMicros],
    );

  it("a sub-agent's spend by Connection is its own", async () => {
    expect(await byConnection(SUB)).toStrictEqual([
      [KEY, 2 * DOLLAR],
      [PLAN, 0.25 * DOLLAR],
    ]);
  });

  it("a parent's spend by Connection holds its sub-agents' too", async () => {
    expect(await byConnection(PARENT)).toStrictEqual([
      [KEY, 6.5 * DOLLAR],
      [PLAN, 0.25 * DOLLAR],
    ]);
  });
});

describe("a refused call", () => {
  const refusedFor = async (agentIds: readonly string[] | null) =>
    (await ledger.refusals({ ownerSub: OWNER, agentIds, day: DAY }))
      .map(
        (refusal) =>
          `${refusal.callingAgentId} paid by ${refusal.payerAgentId}`,
      )
      .join(", ");
  const subs = `${SUB} paid by ${PARENT}`;

  beforeAll(async () => {
    await ledger.addRefusal(call(SUB, PARENT, KEY));
  });

  it("a refused call of a sub-agent is read for the sub-agent and for its parent", async () => {
    expect(await refusedFor([SUB])).toBe(subs);
    expect(await refusedFor([PARENT])).toBe(subs);
    expect(await refusedFor(null)).toBe(subs);
  });

  it("and for no other Agent", async () => {
    expect(await refusedFor([SIBLING, ALONE])).toBe("");
  });
});

describe("the limits", () => {
  const set = (ownerSub: string, agentId: string | null, dollars: number) =>
    limits.set({
      ownerSub,
      scope: agentId === null ? { kind: "owner" } : { kind: "agent", agentId },
      unit: "usd",
      amountMicros: dollars * DOLLAR,
    });
  const applying = async (agentIds: readonly string[]) =>
    (await limits.applying({ agentIds, ownerSub: OWNER }, DAY))
      .map(
        ({ scope, amountMicros }) =>
          `${scope.kind}${"agentId" in scope ? `:${scope.agentId}` : ""}=${String(amountMicros / DOLLAR)}`,
      )
      .sort()
      .join(" ");

  beforeAll(async () => {
    await set(OWNER, null, 50);
    await set(OWNER, PARENT, 10);
    await set(OWNER, SUB, 2);
    await set(OWNER, SIBLING, 3);
    await set(OWNER, ALONE, 4);
    await set(OTHER_OWNER, STRANGER, 5);
    await limits.set({
      ownerSub: OWNER,
      scope: { kind: "connection", agentId: SUB, connectionId: PLAN },
      unit: "usd",
      amountMicros: 1 * DOLLAR,
    });
  });

  it("the limits read for a sub-agent's call are its own, its parent's and the owner's", async () => {
    expect(await applying([PARENT, SUB])).toBe(
      `agent:${PARENT}=10 agent:${SUB}=2 connection:${SUB}=1 owner=50`,
    );
  });

  it("the limits read for a parent's own call hold none of its sub-agent's", async () => {
    expect(await applying([PARENT])).toBe(`agent:${PARENT}=10 owner=50`);
  });

  it("with no Agent named, only the owner's limits for all agents are read", async () => {
    expect(await applying([])).toBe("owner=50");
  });

  it("a changed limit on a sub-agent replaces the one it had", async () => {
    await set(OWNER, SUB, 1_000);
    expect(await applying([SUB])).toBe(
      `agent:${SUB}=1000 connection:${SUB}=1 owner=50`,
    );
  });

  it("a cleared limit on a sub-agent is gone, and its parent's stays", async () => {
    await limits.clear(OWNER, { kind: "agent", agentId: SUB });
    expect(await applying([PARENT, SUB])).toBe(
      `agent:${PARENT}=10 connection:${SUB}=1 owner=50`,
    );
  });
});
