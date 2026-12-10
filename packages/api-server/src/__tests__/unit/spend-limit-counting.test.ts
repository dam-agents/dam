// TEST_OVERVIEW: an Agent's spend limit counts the calls the Agent pays for and the calls it makes. So a sub-agent's call is counted by its own limits and by every limit of the parent that pays for it, and a limit counts a call exactly when that call moves the counter the limit reads. A limit a parent sets for its sub-agent is held to the parent's own limit of the same kind.
import { describe, expect, it } from "vitest";

import {
  dayCountersOf,
  type SpendRow,
} from "../../modules/spend/domain/ledger.js";
import {
  limitCounter,
  limitGiftRefusal,
  limitsOnCall,
  providersBeyond,
  sameKindOn,
  sameScope,
  type LimitedCall,
  type LimitScope,
  type SpendLimit,
} from "../../modules/spend/domain/limits.js";
import type { SpendUnit } from "../../modules/spend/domain/units.js";

const OWNER = "ada";
const PARENT = "builder";
const SUB = "tester";
const OTHER = "scratch";
const KEY = "conn-key";
const OTHER_KEY = "conn-other";
const DAY = "2026-12-10";
const DOLLAR = 1_000_000;

function limit(
  scope: LimitScope,
  amountMicros = 5 * DOLLAR,
  unit: SpendUnit = "usd",
): SpendLimit {
  return {
    id: JSON.stringify(scope),
    ownerSub: OWNER,
    scope,
    unit,
    amountMicros,
    extensions: 0,
  };
}

const call = (
  payer: string,
  caller: string,
  connectionId: string | null = KEY,
): LimitedCall => ({
  payer,
  caller,
  ownerSub: OWNER,
  connectionId,
  unit: "usd",
});

const row = (payer: string, callingAgentId: string): SpendRow => ({
  day: DAY,
  payer,
  ownerSub: OWNER,
  connectionId: KEY,
  model: "a-model",
  sessionId: "a-session",
  callingAgentId,
  provider: "a-provider",
  unit: "usd",
});

const keyOf = (value: object) =>
  JSON.stringify(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));

const EVERY_SCOPE: readonly LimitScope[] = [
  ...[PARENT, SUB, OTHER].flatMap((agentId): LimitScope[] => [
    { kind: "agent", agentId },
    { kind: "connection", agentId, connectionId: KEY },
    { kind: "connection", agentId, connectionId: OTHER_KEY },
  ]),
  { kind: "owner" },
  { kind: "owner-connection", connectionId: KEY },
  { kind: "owner-connection", connectionId: OTHER_KEY },
];

const sorted = (scopes: readonly LimitScope[]) =>
  [...scopes].sort((a, b) => keyOf(a).localeCompare(keyOf(b)));

const counted = (payer: string, caller: string) =>
  sorted(
    limitsOnCall(
      EVERY_SCOPE.map((scope) => limit(scope)),
      call(payer, caller),
    ).map(({ scope }) => scope),
  );

describe("the limits that count a call", () => {
  // TEST_SCENARIO: builder calls a model itself. Its agent limit, its limit on that Connection and the owner's limits count the call. No limit of another Agent or on another Connection does.
  it("counts an Agent's own call by its own limits and the owner's", () => {
    expect(counted(PARENT, PARENT)).toEqual(
      sorted([
        { kind: "agent", agentId: PARENT },
        { kind: "connection", agentId: PARENT, connectionId: KEY },
        { kind: "owner" },
        { kind: "owner-connection", connectionId: KEY },
      ]),
    );
  });

  // TEST_SCENARIO: tester, a sub-agent of builder, calls a model, and builder pays. Every limit that counts builder's own call counts this one too, so a sub-agent never spends past a limit of its parent. tester's own limits count it as well. scratch's limits do not.
  it("counts a sub-agent's call by its own limits and by every limit of its parent", () => {
    const subAgents = counted(PARENT, SUB);
    for (const parents of counted(PARENT, PARENT))
      expect(subAgents).toContainEqual(parents);
    expect(subAgents).toEqual(
      sorted([
        { kind: "agent", agentId: PARENT },
        { kind: "agent", agentId: SUB },
        { kind: "connection", agentId: PARENT, connectionId: KEY },
        { kind: "connection", agentId: SUB, connectionId: KEY },
        { kind: "owner" },
        { kind: "owner-connection", connectionId: KEY },
      ]),
    );
  });

  // TEST_SCENARIO: builder's own call is not counted by a limit of its sub-agent: the parent does not pay into its sub-agent's limit.
  it("does not count a parent's own call by its sub-agent's limit", () => {
    expect(counted(PARENT, PARENT)).not.toContainEqual({
      kind: "agent",
      agentId: SUB,
    });
  });

  // TEST_SCENARIO: a call in another unit, such as subscription value, is not counted by a dollar limit, whoever makes it; a free call is counted by nothing.
  it("counts a call only by limits in its unit", () => {
    const limits = EVERY_SCOPE.map((scope) => limit(scope));
    expect(
      limitsOnCall(limits, { ...call(PARENT, SUB), unit: "usd_list" }),
    ).toEqual([]);
    expect(
      limitsOnCall(limits, { ...call(PARENT, SUB), unit: "free" }),
    ).toEqual([]);
  });
});

