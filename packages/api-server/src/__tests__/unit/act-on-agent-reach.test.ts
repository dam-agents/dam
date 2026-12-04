// TEST_OVERVIEW: A caller bound to some Agents, such as an API key, calls procedures that act on one Agent. One check, made before the procedure runs, answers whether every Agent the input names is in the caller's binding. It reads the Agent from the input, or from the schedule, Egress Rule or Environment the input names. A call that names an Agent outside the binding is refused with FORBIDDEN and the service is never reached, also where the procedure has no check of its own. A call inside the binding runs bound to the Agents it names. A caller who reaches every Agent keeps their own context and no record is read for them.
import { describe, expect, it, vi } from "vitest";
import type { ApiContext, UserIdentity } from "api-server-api";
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
});

const key = (agentIds: UserIdentity["agentIds"]): UserIdentity => ({
  sub: "owner-1",
  preferredUsername: "owner-1",
  scopes: ["agents:read", "agents:operate", "agents:manage"],
  agentIds,
  keyId: "key-1",
});

function contextOf(user: UserIdentity, services: object): ApiContext {
  const ctx = {
    ...services,
    user,
    withReach: (agentIds: UserIdentity["agentIds"]) =>
      contextOf({ ...user, agentIds }, services),
    actOnAgent: createActOnAgent({
      user,
      self: () => ctx,
      agentOfTarget: resolveTarget,
      editorStanding: async () => null,
      contextFor: (identity) => contextOf(identity, services),
    }),
  } as unknown as ApiContext;
  markTermsProven(ctx);
  return ctx;
}

function setup(agentIds: UserIdentity["agentIds"]) {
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
  const ctx = contextOf(key(agentIds), services);
  const caller = appRouter.createCaller(ctx);
  return { caller, services };
}

describe("a key bound to some agents, on a procedure that acts on one agent", () => {
  // TEST_SCENARIO: a key bound to agent-a lists the schedules of agent-z, which the input names. The check refuses it with the message a bound key has always got, and the schedules service is not asked.
  it("is refused an agent outside its binding before the service is reached", async () => {
    const { caller, services } = setup(["agent-a"]);
    await expect(
      caller.schedules.list({ agentId: "agent-z" }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "API key is not bound to agent agent-z",
    });
    expect(services.schedules.list).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: a key bound to agent-a calls a read or an act of each part of the API that names its Agent in the input, each time naming agent-z. None has a check of its own. Every one is refused with FORBIDDEN, and no service is reached: each service here throws when asked.
  it.each([
    ["agents.get", { id: "agent-z" }],
    ["egressRules.listForAgent", { agentId: "agent-z" }],
    ["invocations.kept", { driverAgentId: "agent-z" }],
    ["invocations.stop", { driverAgentId: "agent-z", id: "inv-1" }],
    ["kbShares.status", { agentId: "agent-z" }],
    ["metrics.overview", { agentId: "agent-z" }],
    ["skills.state", { agentId: "agent-z" }],
    ["spend.sessions", { agentId: "agent-z" }],
    ["telemetry.turns", { agentId: "agent-z", sessionId: "s-1" }],
    ["artifactLibrary.touches", { agentId: "agent-z", sessionIds: ["s-1"] }],
  ])("refuses %s on an agent outside its binding", async (path, input) => {
    const reached = vi.fn();
    const service: unknown = new Proxy(() => undefined, {
      get: () => service,
      apply: () => {
        reached();
        throw new Error("a service was reached");
      },
    });
    const ctx = contextOf(key(["agent-a"]), {});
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
      message: "API key is not bound to agent agent-z",
    });
    expect(reached).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the input names only a schedule, an Egress Rule or an Environment. The check reads the record's Agent, finds it outside the binding and refuses, so the procedure never loads the record itself.
  it("is refused a record of an agent outside its binding", async () => {
    const { caller, services } = setup(["agent-a"]);
    await expect(
      caller.schedules.get({ id: "sched-other" }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "API key is not bound to agent agent-z",
    });
    expect(services.schedules.get).not.toHaveBeenCalled();
    await expect(
      caller.egressRules.get({ id: "rule-other" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(services.egressRules.get).not.toHaveBeenCalled();
    const ctx = contextOf(key(["agent-a"]), {});
    await expect(
      ctx.actOnAgent(
        { kind: "environment", environmentId: "env-other" },
        "environments",
        { path: "environments.extend", mutation: true },
      ),
    ).resolves.toMatchObject({ ok: false, lacks: "reach" });
  });

  // TEST_SCENARIO: the same key reads a schedule of its own agent, and a schedule that does not exist. The first is answered. The second names no Agent, so the procedure runs and says the schedule is not found, as it does for anyone.
  it("reads a record of its own agent, and is told when a record is gone", async () => {
    const { caller } = setup(["agent-a"]);
    await expect(
      caller.schedules.get({ id: "sched-mine" }),
    ).resolves.toMatchObject({ id: "sched-mine", agentId: "agent-a" });
    await expect(
      caller.schedules.get({ id: "sched-gone" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  // TEST_SCENARIO: a key bound to two agents lists the schedules of one. The procedure runs in a context bound to that one agent, so nothing it reads through the context reaches the other.
  it("runs bound to the agent the input names", async () => {
    const bound: UserIdentity["agentIds"][] = [];
    const services = {
      schedules: {
        list: vi.fn(async () => []),
      },
    };
    const ctx = contextOf(key(["agent-a", "agent-b"]), services);
    const acting = await ctx.actOnAgent(
      { kind: "agent", agentId: "agent-a" },
      "view",
      { path: "schedules.list", mutation: false },
    );
    if (acting.ok) bound.push(acting.ctx.user.agentIds);
    expect(bound).toEqual([["agent-a"]]);
  });

  // TEST_SCENARIO: a key that reaches every agent of its owner asks for a schedule. It keeps its own context, and the check reads no record for it: the owner-scoped service answers, as before.
  it("costs a caller who reaches every agent no read", async () => {
    reads.mockClear();
    const services = {};
    const ctx = contextOf(key("*"), services);
    const acting = await ctx.actOnAgent(
      { kind: "schedules", scheduleIds: ["sched-other"] },
      "view",
      { path: "schedules.get", mutation: false },
    );
    expect(acting).toEqual({ ok: true, ctx });
    expect(reads).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the input names two schedules, one of the key's agent and one of another owner's agent. One record outside the binding refuses the whole call.
  it("is refused when one of several records is outside its binding", async () => {
    const ctx = contextOf(key(["agent-a", "agent-b"]), {});
    const acting = await ctx.actOnAgent(
      { kind: "schedules", scheduleIds: ["sched-mine", "sched-other"] },
      "schedules",
      { path: "schedules.clearSessionChoices", mutation: true },
    );
    expect(acting).toEqual({
      ok: false,
      error: "Forbidden",
      lacks: "reach",
      agentId: "agent-z",
    });
    const both = await ctx.actOnAgent(
      { kind: "schedules", scheduleIds: ["sched-mine", "sched-also-mine"] },
      "schedules",
      { path: "schedules.clearSessionChoices", mutation: true },
    );
    expect(both).toEqual({ ok: true, ctx });
  });
});
