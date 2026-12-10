// TEST_OVERVIEW: who sets a daily spend limit on an Agent. An Agent sets, changes and clears one on its own sub-agent only, no higher than its own limit of the same kind; a person's API key on a sub-agent is held to the same boundary. The owner, signed in, is held to nothing. What a sub-agent reads as its limits and its spend is its own, with the limits of its parent.
import { TRPCError } from "@trpc/server";
import { isAccountLimitScope, type SpendLimitScope } from "api-server-api";
import { describe, expect, it } from "vitest";

import type { ActingPrincipal } from "../../core/escalation.js";
import { createSpendService } from "../../modules/spend/services/spend-service.js";
import { DOLLAR, spendWorld } from "../helpers/spend-world.js";

const OWNER = "ada";
const BUILDER = "builder";
const TESTER = "tester";
const SCRATCH = "scratch";
const REVIEWER = "reviewer";
const KEY = "conn-key";
type Who = "builder" | "ada's key" | "ada signed in";

const agentLimit = (agentId: string): SpendLimitScope => ({
  kind: "agent",
  agentId,
});
const onKey = (agentId: string): SpendLimitScope => ({
  kind: "connection",
  agentId,
  connectionId: KEY,
});

const PLAN = "conn-plan";
const REPO = "conn-repo";

function world(testerAlsoHolds: Readonly<Record<string, string>> = {}) {
  const parents: Record<string, string> = {
    [TESTER]: BUILDER,
    [REVIEWER]: SCRATCH,
  };
  const base = spendWorld({
    owner: OWNER,
    parents,
    granted: Object.fromEntries(
      [BUILDER, TESTER, SCRATCH, REVIEWER].map((agentId) => [
        agentId,
        {
          [KEY]: "anthropic",
          ...(agentId === TESTER ? testerAlsoHolds : {}),
        },
      ]),
    ),
  });
  const owned = new Set([BUILDER, TESTER, SCRATCH, REVIEWER]);
  const as = (who: Who, sees: readonly string[] | "*" = "*") => {
    const acting: ActingPrincipal = {
      principal:
        who === "builder"
          ? { kind: "agent", id: BUILDER }
          : { kind: "user", id: OWNER },
      parentOf: async (agentId) => parents[agentId] ?? null,
    };
    return createSpendService({
      ledger: base.ledger,
      limits: base.limits,
      ceilings: { forOwner: async () => null },
      totals: base.totals,
      connections: base.connections,
      questions: base.questions,
      payers: base.payers,
      sessions: { categorize: async () => new Map() },
      subAgents: { spawnSessions: async () => new Map() },
      meteringStart: async () => new Date(0),
      isAgentOwnedBy: async (agentId) => owned.has(agentId),
      connectionNames: async () => new Map([[KEY, "Anthropic"]]),
      liveAgentNames: async () => new Map(),
      lastKnownNames: async () => new Map(),
      invocationTasks: async () => new Map(),
      ownerSub: OWNER,
      agentBinding: sees,
      acting,
      signedIn: who === "ada signed in",
    });
  };
  const sets = (who: Who, scope: SpendLimitScope, dollars: number | null) => {
    const amountMicros = dollars === null ? null : dollars * DOLLAR;
    return isAccountLimitScope(scope)
      ? as(who).setAccountLimit({ scope, amountMicros })
      : as(who).setLimit({ scope, amountMicros });
  };
  return { ...base, as, sets };
}

const refusal = async (attempt: Promise<unknown>) => {
  const error = await attempt.then(
    () => null,
    (err: unknown) => err,
  );
  return error instanceof TRPCError ? `${error.code}: ${error.message}` : error;
};