describe("the counters a call moves", () => {
  // TEST_SCENARIO: for every pair of payer and caller and every limit there is, the gate counts the call by that limit exactly when the call's ledger row moves the counter that the limit reads. So no limit reads a counter its calls do not move, and no call moves a counter of a limit that does not count it.
  it("moves the counter of a limit exactly when that limit counts the call", () => {
    for (const [payer, caller] of [
      [PARENT, PARENT],
      [PARENT, SUB],
      [OTHER, OTHER],
      [OTHER, SUB],
    ] as const) {
      const moved = dayCountersOf(row(payer, caller));
      for (const scope of EVERY_SCOPE) {
        const one = limit(scope);
        const counts = limitsOnCall([one], call(payer, caller)).length === 1;
        const moves = moved.some(
          (counter) => keyOf(counter) === keyOf(limitCounter(one, DAY)),
        );
        expect(
          { payer, caller, scope, moves },
          "a limit counts a call exactly when the call moves its counter",
        ).toEqual({ payer, caller, scope, moves: counts });
      }
    }
  });

  // TEST_SCENARIO: an Agent that pays for its own call moves each of its counters once, not once as payer and once as caller; a row with no calling Agent recorded moves the payer's counters only.
  it("moves each counter once", () => {
    for (const calling of [PARENT, ""]) {
      const moved = dayCountersOf(row(PARENT, calling)).map(keyOf);
      expect(new Set(moved).size).toBe(moved.length);
      expect(moved).toHaveLength(4);
    }
    const moved = dayCountersOf(row(PARENT, SUB)).map(keyOf);
    expect(new Set(moved).size).toBe(moved.length);
    expect(moved).toHaveLength(6);
  });
});

describe("a limit a parent sets for its sub-agent", () => {
  const own = limit({ kind: "agent", agentId: PARENT }, 10 * DOLLAR);

  // TEST_SCENARIO: builder's own limit is $10. It may set tester $2 or exactly $10, not $10.000001.
  it("is no higher than the parent's own limit of the same kind", () => {
    const ask = (amountMicros: number) =>
      limitGiftRefusal({ amountMicros, unit: "usd", own });
    expect(ask(2 * DOLLAR)).toBeNull();
    expect(ask(10 * DOLLAR)).toBeNull();
    expect(ask(10 * DOLLAR + 1)).toEqual({ reason: "higher", own });
  });

  // TEST_SCENARIO: the parent's limit was continued twice today, so it stops at $30 today. The bound is still the $10 the owner set: a continued day is no higher limit to hand on.
  it("is held to the amount the owner set, not to today's extensions", () => {
    expect(
      limitGiftRefusal({
        amountMicros: 11 * DOLLAR,
        unit: "usd",
        own: { ...own, extensions: 2 },
      }),
    ).toMatchObject({ reason: "higher" });
  });

  // TEST_SCENARIO: a limit in another unit than the parent's own cannot be compared with it, so it is refused whatever the amount.
  it("is refused in another unit than the parent's own", () => {
    expect(limitGiftRefusal({ amountMicros: 1, unit: "bobcoin", own })).toEqual(
      { reason: "other-unit", own },
    );
  });

  // TEST_SCENARIO: a parent with no limit of that kind is bounded by nothing here, so any amount may be set.
  it("is any amount when the parent has no limit of that kind", () => {
    expect(
      limitGiftRefusal({
        amountMicros: 1_000_000 * DOLLAR,
        unit: "usd",
        own: null,
      }),
    ).toBeNull();
  });

  // TEST_SCENARIO: the parent's limit of the same kind is its agent limit for an agent limit, and its limit on the same Connection for a Connection limit; a limit on another Connection, on another Agent or for all agents is not that limit.
  it("is compared with the parent's limit of the same kind only", () => {
    const agentKind = sameKindOn({ kind: "agent", agentId: SUB }, PARENT);
    const connectionKind = sameKindOn(
      { kind: "connection", agentId: SUB, connectionId: KEY },
      PARENT,
    );
    expect(agentKind).toEqual({ kind: "agent", agentId: PARENT });
    expect(connectionKind).toEqual({
      kind: "connection",
      agentId: PARENT,
      connectionId: KEY,
    });
    expect(EVERY_SCOPE.filter((scope) => sameScope(scope, agentKind))).toEqual([
      { kind: "agent", agentId: PARENT },
    ]);
    expect(
      EVERY_SCOPE.filter((scope) => sameScope(scope, connectionKind)),
    ).toEqual([{ kind: "connection", agentId: PARENT, connectionId: KEY }]);
  });
});

describe("the providers a sub-agent holds beyond its parent", () => {
  const held = (connectionId: string, templateId = "anthropic") => ({
    connectionId,
    templateId,
  });

  // TEST_SCENARIO: a sub-agent that holds what its parent holds, or less, holds nothing beyond it. One more model provider is beyond it, whatever its unit: paid by the dollar, a subscription, or one with no billing. A Connection that is no model provider is not.
  it("are its model providers that its parent does not hold", () => {
    const parents = [held(KEY), held(OTHER_KEY, "ibm-litellm")];
    expect(providersBeyond([], parents)).toEqual([]);
    expect(providersBeyond([held(KEY)], parents)).toEqual([]);
    expect(providersBeyond(parents, parents)).toEqual([]);
    expect(
      providersBeyond(
        [
          held(KEY),
          held("conn-paid", "anthropic"),
          held("conn-plan", "anthropic-oauth"),
          held("conn-free", "curve-bender"),
          held("conn-repo", "github"),
        ],
        parents,
      ),
    ).toEqual(["conn-paid", "conn-plan", "conn-free"]);
    expect(providersBeyond([held(KEY)], [])).toEqual([KEY]);
  });
});
