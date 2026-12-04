// TEST_OVERVIEW: An Agent key, which reaches one Agent and its sub-agents, calls procedures that act on one Agent. One check, made before the procedure runs, answers whether every Agent the input names is the key's Agent or a sub-agent of it. It reads the Agent from the input, or from the schedule, Egress Rule or Environment the input names. A call that names another Agent is refused with FORBIDDEN and the service is never reached, also where the procedure has no check of its own. A call on its own Agent runs bound to that Agent. An owner key, which reaches every Agent, keeps its own context and no record is read for it.
import { describe, expect, it, vi } from "vitest";
import type { ApiContext, UserIdentity } from "api-server-api";
import { AGENT_KEY_SCOPES } from "api-server-api/scopes";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";
import { createActOnAgent } from "../../apps/api-server/trpc/act-on-agent.js";
import { createAgentTargetResolver } from "../../apps/api-server/trpc/agent-target.js";

const SCHEDULES: Record<string, { agentId: string }> = {
  "sched-mine": { agentId: "agent-a" },
  "sched-also-mine": { agentId: "agent-b" },
  "sched-other": { agentId: "agent-z" },
};

const reads = vi.fn();

const resolveTarget = createAgentTargetResolver({
  schedules: {
    getById: async (id) => {
      reads(id);
      return SCHEDULES[id] ?? null;
    },
  },
  egressRules: {
    getById: async (id) =>
      id === "rule-other" ? { agentId: "agent-z" } : null,
  },
  environments: {
    get: async (id) =>
      id === "env-other" ? { owningAgentId: "agent-z" } : null,
  },
  approvals: { getPending: async () => null },
  artifacts: { getById: async () => null },
});

const agentKey: UserIdentity = {
  sub: "owner-1",
  preferredUsername: "owner-1",
  holder: {
    kind: "agentKey",
    agentId: "agent-a",
    itself: AGENT_KEY_SCOPES.itself,
    subAgents: [],
  },
  agentIds: ["agent-a"],
  keyId: "key-1",
};

const ownerKey: UserIdentity = {
  sub: "owner-1",
  preferredUsername: "owner-1",
  holder: { kind: "ownerKey", scopes: AGENT_KEY_SCOPES.itself },
  agentIds: "*",
  keyId: "key-2",
};

const NOT_ITS_AGENT =
  "This agent's key acts on its own agent and its sub-agents, not on agent agent-z.";

function contextOf(user: UserIdentity, services: object): ApiContext {
  const ctx = {
    ...services,
    user,
    actOnAgent: createActOnAgent({
      user,
      self: () => ctx,
      agentOfTarget: resolveTarget,
      editorStanding: async () => null,
      subAgentParent: async () => null,
      contextFor: (identity) => contextOf(identity, services),
    }),
  } as unknown as ApiContext;
  markTermsProven(ctx);
  return ctx;
}

function setup() {
  const schedule = (id: string, agentId: string) => ({
    id,
    name: id,
    agentId,
    spec: { type: "cron", cron: "* * * * *", enabled: true },
  });
  const services = {
    schedules: {
      list: vi.fn(async (agentId: string) => [schedule("s", agentId)]),
      get: vi.fn(async (id: string) =>
        SCHEDULES[id] ? schedule(id, SCHEDULES[id].agentId) : null,
      ),
    },
    egressRules: { get: vi.fn(async () => null) },
  };
  const ctx = contextOf(agentKey, services);
  const caller = appRouter.createCaller(ctx);
  return { caller, services };
}

