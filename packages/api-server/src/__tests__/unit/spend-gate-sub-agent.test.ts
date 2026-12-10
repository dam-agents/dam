// TEST_OVERVIEW: the spend gate, for a sub-agent, whose calls its parent pays for. A sub-agent's call is refused at its own limit and at every limit of its parent, so no limit set on a sub-agent, however high, lets it spend past its parent's. A sub-agent's own limit stops that sub-agent alone.
import { describe, expect, it } from "vitest";

import type { LimitScope } from "../../modules/spend/domain/limits.js";
import { createSpendCheck } from "../../modules/spend/services/spend-check.js";
import { DOLLAR, spendWorld } from "../helpers/spend-world.js";

const OWNER = "ada";
const BUILDER = "builder";
const TESTER = "tester";
const REVIEWER = "reviewer";
const KEY = "conn-key";
const OTHER_KEY = "conn-other";

const agentLimit = (agentId: string): LimitScope => ({
  kind: "agent",
  agentId,
});

function world() {
  const base = spendWorld({
    owner: OWNER,
    parents: { [TESTER]: BUILDER, [REVIEWER]: BUILDER },
    granted: {
      [BUILDER]: { [KEY]: "anthropic", [OTHER_KEY]: "ibm-litellm" },
      [TESTER]: { [KEY]: "anthropic", [OTHER_KEY]: "ibm-litellm" },
      [REVIEWER]: { [KEY]: "anthropic" },
    },
  });
  const started: string[] = [];
  const check = createSpendCheck({
    limits: base.limits,
    ceilings: { forOwner: async () => null },
    totals: base.totals,
    ledger: base.ledger,
    ingest: {
      callStarted: async (call) => {
        started.push(call.agentId);
      },
      record: async () => {},
      recordPlatformSearch: async () => {},
      settleUnrecordedCalls: async () => {},
      bookStampedCalls: async () => {},
    },
    owners: { ownerOf: async () => OWNER },
    sessions: { has: async () => true },
    connections: base.connections,
    brandName: "the platform",
  });
  const calls = async (agentId: string, connectionId = KEY) => {
    const verdict = await check.checkCall({
      callId: `call-${String(started.length)}`,
      agentId,
      payer: await base.payers.payerOf(agentId),
      ownerSub: OWNER,
      connectionId,
      providers: [connectionId === KEY ? "anthropic" : "ibm-litellm"],
      sessionId: null,
      startedAt: new Date(),
      dialect: "anthropic-messages",
    });
    return verdict.verdict === "allow"
      ? "allowed"
      : {
          refused: verdict.reason,
          asks: verdict.questions.map((question) => question.scope),
        };
  };
  return { ...base, check, calls, started };
}