describe("an Agent sets a spend limit on its sub-agent", () => {
  // TEST_SCENARIO: Ada set builder $10. builder sets tester $2, then exactly its own $10.
  it("up to its own limit of the same kind", async () => {
    const w = world();
    w.given(agentLimit(BUILDER), 10);

    await w.sets("builder", agentLimit(TESTER), 2);
    expect(w.limitOf(agentLimit(TESTER))).toBe(2);
    await w.sets("builder", agentLimit(TESTER), 10);
    expect(w.limitOf(agentLimit(TESTER))).toBe(10);
  });

  // TEST_SCENARIO: Ada set builder $10 and tester $2. builder asks $11 for tester: refused, with builder's own amount in the reason, and tester keeps its $2.
  it("is refused a higher one, and nothing is written", async () => {
    const w = world();
    w.given(agentLimit(BUILDER), 10);
    w.given(agentLimit(TESTER), 2);

    expect(await refusal(w.sets("builder", agentLimit(TESTER), 11))).toMatch(
      /^FORBIDDEN: A sub-agent's spend limit is no higher than its parent's own limit of the same kind: builder has \$10\.00 a day\./,
    );
    expect(w.limitOf(agentLimit(TESTER))).toBe(2);
    expect(w.closedQuestions).toEqual([]);
  });

  // TEST_SCENARIO: the limit of the same kind for a limit on one Connection is the parent's limit on that Connection. builder has $3 there and $10 across providers: $3 for tester there is set, $4 is refused.
  it("holds a limit on one Connection to its own limit on that Connection", async () => {
    const w = world();
    w.given(agentLimit(BUILDER), 10);
    w.given(onKey(BUILDER), 3);

    await w.sets("builder", onKey(TESTER), 3);
    expect(w.limitOf(onKey(TESTER))).toBe(3);
    expect(await refusal(w.sets("builder", onKey(TESTER), 4))).toMatch(
      /^FORBIDDEN: .*builder has \$3\.00 a day/,
    );
    expect(w.limitOf(onKey(TESTER))).toBe(3);
  });

  // TEST_SCENARIO: builder has no limit of its own. It sets tester any amount: nothing bounds builder itself, and tester's spend counts for builder whatever is set.
  it("sets any amount when it has no limit of that kind", async () => {
    const w = world();

    await w.sets("builder", agentLimit(TESTER), 1_000_000);
    expect(w.limitOf(agentLimit(TESTER))).toBe(1_000_000);
  });

  // TEST_SCENARIO: Ada set tester $2. builder raises it to $5, within its own $10, and then clears it: a parent changes and clears a limit on its sub-agent whoever set it. The question about the cleared limit is closed.
  it("changes and clears a limit whoever set it", async () => {
    const w = world();
    w.given(agentLimit(BUILDER), 10);
    w.given(agentLimit(TESTER), 2);

    await w.sets("builder", agentLimit(TESTER), 5);
    expect(w.limitOf(agentLimit(TESTER))).toBe(5);
    await w.sets("builder", agentLimit(TESTER), null);
    expect(w.limitOf(agentLimit(TESTER))).toBeNull();
    expect(w.closedQuestions).toHaveLength(2);
  });

  // TEST_SCENARIO: Ada granted tester a model provider that builder does not hold, and set tester $2 and $1 on that provider. builder has no limit of its own. It may not set, raise, lower or clear either limit: tester spends where builder was never let, so only the owner bounds it. Nothing is written.
  it("is refused every limit while its sub-agent holds a provider it lacks", async () => {
    const w = world({ [PLAN]: "ibm-litellm" });
    const onPlan: SpendLimitScope = {
      kind: "connection",
      agentId: TESTER,
      connectionId: PLAN,
    };
    w.given(agentLimit(TESTER), 2);
    w.given(onPlan, 1);

    for (const scope of [agentLimit(TESTER), onKey(TESTER), onPlan]) {
      for (const dollars of [1, 2, 1_000, null]) {
        expect(await refusal(w.sets("builder", scope, dollars))).toBe(
          "FORBIDDEN: tester holds a model provider that its parent builder does not hold, so only the owner, signed in, sets its spend limits.",
        );
      }
    }
    expect(w.limitOf(agentLimit(TESTER))).toBe(2);
    expect(w.limitOf(onPlan)).toBe(1);
    expect(w.limitOf(onKey(TESTER))).toBeNull();
    expect(w.closedQuestions).toEqual([]);
  });

  // TEST_SCENARIO: tester holds a Connection that is no model provider and that builder does not hold. It costs no metered spend, so builder still sets tester's limit.
  it("still sets a limit while its sub-agent holds a Connection that is no provider", async () => {
    const w = world({ [REPO]: "github" });

    await w.sets("builder", agentLimit(TESTER), 2);
    expect(w.limitOf(agentLimit(TESTER))).toBe(2);
  });

  // TEST_SCENARIO: every Agent that is not builder's own sub-agent: builder itself, another Agent with no parent, and another Agent's sub-agent. Setting and clearing are both refused, and nothing is written.
  it.each([BUILDER, SCRATCH, REVIEWER])(
    "is refused on %s, which is not its own sub-agent",
    async (agentId) => {
      const w = world();
      w.given(agentLimit(agentId), 2);

      for (const dollars of [1, 3, null]) {
        expect(
          await refusal(w.sets("builder", agentLimit(agentId), dollars)),
        ).toBe(
          "FORBIDDEN: An agent sets a spend limit only on its own sub-agent; its own limits are the owner's to set.",
        );
        expect(
          await refusal(w.sets("builder", onKey(agentId), dollars)),
        ).toMatch(
          /^FORBIDDEN: An agent sets a spend limit only on its own sub-agent/,
        );
      }
      expect(w.limitOf(agentLimit(agentId))).toBe(2);
      expect(w.limitOf(onKey(agentId))).toBeNull();
    },
  );

  // TEST_SCENARIO: a limit for all agents, across providers or on one Connection, is the owner's: an Agent is refused both, to set and to clear.
  it("is refused a limit for all agents", async () => {
    const w = world();
    w.given({ kind: "owner" }, 50);

    for (const scope of [
      { kind: "owner" },
      { kind: "owner-connection", connectionId: KEY },
    ] as const) {
      for (const dollars of [1, null]) {
        expect(await refusal(w.sets("builder", scope, dollars))).toBe(
          "FORBIDDEN: A spend limit for all agents is the owner's to set.",
        );
      }
    }
    expect(w.limitOf({ kind: "owner" })).toBe(50);
  });
});

