import { describe, expect, it } from "vitest";
import { PLATFORM_ENVIRONMENTS_SOURCE } from "api-server-api";
import type { ActingPrincipal } from "../../core/escalation.js";
import { hostCopy } from "../../modules/egress-rules/domain/host-copy.js";
import type { EgressRuleRow } from "../../modules/egress-rules/domain/types.js";
import type { EgressRulesRepository } from "../../modules/egress-rules/infrastructure/egress-rules-repository.js";
import { createEgressRulesService } from "../../modules/egress-rules/services/egress-rules-service.js";

// TEST_OVERVIEW: the network rules service holds what an Agent does to its sub-agent's rules. It copies its own rules for one host, and removes an allow rule, never a deny and never the platform's own rule. Every other write is the owner's, refused for an Agent and for a person's API key on a sub-agent. A person signed in is held to nothing.

const OWNER = "ada";
const BUILDER = "builder";
const TESTER = "tester";
const SCRATCH = "scratch";
const OTHERS = "reviewer";
type Who = "builder" | "ada's key" | "ada signed in";

let ids = 0;
const row = (
  agentId: string,
  over: Partial<EgressRuleRow> = {},
): EgressRuleRow => ({
  id: `r${++ids}`,
  agentId,
  host: "api.weather.test",
  method: "*",
  pathPattern: "*",
  verdict: "allow",
  decidedBy: OWNER,
  decidedAt: new Date(0),
  status: "active",
  source: "manual",
  ...over,
});

function world() {
  const rows: EgressRuleRow[] = [];
  const parents: Record<string, string> = {
    [TESTER]: BUILDER,
    [OTHERS]: SCRATCH,
  };
  const active = (agentId: string) =>
    rows.filter((r) => r.agentId === agentId && r.status === "active");
  const repo = {
    getById: async (id: string) => rows.find((r) => r.id === id) ?? null,
    listForAgent: async (agentId: string) => active(agentId),
    revoke: async (id: string) => {
      for (const r of rows) if (r.id === id) r.status = "revoked";
    },
    insert: async (input: EgressRuleRow) => {
      const written = {
        ...input,
        decidedAt: new Date(0),
        status: "active" as const,
      };
      rows.push(written);
      return written;
    },
    updateTakeOwnership: async () => null,
  } as unknown as EgressRulesRepository;
  const as = (who: Who) => {
    const acting: ActingPrincipal = {
      principal:
        who === "builder"
          ? { kind: "agent", id: BUILDER }
          : { kind: "user", id: OWNER },
      parentOf: async (agentId) => parents[agentId] ?? null,
    };
    return createEgressRulesService({
      acting,
      signedIn: who === "ada signed in",
      copyHost: async ({ parentId, agentId, host, decidedBy }) => {
        const copy = hostCopy(host, active(parentId), active(agentId));
        if (!copy.ok) return { copy, written: [] };
        const written = copy.rules.map((r) =>
          row(agentId, { ...r, decidedBy, source: "inherited" }),
        );
        rows.push(...written);
        return { copy, written };
      },
      repo,
      l7Hosts: { set: async () => {} },
      trustedHosts: [],
      isAgentOwnedBy: async () => true,
      ownerSub: OWNER,
      actor: who === "builder" ? BUILDER : OWNER,
      resolveUserEmail: async () => null,
      presetSeeder: {
        seed: async (agentId: string) => {
          rows.push(row(agentId, { host: "*", source: "preset:all" }));
        },
      } as never,
      platformAccess: {
        withdraw: async () => {},
        restore: async (agentId: string) => {
          const restored = row(agentId, {
            host: "*.env.test",
            source: PLATFORM_ENVIRONMENTS_SOURCE,
          });
          rows.push(restored);
          return restored;
        },
        state: async () => ({ state: "unavailable" as const }),
      },
      childEgress: {
        available: async () => true,
        isGranted: async () => false,
        set: async (agentId: string) => {
          rows.push(row(agentId, { host: "child-egress.test" }));
        },
      },
    });
  };
  const hold = (agentId: string, over: Partial<EgressRuleRow> = {}) => {
    const r = row(agentId, over);
    rows.push(r);
    return r;
  };
  const rulesOf = (agentId: string) =>
    active(agentId)
      .map(
        (r) =>
          `${r.verdict} ${r.method} ${r.host}${r.pathPattern === "*" ? "" : r.pathPattern} (${r.source}, ${r.decidedBy})`,
      )
      .sort();
  return { as, hold, rulesOf };
}