describe("an agent key, on a procedure that acts on one agent", () => {
  // TEST_SCENARIO: the key of agent-a lists the schedules of agent-z, which the input names. The check refuses it, and the schedules service is not asked.
  it("is refused another agent before the service is reached", async () => {
    const { caller, services } = setup();
    await expect(
      caller.schedules.list({ agentId: "agent-z" }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: NOT_ITS_AGENT,
    });
    expect(services.schedules.list).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the key of agent-a calls a read or an act of each part of the API that names its Agent in the input, each time naming agent-z. None has a check of its own. Every one is refused with FORBIDDEN, and no service is reached: each service here throws when asked.
  it.each([
    ["agents.get", { id: "agent-z" }],
    ["egressRules.listForAgent", { agentId: "agent-z" }],
    ["schedules.list", { agentId: "agent-z" }],
    [
      "artifactLibrary.create",
      { title: "t", content: "c", agentId: "agent-z" },
    ],
    ["kbShares.status", { agentId: "agent-z" }],
    ["metrics.overview", { agentId: "agent-z" }],
    ["skills.state", { agentId: "agent-z" }],
    ["spend.sessions", { agentId: "agent-z" }],
    ["telemetry.turns", { agentId: "agent-z", sessionId: "s-1" }],
    ["artifactLibrary.touches", { agentId: "agent-z", sessionIds: ["s-1"] }],
  ])("refuses %s on another agent", async (path, input) => {
    const reached = vi.fn();
    const service: unknown = new Proxy(() => undefined, {
      get: () => service,
      apply: () => {
        reached();
        throw new Error("a service was reached");
      },
    });
    const ctx = contextOf(agentKey, {});
    const services = new Proxy(ctx as unknown as Record<string, unknown>, {
      get: (target, prop) =>
        prop in target ? target[prop as string] : service,
    }) as unknown as ApiContext;
    markTermsProven(services);
    const call = path
      .split(".")
      .reduce<unknown>(
        (at, part) => (at as Record<string, unknown>)[part],
        appRouter.createCaller(services),
      ) as (input: unknown) => Promise<unknown>;
    await expect(call(input)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: NOT_ITS_AGENT,
    });
    expect(reached).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the input names only a schedule, an Egress Rule or an Environment. The check reads the record's Agent, finds it is another Agent and refuses, so the procedure never loads the record itself.
  it("is refused a record of another agent", async () => {
    const { caller, services } = setup();
    await expect(
      caller.schedules.get({ id: "sched-other" }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: NOT_ITS_AGENT,
    });
    expect(services.schedules.get).not.toHaveBeenCalled();
    await expect(
      caller.egressRules.get({ id: "rule-other" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(services.egressRules.get).not.toHaveBeenCalled();
    const ctx = contextOf(agentKey, {});
    await expect(
      ctx.actOnAgent(
        { kind: "environment", environmentId: "env-other" },
        "environments:manage",
        { path: "environments.extend", mutation: true },
      ),
    ).resolves.toMatchObject({ ok: false, lacks: "agent" });
  });

  // TEST_SCENARIO: the same key reads a schedule of its own agent, and a schedule that does not exist. The first is answered. The second names no Agent, so the procedure runs and says the schedule is not found, as it does for anyone.
  it("reads a record of its own agent, and is told when a record is gone", async () => {
    const { caller } = setup();
    await expect(
      caller.schedules.get({ id: "sched-mine" }),
    ).resolves.toMatchObject({ id: "sched-mine", agentId: "agent-a" });
    await expect(
      caller.schedules.get({ id: "sched-gone" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  // TEST_SCENARIO: the key lists the schedules of its own agent. The procedure runs in a context bound to that one agent, so nothing it reads through the context reaches another.
  it("runs bound to the agent the input names", async () => {
    const bound: UserIdentity["agentIds"][] = [];
    const services = {
      schedules: {
        list: vi.fn(async () => []),
      },
    };
    const ctx = contextOf(agentKey, services);
    const acting = await ctx.actOnAgent(
      { kind: "agent", agentId: "agent-a" },
      "schedules:read",
      { path: "schedules.list", mutation: false },
    );
    if (acting.ok) bound.push(acting.ctx.user.agentIds);
    expect(bound).toEqual([["agent-a"]]);
  });

  // TEST_SCENARIO: an owner key, which reaches every agent of its owner, asks for a schedule. It keeps its own context, and the check reads no record for it: the owner-scoped service answers, as before.
  it("costs an owner key no read", async () => {
    reads.mockClear();
    const services = {};
    const ctx = contextOf(ownerKey, services);
    const acting = await ctx.actOnAgent(
      { kind: "schedules", scheduleIds: ["sched-other"] },
      "schedules:read",
      { path: "schedules.get", mutation: false },
    );
    expect(acting).toEqual({ ok: true, ctx });
    expect(reads).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the input names two schedules, one of the key's agent and one of another agent. One record of another agent refuses the whole call.
  it("is refused when one of several records is another agent's", async () => {
    const ctx = contextOf(agentKey, {});
    const acting = await ctx.actOnAgent(
      { kind: "schedules", scheduleIds: ["sched-mine", "sched-other"] },
      "schedules:manage",
      { path: "schedules.clearSessionChoices", mutation: true },
    );
    expect(acting).toEqual({
      ok: false,
      error: "Forbidden",
      lacks: "agent",
      agentId: "agent-z",
    });
    const mine = await ctx.actOnAgent(
      { kind: "schedules", scheduleIds: ["sched-mine"] },
      "schedules:manage",
      { path: "schedules.clearSessionChoices", mutation: true },
    );
    expect(mine.ok && mine.ctx.user.agentIds).toEqual(["agent-a"]);
  });
});