describe("a person sets a spend limit", () => {
  // TEST_SCENARIO: an API key of Ada's, which an Agent may hold, on a sub-agent: held to the sub-agent's parent as the parent itself is. $11 for tester is refused against builder's $10; $5 is set.
  it("with an API key on a sub-agent, held to its parent's limit", async () => {
    const w = world();
    w.given(agentLimit(BUILDER), 10);

    expect(await refusal(w.sets("ada's key", agentLimit(TESTER), 11))).toMatch(
      /^FORBIDDEN: .*builder has \$10\.00 a day/,
    );
    expect(w.limitOf(agentLimit(TESTER))).toBeNull();
    await w.sets("ada's key", agentLimit(TESTER), 5);
    expect(w.limitOf(agentLimit(TESTER))).toBe(5);
  });

  // TEST_SCENARIO: tester holds a model provider that builder does not. An API key of Ada's is refused tester's limits as builder is, to set and to clear. Ada, signed in, sets and clears them.
  it("with an API key, not while the sub-agent holds a provider its parent lacks", async () => {
    const w = world({ [PLAN]: "ibm-litellm" });
    w.given(agentLimit(TESTER), 2);

    for (const dollars of [1, null]) {
      expect(
        await refusal(w.sets("ada's key", agentLimit(TESTER), dollars)),
      ).toMatch(/^FORBIDDEN: tester holds a model provider that its parent/);
    }
    expect(w.limitOf(agentLimit(TESTER))).toBe(2);

    await w.sets("ada signed in", agentLimit(TESTER), 5);
    expect(w.limitOf(agentLimit(TESTER))).toBe(5);
    await w.sets("ada signed in", agentLimit(TESTER), null);
    expect(w.limitOf(agentLimit(TESTER))).toBeNull();
  });

  // TEST_SCENARIO: the same API key on an Agent with no parent, and for all agents: bounded by nothing, as before.
  it("with an API key on an Agent with no parent, held to nothing", async () => {
    const w = world();

    await w.sets("ada's key", agentLimit(BUILDER), 1_000);
    await w.sets("ada's key", { kind: "owner" }, 5_000);
    expect(w.limitOf(agentLimit(BUILDER))).toBe(1_000);
    expect(w.limitOf({ kind: "owner" })).toBe(5_000);
  });

  // TEST_SCENARIO: Ada, signed in, sets tester more than its parent has. The owner is held to nothing; tester's calls still stop at builder's $10, which the gate's own tests show.
  it("signed in, on a sub-agent, above its parent's limit", async () => {
    const w = world();
    w.given(agentLimit(BUILDER), 10);

    await w.sets("ada signed in", agentLimit(TESTER), 1_000);
    expect(w.limitOf(agentLimit(TESTER))).toBe(1_000);
  });

  // TEST_SCENARIO: an Agent of another owner is not found, for everyone.
  it("on nobody else's Agent", async () => {
    const w = world();

    for (const who of ["builder", "ada's key", "ada signed in"] as const) {
      expect(await refusal(w.sets(who, agentLimit("someone-elses"), 1))).toBe(
        "NOT_FOUND: agent not found",
      );
    }
  });
});

