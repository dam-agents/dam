/**
 * TEST_OVERVIEW: the spend of a sub-agent, on a real database, read through
 * the real ledger and limit queries. The unit suite proves which counters a
 * call moves and which limits count it, with counters kept in memory; what
 * only a real server can show is that the SQL agrees. The total the ledger
 * sums for a counter is the total of the calls that move that counter, so a
 * counter rebuilt from the ledger equals one moved call by call. A sub-agent's
 * calls are in its own total and in its parent's, once each, and in no other
 * Agent's. The limits read for a sub-agent's call are its own, its parent's
 * and the owner's, and never another Agent's.
 *
 * Run by `mise run //packages/api-server:test:sub-agent-spend` against a
 * disposable database with this branch's migrations applied.
 */
import { createDb } from "db";
import {
  dayCountersOf,
  utcDay,
  type CallAmounts,
  type DayCounter,
  type SpendRow,
} from "../src/modules/spend/domain/ledger.js";
import { createSpendLedger } from "../src/modules/spend/infrastructure/spend-ledger.js";
import { createSpendLimits } from "../src/modules/spend/infrastructure/spend-limits.js";

const url = process.env.SUB_AGENT_SPEND_DATABASE_URL;
if (!url) {
  process.stderr.write(
    "SUB_AGENT_SPEND_DATABASE_URL must point at a disposable database with the migrations applied\n",
  );
  process.exit(2);
}

const { db, sql: client } = createDb(url, { poolMax: 4 });
const ledger = createSpendLedger(db);
const limits = createSpendLimits(db);

const failures: string[] = [];
let checked = 0;

function check(name: string, ok: boolean, detail = ""): void {
  checked += 1;
  if (ok) process.stdout.write(`  ok   ${name}\n`);
  else {
    failures.push(`${name}${detail ? `: ${detail}` : ""}`);
    process.stdout.write(`  FAIL ${name}${detail ? `: ${detail}` : ""}\n`);
  }
}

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