describe("the spend gate for a sub-agent", () => {
  // TEST_SCENARIO: Ada set builder $10 and tester $2. tester has spent its $2, which also counts for builder. tester's next call is refused, and the owner is asked about tester's limit. builder and its other sub-agent still call: tester's limit stops tester alone.
  it("refuses a sub-agent at its own limit, and nobody else", async () => {
    const w = world();
    w.given(agentLimit(BUILDER), 10);
    w.given(agentLimit(TESTER), 2);
    w.spend(TESTER, 2, KEY);

    expect(await w.calls(TESTER)).toEqual({
      refused: "limit",
      asks: [agentLimit(TESTER)],
    });
    expect(await w.calls(BUILDER)).toBe("allowed");
    expect(await w.calls(REVIEWER)).toBe("allowed");
    expect(w.started).toEqual([BUILDER, REVIEWER]);
    expect(w.refusals).toMatchObject([
      { payerAgentId: BUILDER, callingAgentId: TESTER },
    ]);
  });

  // TEST_SCENARIO: builder's $10 is spent, by builder itself. tester has spent nothing of its own $2, and is refused all the same: a sub-agent never spends past its parent's limit.
  it("refuses a sub-agent under its own limit when its parent's is reached", async () => {
    const w = world();
    w.given(agentLimit(BUILDER), 10);
    w.given(agentLimit(TESTER), 2);
    w.spend(BUILDER, 10, KEY);

    expect(await w.calls(TESTER)).toEqual({
      refused: "limit",
      asks: [agentLimit(BUILDER)],
    });
  });

  // TEST_SCENARIO: the widest limit anyone could write on tester, far above its parent's, or none at all. Once builder's $10 is spent, tester is refused in both cases: what is set on a sub-agent never lifts what is set on its parent.
  it("never lets a sub-agent's own limit, or its absence, pass its parent's limit", async () => {
    for (const testers of [1_000_000, null]) {
      const w = world();
      w.given(agentLimit(BUILDER), 10);
      if (testers !== null) w.given(agentLimit(TESTER), testers);
      w.spend(TESTER, 6, KEY);
      w.spend(REVIEWER, 4, KEY);

      expect(await w.calls(TESTER)).toMatchObject({ refused: "limit" });
      expect(await w.calls(REVIEWER)).toMatchObject({ refused: "limit" });
      expect(await w.calls(BUILDER)).toMatchObject({ refused: "limit" });
    }
  });

  // TEST_SCENARIO: what a sub-agent spends counts for its parent: tester alone spends builder's whole $10, and builder's own next call is refused.
  it("counts a sub-agent's spend against its parent's limit", async () => {
    const w = world();
    w.given(agentLimit(BUILDER), 10);
    w.spend(TESTER, 10, KEY);

    expect(await w.calls(BUILDER)).toEqual({
      refused: "limit",
      asks: [agentLimit(BUILDER)],
    });
  });

  // TEST_SCENARIO: what a parent spends itself does not count for its sub-agent's own limit: builder has spent $5, tester's own limit is $2, and tester still calls.
  it("does not count a parent's own spend against its sub-agent's limit", async () => {
    const w = world();
    w.given(agentLimit(TESTER), 2);
    w.spend(BUILDER, 5, KEY);

    expect(await w.calls(TESTER)).toBe("allowed");
  });

  // TEST_SCENARIO: tester has a limit of $1 on one Connection and has spent it there. Its calls on that Connection are refused, its calls on another Connection are not, and builder's calls on the same Connection are not.
  it("holds a sub-agent's limit on one Connection to that Connection and that sub-agent", async () => {
    const w = world();
    const onKey: LimitScope = {
      kind: "connection",
      agentId: TESTER,
      connectionId: KEY,
    };
    w.given(onKey, 1);
    w.spend(TESTER, 1, KEY);

    expect(await w.calls(TESTER, KEY)).toEqual({
      refused: "limit",
      asks: [onKey],
    });
    expect(await w.calls(TESTER, OTHER_KEY)).toBe("allowed");
    expect(await w.calls(BUILDER, KEY)).toBe("allowed");
  });

  // TEST_SCENARIO: builder's limit on one Connection is spent by tester. tester and builder are both refused on that Connection: the parent's Connection limit counts its sub-agent's calls there.
  it("counts a sub-agent's calls on a Connection against its parent's limit there", async () => {
    const w = world();
    w.given({ kind: "connection", agentId: BUILDER, connectionId: KEY }, 3);
    w.spend(TESTER, 3, KEY);

    expect(await w.calls(TESTER, KEY)).toMatchObject({ refused: "limit" });
    expect(await w.calls(BUILDER, KEY)).toMatchObject({ refused: "limit" });
    expect(await w.calls(TESTER, OTHER_KEY)).toBe("allowed");
  });

  // TEST_SCENARIO: work is held before it starts, a schedule or a channel turn, by the same limits as a call: tester's work at tester's own limit, and builder's work not.
  it("holds a sub-agent's work at its own limit before it starts", async () => {
    const w = world();
    w.given(agentLimit(TESTER), 2);
    w.spend(TESTER, 2, KEY);

    expect(
      await w.check.holdFor({ payer: BUILDER, caller: TESTER }),
    ).toMatchObject({
      reason: "limit",
      questions: [{ scope: agentLimit(TESTER), amountMicros: 2 * DOLLAR }],
    });
    expect(
      await w.check.holdFor({ payer: BUILDER, caller: BUILDER }),
    ).toBeNull();
  });
});