describe("an Agent copies its rules for one host to its sub-agent", () => {
  // TEST_SCENARIO: builder allows the host and denies one method there; it names the host for tester, which gets both rules, as copied from builder
  it("copies its rules for the host, the deny with the allow", async () => {
    const w = world();
    w.hold(BUILDER);
    w.hold(BUILDER, { method: "DELETE", verdict: "deny" });
    w.hold(BUILDER, { host: "api.news.test" });

    const copy = await w.as("builder").copy(TESTER, "api.weather.test");

    expect(copy.host).toBe("api.weather.test");
    expect(copy.written).toHaveLength(2);
    expect(w.rulesOf(TESTER)).toEqual([
      "allow * api.weather.test (inherited, builder)",
      "deny DELETE api.weather.test (inherited, builder)",
    ]);
  });

  // TEST_SCENARIO: each refusal names why, and writes nothing on the sub-agent
  it.each([
    ["a wildcard host", "*.weather.test", () => {}, /names one host/],
    [
      "a host builder has no rule for",
      "api.news.test",
      () => {},
      /has no rule for exactly api\.news\.test/,
    ],
  ] as const)("refuses %s", async (_what, host, _setup, message) => {
    const w = world();
    w.hold(BUILDER);
    w.hold(BUILDER, { host: "*.weather.test" });

    await expect(w.as("builder").copy(TESTER, host)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringMatching(message),
    });
    expect(w.rulesOf(TESTER)).toEqual([]);
  });

  // TEST_SCENARIO: the host's rules hold the platform's own rule, which only the owner grants
  it("refuses the host of the platform's own rule", async () => {
    const w = world();
    w.hold(BUILDER, {
      host: "envs.test",
      source: PLATFORM_ENVIRONMENTS_SOURCE,
    });

    await expect(
      w.as("builder").copy(TESTER, "envs.test"),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringMatching(/platform's own rule/),
    });
  });

  // TEST_SCENARIO: Ada denied tester the host; builder's copy is refused, and tester stays denied
  it("refuses a host the owner denied the sub-agent", async () => {
    const w = world();
    w.hold(BUILDER, { method: "GET" });
    w.hold(TESTER, { method: "GET", verdict: "deny" });

    await expect(
      w.as("builder").copy(TESTER, "api.weather.test"),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringMatching(/holds a deny for api.weather.test/),
    });
    expect(w.rulesOf(TESTER)).toEqual([
      "deny GET api.weather.test (manual, ada)",
    ]);
  });

  // TEST_SCENARIO: scratch has no parent, builder is no sub-agent, and reviewer is scratch's sub-agent, not builder's; builder has no role on any of them, and the service refuses each too, whatever let the call through
  it("refuses an Agent that is no sub-agent, and one that is not the copying Agent's", async () => {
    const w = world();
    w.hold(BUILDER);

    await expect(
      w.as("builder").copy(SCRATCH, "api.weather.test"),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      w.as("builder").copy(BUILDER, "api.weather.test"),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    w.hold(SCRATCH);
    await expect(
      w.as("builder").copy(OTHERS, "api.weather.test"),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringMatching(/only to its own sub-agent/),
    });
    expect(w.rulesOf(OTHERS)).toEqual([]);
  });

  // TEST_SCENARIO: a person copies a sub-agent's parent's rules to it, through an API key or signed in; the copy comes from the parent, never from the person
  it.each(["ada's key", "ada signed in"] as const)(
    "copies from the parent when %s names the host",
    async (who) => {
      const w = world();
      w.hold(BUILDER, { method: "GET" });

      await w.as(who).copy(TESTER, "api.weather.test");

      expect(w.rulesOf(TESTER)).toEqual([
        "allow GET api.weather.test (inherited, ada)",
      ]);
    },
  );
});