async function main(): Promise<void> {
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
  const moved = new Map<string, { counter: DayCounter; total: number }>();
  for (const [row, cost] of calls) {
    await ledger.add(row, amounts(cost), cost);
    for (const counter of dayCountersOf(row)) {
      const entry = moved.get(keyOf(counter)) ?? { counter, total: 0 };
      entry.total += cost;
      moved.set(keyOf(counter), entry);
    }
  }

  const disagree: string[] = [];
  for (const { counter, total } of moved.values()) {
    const summed = await ledger.total(counter);
    if (summed !== total)
      disagree.push(`${keyOf(counter)}: summed ${summed}, moved ${total}`);
  }
  check(
    `the ledger sums each of ${String(moved.size)} counters to what its calls moved`,
    disagree.length === 0,
    disagree.join("; "),
  );

  const agentTotal = (agentId: string) =>
    ledger.total({ scope: "agent", day: DAY, agentId, unit: "usd" });
  check(
    "a sub-agent's total is its own calls",
    (await agentTotal(SUB)) === 2.25 * DOLLAR,
    String(await agentTotal(SUB)),
  );
  check(
    "a parent's total is its own calls and its sub-agents', each once",
    (await agentTotal(PARENT)) === 6.75 * DOLLAR,
    String(await agentTotal(PARENT)),
  );
  check(
    "a sibling's and another Agent's totals hold no call of the sub-agent",
    (await agentTotal(SIBLING)) === 1 * DOLLAR &&
      (await agentTotal(ALONE)) === 5 * DOLLAR,
  );
  check(
    "a sub-agent's total on one Connection is its calls there",
    (await ledger.total({
      scope: "connection",
      day: DAY,
      agentId: SUB,
      connectionId: PLAN,
    })) ===
      0.25 * DOLLAR &&
      (await ledger.total({
        scope: "connection",
        day: DAY,
        agentId: PARENT,
        connectionId: PLAN,
      })) ===
        0.25 * DOLLAR,
  );
  check(
    "the owner's total counts every call of the owner once",
    (await ledger.total({
      scope: "owner",
      day: DAY,
      ownerSub: OWNER,
      unit: "usd",
    })) ===
      11.75 * DOLLAR,
  );

  const byConnection = async (agentId: string) =>
    Object.fromEntries(
      (await ledger.byConnection({ ownerSub: OWNER, agentId, day: DAY })).map(
        (total) => [total.connectionId, total.costMicros],
      ),
    );
  check(
    "a sub-agent's spend by Connection is its own",
    JSON.stringify(await byConnection(SUB)) ===
      JSON.stringify({ [KEY]: 2 * DOLLAR, [PLAN]: 0.25 * DOLLAR }),
    JSON.stringify(await byConnection(SUB)),
  );
  check(
    "a parent's spend by Connection holds its sub-agents' too",
    JSON.stringify(await byConnection(PARENT)) ===
      JSON.stringify({ [KEY]: 6.5 * DOLLAR, [PLAN]: 0.25 * DOLLAR }),
    JSON.stringify(await byConnection(PARENT)),
  );

  await ledger.addRefusal(call(SUB, PARENT, KEY));
  const refusedFor = async (agentIds: readonly string[] | null) =>
    (await ledger.refusals({ ownerSub: OWNER, agentIds, day: DAY }))
      .map(
        (refusal) =>
          `${refusal.callingAgentId} paid by ${refusal.payerAgentId}`,
      )
      .join(", ");
  const subs = `${SUB} paid by ${PARENT}`;
  check(
    "a refused call of a sub-agent is read for the sub-agent and for its parent",
    (await refusedFor([SUB])) === subs &&
      (await refusedFor([PARENT])) === subs &&
      (await refusedFor(null)) === subs,
  );
  check(
    "and for no other Agent",
    (await refusedFor([SIBLING, ALONE])) === "",
    await refusedFor([SIBLING, ALONE]),
  );

  const set = (ownerSub: string, agentId: string | null, dollars: number) =>
    limits.set({
      ownerSub,
      scope: agentId === null ? { kind: "owner" } : { kind: "agent", agentId },
      unit: "usd",
      amountMicros: dollars * DOLLAR,
    });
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
  const applying = async (agentIds: readonly string[]) =>
    (await limits.applying({ agentIds, ownerSub: OWNER }, DAY))
      .map(
        ({ scope, amountMicros }) =>
          `${scope.kind}${"agentId" in scope ? `:${scope.agentId}` : ""}=${String(amountMicros / DOLLAR)}`,
      )
      .sort()
      .join(" ");
  check(
    "the limits read for a sub-agent's call are its own, its parent's and the owner's",
    (await applying([PARENT, SUB])) ===
      `agent:${PARENT}=10 agent:${SUB}=2 connection:${SUB}=1 owner=50`,
    await applying([PARENT, SUB]),
  );
  check(
    "the limits read for a parent's own call hold none of its sub-agent's",
    (await applying([PARENT])) === `agent:${PARENT}=10 owner=50`,
    await applying([PARENT]),
  );
  check(
    "with no Agent named, only the owner's limits for all agents are read",
    (await applying([])) === "owner=50",
    await applying([]),
  );

  await set(OWNER, SUB, 1_000);
  check(
    "a changed limit on a sub-agent replaces the one it had",
    (await applying([SUB])) ===
      `agent:${SUB}=1000 connection:${SUB}=1 owner=50`,
    await applying([SUB]),
  );
  await limits.clear(OWNER, { kind: "agent", agentId: SUB });
  check(
    "a cleared limit on a sub-agent is gone, and its parent's stays",
    (await applying([PARENT, SUB])) ===
      `agent:${PARENT}=10 connection:${SUB}=1 owner=50`,
    await applying([PARENT, SUB]),
  );
}

main()
  .then(async () => {
    await client.end();
    if (failures.length > 0) {
      process.stdout.write(`\n${checked - failures.length}/${checked} ok\n`);
      for (const failure of failures)
        process.stderr.write(`  FAIL ${failure}\n`);
      process.exit(1);
    }
    process.stdout.write(`\n${checked} checks ok\n`);
  })
  .catch(async (err: unknown) => {
    await client.end().catch(() => {});
    process.stderr.write(
      `${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
    );
    process.exit(1);
  });