describe("what a sub-agent reads", () => {
  // TEST_SCENARIO: builder has $10 and has spent $3 itself; tester has $2 and has spent $1. tester reads its own limit with $1 spent, builder's limit with all $4 spent, and $1 as its own spend. builder reads its own limit and $4 as its spend, and not tester's limit.
  it("its own limits and spend, with the limits of its parent", async () => {
    const w = world();
    w.given(agentLimit(BUILDER), 10);
    w.given(agentLimit(TESTER), 2);
    w.spend(BUILDER, 3, KEY);
    w.spend(TESTER, 1, KEY);

    const testers = await w.as("ada signed in").status({ agentId: TESTER });
    expect(
      testers.limits.map((limit) => [limit.scope, limit.spentMicros / DOLLAR]),
    ).toEqual([
      [agentLimit(BUILDER), 4],
      [agentLimit(TESTER), 1],
    ]);
    expect(testers.spent).toMatchObject([{ unit: "usd", costMicros: DOLLAR }]);
    const own = testers.limits.find(
      (limit) => "agentId" in limit.scope && limit.scope.agentId === TESTER,
    );
    expect(
      testers.binding.find((binding) => binding.connectionId === null),
    ).toMatchObject({
      leftMicros: DOLLAR,
      stopsFirst: { kind: "agent", limitId: own?.id },
      others: [{ kind: "agent", leftMicros: 6 * DOLLAR }],
    });

    const builders = await w.as("ada signed in").status({ agentId: BUILDER });
    expect(builders.limits.map((limit) => limit.scope)).toEqual([
      agentLimit(BUILDER),
    ]);
    expect(builders.spent).toMatchObject([
      { unit: "usd", costMicros: 4 * DOLLAR },
    ]);
  });

  // TEST_SCENARIO: tester's call was refused at its own $2, and builder has room. tester is listed as stopped by its own limit. builder is not: no limit that counts builder's calls is reached.
  it("is stopped by its own limit, and its parent is not", async () => {
    const w = world();
    w.given(agentLimit(BUILDER), 10);
    w.given(agentLimit(TESTER), 2);
    w.spend(TESTER, 2, KEY);
    await w.refuse(TESTER, KEY);

    expect((await w.as("ada signed in").stopped()).agents).toMatchObject([
      {
        agentId: TESTER,
        limit: { kind: "agent", amountMicros: 2 * DOLLAR, leftMicros: 0 },
      },
    ]);
  });

  // TEST_SCENARIO: builder's $10 is spent and tester's call was refused by it. Both are listed as stopped by builder's limit: it counts the calls of both. A person who sees only tester reads tester alone.
  it("is stopped by its parent's limit, as its parent is", async () => {
    const w = world();
    w.given(agentLimit(BUILDER), 10);
    w.given(agentLimit(TESTER), 20);
    w.spend(BUILDER, 10, KEY);
    await w.refuse(TESTER, KEY);

    const stopped = async (sees: readonly string[] | "*") =>
      (await w.as("ada signed in", sees).stopped()).agents.map((agent) => [
        agent.agentId,
        agent.limit.amountMicros / DOLLAR,
      ]);
    expect(await stopped("*")).toEqual([
      [BUILDER, 10],
      [TESTER, 10],
    ]);
    expect(await stopped([TESTER])).toEqual([[TESTER, 10]]);
    expect(await stopped([SCRATCH])).toEqual([]);
  });
});