describe("every other write is the owner's", () => {
  type Service = ReturnType<ReturnType<typeof world>["as"]>;
  /* UNIT_BOUNDARY_DESCRIPTION: each owner's write, with what it needs on tester written first, so the test reads tester's rules before and after the write alone. */
  const writes: [
    string,
    (w: ReturnType<typeof world>) => (svc: Service) => Promise<unknown>,
  ][] = [
    [
      "a rule written by hand",
      () => (svc) =>
        svc.create({
          agentId: TESTER,
          host: "api.weather.test",
          method: "*",
          pathPattern: "*",
          verdict: "allow",
        }),
    ],
    [
      "changing a rule",
      (w) => {
        const { id } = w.hold(TESTER, { verdict: "deny" });
        return (svc) => svc.update({ id, verdict: "allow" });
      },
    ],
    ["a network preset", () => (svc) => svc.applyPreset(TESTER, "all")],
    ["the platform's own rule", () => (svc) => svc.restorePlatformRule(TESTER)],
    [
      "network access for the older tools' children",
      () => (svc) => svc.setChildEgress(TESTER, true),
    ],
  ];

  // TEST_SCENARIO: builder holds egressRules:manage on tester, yet each owner's write on tester is refused, and tester's rules stay as they were
  it.each(writes)("refuses an Agent %s", async (_what, prepare) => {
    const w = world();
    const write = prepare(w);
    const before = w.rulesOf(TESTER);

    await expect(write(w.as("builder"))).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringMatching(/the owner's to change/),
    });
    expect(w.rulesOf(TESTER)).toEqual(before);
  });

  // TEST_SCENARIO: an API key of Ada's, which an Agent may hold, is held as builder is on its sub-agent
  it.each(writes)(
    "refuses a person's API key %s on a sub-agent",
    async (_what, prepare) => {
      const w = world();
      const write = prepare(w);
      const before = w.rulesOf(TESTER);

      await expect(write(w.as("ada's key"))).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(w.rulesOf(TESTER)).toEqual(before);
    },
  );

  // TEST_SCENARIO: the same key on an Agent with no parent, and Ada signed in on a sub-agent, make each write as before
  it("lets the owner write, signed in on a sub-agent, or with a key on an Agent with no parent", async () => {
    const w = world();
    await w.as("ada signed in").applyPreset(TESTER, "all");
    await w.as("ada's key").applyPreset(SCRATCH, "all");
    await w.as("ada signed in").create({
      agentId: TESTER,
      host: "api.news.test",
      method: "*",
      pathPattern: "*",
      verdict: "allow",
    });

    expect(w.rulesOf(TESTER)).toContain("allow * * (preset:all, ada)");
    expect(w.rulesOf(SCRATCH)).toContain("allow * * (preset:all, ada)");
    expect(w.rulesOf(TESTER)).toContain("allow * api.news.test (manual, ada)");
  });
});

describe("an Agent, or a person's API key, removes a rule from a sub-agent", () => {
  // TEST_SCENARIO: any allow rule of tester goes, whoever wrote it: taking only narrows what tester reaches
  it("removes an allow rule, whoever wrote it", async () => {
    const w = world();
    const allow = w.hold(TESTER, { decidedBy: OWNER });

    await w.as("builder").revoke(allow.id);

    expect(w.rulesOf(TESTER)).toEqual([]);
  });

  // TEST_SCENARIO: a deny and the platform's own rule on tester stay, whether builder or a person's API key, which an Agent may hold, asks; the refusal says who removes them
  it.each([
    [
      "builder",
      "a deny",
      { verdict: "deny" as const },
      /deny on a sub-agent is the owner's/,
    ],
    [
      "ada's key",
      "a deny",
      { verdict: "deny" as const },
      /deny on a sub-agent is the owner's/,
    ],
    [
      "builder",
      "the platform's own rule",
      { source: PLATFORM_ENVIRONMENTS_SOURCE },
      /platform's own rule on a sub-agent is the owner's/,
    ],
    [
      "ada's key",
      "the platform's own rule",
      { source: PLATFORM_ENVIRONMENTS_SOURCE },
      /platform's own rule on a sub-agent is the owner's/,
    ],
  ] as const)("%s never removes %s", async (who, _what, over, message) => {
    const w = world();
    const kept = w.hold(TESTER, over);

    await expect(w.as(who).revoke(kept.id)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringMatching(message),
    });
    expect(w.rulesOf(TESTER)).toHaveLength(1);
  });

  // TEST_SCENARIO: the owner, signed in, removes a deny from tester; a person's API key removes one from scratch, which has no parent, as before
  it("lets the owner signed in remove a deny, and a key on an Agent with no parent", async () => {
    const w = world();
    const deny = w.hold(TESTER, { verdict: "deny" });
    const top = w.hold(SCRATCH, { verdict: "deny" });

    await w.as("ada signed in").revoke(deny.id);
    await w.as("ada's key").revoke(top.id);

    expect(w.rulesOf(TESTER)).toEqual([]);
    expect(w.rulesOf(SCRATCH)).toEqual([]);
  });
});
