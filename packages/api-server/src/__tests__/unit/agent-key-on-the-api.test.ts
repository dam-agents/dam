// TEST_OVERVIEW: An Agent key, on the API. What it may do is two lists of scopes: on its own Agent and on the sub-agents that belong to it. A procedure on one Agent or across Agents answers the key by those lists and by which Agent the input names, and runs bound to that Agent. Every procedure on the owner's account refuses the key. With what the platform gives every Agent's own key, it reads its own Agent and manages its schedules, and nothing else.
import { describe, expect, it } from "vitest";
import type { ApiContext, Scope, UserIdentity } from "api-server-api";
import { appRouter } from "api-server-api/router";
import { AGENT_KEY_NOT_HERE, markTermsProven } from "api-server-api/trpc";
import { TRPCError } from "@trpc/server";

import {
  createAcrossAgents,
  createActOnAgent,
} from "../../apps/api-server/trpc/act-on-agent.js";
import { createAgentTargetResolver } from "../../apps/api-server/trpc/agent-target.js";
import { AGENT_OWN_KEY_SCOPES } from "../../modules/api-keys/index.js";

/* UNIT_BOUNDARY_DESCRIPTION: the caller the door makes of the key of agent-a, as `verifyApiKey` builds it, holding the given lists. */
const keyOfAgentA = (lists: {
  itself: readonly Scope[];
  subAgents: readonly Scope[];
}): UserIdentity => ({
  sub: "owner-1",
  preferredUsername: "owner-1",
  holder: { kind: "agentKey", agentId: "agent-a", ...lists },
  agentIds: ["agent-a"],
  keyId: "key-agent-a",
});

const SCHEDULES: Record<string, string> = {
  "sched-own": "agent-a",
  "sched-of-sub": "sub-1",
  "sched-other": "agent-z",
};

const ENVIRONMENTS: Record<string, string> = {
  "env-own": "agent-a",
  "env-of-sub": "sub-1",
};

const ARTIFACTS: Record<string, string | null> = {
  "art-own": "agent-a",
  "art-of-sub": "sub-1",
  "art-of-owner": null,
  "art-other": "agent-z",
};

const resolveTarget = createAgentTargetResolver({
  schedules: {
    getById: async (id) =>
      SCHEDULES[id] === undefined ? null : { agentId: SCHEDULES[id] },
  },
  egressRules: { getById: async () => null },
  environments: {
    get: async (id) =>
      ENVIRONMENTS[id] === undefined
        ? null
        : { owningAgentId: ENVIRONMENTS[id] },
  },
  approvals: { getPending: async () => null },
  artifacts: {
    getById: async (id) =>
      id in ARTIFACTS ? { agentId: ARTIFACTS[id] ?? null } : null,
  },
});

const subAgentParent = async (agentId: string) =>
  agentId === "sub-1" ? "agent-a" : agentId === "sub-of-z" ? "agent-z" : null;

const reached = new Error("the service was reached");

const SERVICES = [
  "agents",
  "artifactLibrary",
  "invocationsQuery",
  "schedules",
  "skills",
  "environments",
  "egressRules",
  "connections",
  "apiKeys",
  "terms",
  "usage",
  "telemetry",
  "metrics",
] as const;

function contextOf(user: UserIdentity, seen: UserIdentity[]): ApiContext {
  const service: unknown = new Proxy(() => undefined, {
    get: () => service,
    apply: () => {
      seen.push(user);
      throw reached;
    },
  });
  const ctx = {
    ...Object.fromEntries(SERVICES.map((name) => [name, service])),
    user,
    actOnAgent: createActOnAgent({
      user,
      self: () => ctx,
      agentOfTarget: resolveTarget,
      editorStanding: async () => null,
      subAgentParent,
      contextFor: (identity) => contextOf(identity, seen),
    }),
    acrossAgents: createAcrossAgents({
      user,
      self: () => ctx,
      contextFor: (identity) => contextOf(identity, seen),
      subAgentsOf: async (agentId) => (agentId === "agent-a" ? ["sub-1"] : []),
    }),
  } as unknown as ApiContext;
  markTermsProven(ctx);
  return ctx;
}

async function call(user: UserIdentity, path: string, input?: unknown) {
  const seen: UserIdentity[] = [];
  const fn = path
    .split(".")
    .reduce<unknown>(
      (at, key) => (at as Record<string, unknown>)[key],
      appRouter.createCaller(contextOf(user, seen)),
    ) as (input?: unknown) => Promise<unknown>;
  try {
    await fn(input);
    return { refused: null, boundTo: seen.map((u) => u.agentIds) };
  } catch (e) {
    if (e instanceof TRPCError && e.code === "FORBIDDEN")
      return { refused: e.message, boundTo: seen.map((u) => u.agentIds) };
    if (e instanceof TRPCError && e.cause === reached)
      return { refused: null, boundTo: seen.map((u) => u.agentIds) };
    throw e;
  }
}

const CRON = {
  name: "nightly",
  cron: "0 3 * * *",
  task: "tidy up",
  sessionMode: "fresh",
};

describe("the key the platform gives every Agent", () => {
  const key = keyOfAgentA(AGENT_OWN_KEY_SCOPES);

  // TEST_SCENARIO: the key reads its own Agent: the procedure runs, bound to that one Agent.
  it("reads its own Agent", async () => {
    expect(await call(key, "agents.get", { id: "agent-a" })).toEqual({
      refused: null,
      boundTo: [["agent-a"]],
    });
  });

  // TEST_SCENARIO: the list of Agents runs bound to the key's own Agent, so the service lists that Agent alone.
  it("lists its own Agent alone", async () => {
    const { refused, boundTo } = await call(key, "agents.list");
    expect(refused).toBeNull();
    expect(boundTo[0]).toEqual(["agent-a"]);
  });

  // TEST_SCENARIO: another Agent of the same owner, and a sub-agent while the key holds nothing on sub-agents, are refused before the procedure runs.
  it.each([
    [
      "agent-z",
      "This agent's key acts on its own agent and its sub-agents, not on agent agent-z.",
    ],
    ["sub-1", "This agent's key does not hold agent:read there."],
  ])("is refused reading %s", async (id, message) => {
    expect(await call(key, "agents.get", { id })).toEqual({
      refused: message,
      boundTo: [],
    });
  });

  // TEST_SCENARIO: the key manages the schedules of its own Agent: it lists them, makes one and deletes one, each bound to that one Agent. The delete names only the schedule, and the Agent is read from it.
  it.each([
    ["schedules.list", { agentId: "agent-a" }],
    ["schedules.createCron", { ...CRON, agentId: "agent-a" }],
    ["schedules.delete", { id: "sched-own" }],
  ])("is let through %s on its own Agent", async (path, input) => {
    expect(await call(key, path, input)).toEqual({
      refused: null,
      boundTo: [["agent-a"]],
    });
  });

  // TEST_SCENARIO: the list of schedules across the owner's Agents runs bound to the key's own Agent, so it lists that Agent's schedules alone.
  it("lists the schedules of its own Agent alone across Agents", async () => {
    const { refused, boundTo } = await call(key, "schedules.listForOwner");
    expect(refused).toBeNull();
    expect(boundTo[0]).toEqual(["agent-a"]);
  });

  // TEST_SCENARIO: a schedule for another Agent of the same owner is refused, whether the call names the Agent or only a schedule of it.
  it.each([
    ["schedules.createCron", { ...CRON, agentId: "agent-z" }],
    ["schedules.delete", { id: "sched-other" }],
  ])("is refused %s on another Agent", async (path, input) => {
    expect(await call(key, path, input)).toEqual({
      refused:
        "This agent's key acts on its own agent and its sub-agents, not on agent agent-z.",
      boundTo: [],
    });
  });

  // TEST_SCENARIO: a scope the key does not hold is refused on its own Agent too, before the input is read: its Egress Rules and a delete. A change of its settings asks for a scope no Agent key ever holds, and the refusal says so.
  it.each([
    [
      "egressRules.listForAgent",
      { agentId: "agent-a" },
      "This agent's key does not hold egressRules:read.",
    ],
    [
      "agents.delete",
      { id: "agent-a" },
      "This agent's key does not hold agent:delete.",
    ],
    [
      "agents.update",
      { id: "agent-a", description: "x" },
      "An agent's key never holds settings:manage.",
    ],
  ])("is refused %s on its own Agent", async (path, input, refused) => {
    expect(await call(key, path, input)).toEqual({ refused, boundTo: [] });
  });

  // TEST_SCENARIO: a procedure on the owner's account, and one any credential may call, refuses the key whatever it holds: making an Agent or a key, the owner's connections, the Terms of Use and the usage note.
  it.each([
    ["agents.create", { name: "minion" }],
    ["apiKeys.create", { name: "k", scopes: ["agent:read"] }],
    ["connections.list", undefined],
    ["terms.accept", { version: "v1" }],
    ["terms.current", undefined],
    ["usage.entryPointChosen", { choice: "chat" }],
  ])("is refused %s", async (path, input) => {
    expect(await call(key, path, input)).toEqual({
      refused: AGENT_KEY_NOT_HERE,
      boundTo: [],
    });
  });
});

describe("a key that holds scopes on its Agent and on its sub-agents", () => {
  const key = keyOfAgentA({
    itself: ["agent:read", "schedules:manage"],
    subAgents: ["agent:read", "schedules:read"],
  });

  // TEST_SCENARIO: managing a thing gives reading it: the key lists the schedules of its own Agent, and makes one there.
  it("reads and manages the schedules of its own Agent", async () => {
    expect(await call(key, "schedules.list", { agentId: "agent-a" })).toEqual({
      refused: null,
      boundTo: [["agent-a"]],
    });
    expect(
      await call(key, "schedules.createCron", { ...CRON, agentId: "agent-a" }),
    ).toEqual({ refused: null, boundTo: [["agent-a"]] });
  });

  // TEST_SCENARIO: on a sub-agent that belongs to its Agent the key does what the second list holds, bound to that sub-agent alone, also where the input names only a schedule of it.
  it("reads a sub-agent and its schedules, bound to the sub-agent", async () => {
    expect(await call(key, "agents.get", { id: "sub-1" })).toEqual({
      refused: null,
      boundTo: [["sub-1"]],
    });
    expect(await call(key, "schedules.get", { id: "sched-of-sub" })).toEqual({
      refused: null,
      boundTo: [["sub-1"]],
    });
  });

  // TEST_SCENARIO: the list for sub-agents holds reading schedules, not managing them, so a change of a sub-agent's schedule is refused though the key manages its own.
  it("is refused managing a schedule of a sub-agent", async () => {
    expect(await call(key, "schedules.delete", { id: "sched-of-sub" })).toEqual(
      {
        refused: "This agent's key does not hold schedules:manage there.",
        boundTo: [],
      },
    );
  });

  // TEST_SCENARIO: the key deletes a schedule that does not exist, so the input names no Agent. The procedure runs bound to no Agent at all, never to the key's own, so nothing it could find is in reach.
  it("runs bound to no Agent when the record it names does not exist", async () => {
    expect(await call(key, "schedules.delete", { id: "sched-gone" })).toEqual({
      refused: null,
      boundTo: [[]],
    });
  });

  // TEST_SCENARIO: an Agent that is neither the key's own nor a sub-agent of it is refused, also a sub-agent of another Agent and a schedule of another Agent.
  it.each([
    ["agents.get", { id: "agent-z" }, "agent-z"],
    ["agents.get", { id: "sub-of-z" }, "sub-of-z"],
    ["schedules.get", { id: "sched-other" }, "agent-z"],
  ])("is refused %s of another Agent", async (path, input, agentId) => {
    expect(await call(key, path, input)).toEqual({
      refused: `This agent's key acts on its own agent and its sub-agents, not on agent ${agentId}.`,
      boundTo: [],
    });
  });

  // TEST_SCENARIO: a read that may name an Agent and names none is a read of the owner's account, and refuses an Agent key whatever it holds. The same read that names the key's own Agent answers, bound to it.
  it("is refused a read that names no Agent", async () => {
    const reads = keyOfAgentA({
      itself: ["metrics:read"],
      subAgents: ["metrics:read"],
    });
    expect(await call(reads, "metrics.overview", {})).toEqual({
      refused:
        "An agent's key acts on its own agent and its sub-agents, never on the owner's account.",
      boundTo: [],
    });
    expect(
      await call(reads, "metrics.overview", { agentId: "agent-a" }),
    ).toEqual({ refused: null, boundTo: [["agent-a"]] });
  });

  // TEST_SCENARIO: a read across Agents runs bound to the Agents the key holds the scope on: its own and its sub-agents.
  it("lists its own Agent and its sub-agents", async () => {
    const { refused, boundTo } = await call(key, "agents.list");
    expect(refused).toBeNull();
    expect(boundTo[0]).toEqual(["agent-a", "sub-1"]);
  });
});

describe("a key that deletes sub-agents and manages its own artifacts and skills", () => {
  const key = keyOfAgentA({
    itself: ["agent:delete", "artifacts:manage", "skills:manage"],
    subAgents: ["agent:delete", "artifacts:manage", "skills:manage"],
  });
  const SKILL = {
    source: "https://github.com/example/skills",
    name: "review",
    version: "abc123",
  };

  // TEST_SCENARIO: the key installs a skill on its own Agent, bound to that one Agent. On a sub-agent it is refused, though its list for sub-agents names the scope, because the table's row never gives that list skills; on another Agent it is refused too.
  it("installs a skill on its own Agent alone", async () => {
    expect(
      await call(key, "skills.install", { ...SKILL, agentId: "agent-a" }),
    ).toEqual({ refused: null, boundTo: [["agent-a"]] });
    expect(
      await call(key, "skills.install", { ...SKILL, agentId: "sub-1" }),
    ).toEqual({
      refused: "This agent's key does not hold skills:manage there.",
      boundTo: [],
    });
    expect(
      await call(key, "skills.install", { ...SKILL, agentId: "agent-z" }),
    ).toEqual({ refused: NOT_ITS_AGENT("agent-z"), boundTo: [] });
  });
  const NOT_ITS_AGENT = (agentId: string) =>
    `This agent's key acts on its own agent and its sub-agents, not on agent ${agentId}.`;

  // TEST_SCENARIO: the key deletes a sub-agent that belongs to its Agent, bound to that sub-agent alone. It is refused deleting its own Agent, though its list for its own Agent names the scope, because the table's row never gives that list a delete; and it is refused deleting another Agent.
  it("deletes a sub-agent, never its own Agent or another", async () => {
    expect(await call(key, "agents.delete", { id: "sub-1" })).toEqual({
      refused: null,
      boundTo: [["sub-1"]],
    });
    expect(await call(key, "agents.delete", { id: "agent-a" })).toEqual({
      refused: "This agent's key does not hold agent:delete there.",
      boundTo: [],
    });
    expect(await call(key, "agents.delete", { id: "agent-z" })).toEqual({
      refused: NOT_ITS_AGENT("agent-z"),
      boundTo: [],
    });
  });

  // TEST_SCENARIO: the key makes an artifact for its own Agent, and changes, shares and deletes one of its own Agent's artifacts, each bound to that one Agent. The calls that name only an artifact read its Agent from it.
  it.each([
    [
      "artifactLibrary.create",
      { title: "t", content: "c", agentId: "agent-a" },
    ],
    ["artifactLibrary.update", { id: "art-own", title: "t" }],
    ["artifactLibrary.setSharing", { id: "art-own", visibility: "private" }],
    ["artifactLibrary.delete", { id: "art-own" }],
  ])("is let through %s on its own Agent", async (path, input) => {
    expect(await call(key, path, input)).toEqual({
      refused: null,
      boundTo: [["agent-a"]],
    });
  });

  // TEST_SCENARIO: an artifact of a sub-agent is refused, though the key's list for sub-agents names the scope, because the table's row never gives that list artifacts; so is one of another Agent, and making an artifact for either.
  it.each([
    ["artifactLibrary.update", { id: "art-of-sub", title: "t" }, null],
    ["artifactLibrary.delete", { id: "art-of-sub" }, null],
    [
      "artifactLibrary.create",
      { title: "t", content: "c", agentId: "sub-1" },
      null,
    ],
    ["artifactLibrary.update", { id: "art-other", title: "t" }, "agent-z"],
    ["artifactLibrary.setSharing", { id: "art-other" }, "agent-z"],
    [
      "artifactLibrary.create",
      { title: "t", content: "c", agentId: "agent-z" },
      "agent-z",
    ],
  ])("is refused %s %j", async (path, input, other) => {
    expect(await call(key, path, input)).toEqual({
      refused:
        other === null
          ? "This agent's key does not hold artifacts:manage there."
          : NOT_ITS_AGENT(other),
      boundTo: [],
    });
  });

  // TEST_SCENARIO: an artifact of the owner's own belongs to no Agent, so a change of it runs bound to no Agent at all, and the library finds nothing in reach. Making an artifact that names no Agent would make one of the owner's own, and is refused.
  it("reaches no artifact of the owner's own", async () => {
    expect(
      await call(key, "artifactLibrary.delete", { id: "art-of-owner" }),
    ).toEqual({ refused: null, boundTo: [[]] });
    expect(
      await call(key, "artifactLibrary.create", { title: "t", content: "c" }),
    ).toEqual({ refused: AGENT_KEY_NOT_HERE, boundTo: [] });
  });
});

describe("a key that manages its own Agent's Environments", () => {
  const key = keyOfAgentA({
    itself: ["environments:manage", "environmentMembers:manage"],
    subAgents: ["environments:manage", "environmentMembers:manage"],
  });

  // TEST_SCENARIO: the key keeps its own Agent's Environment awake, changes when it expires, "never" included, and deletes it, each bound to that one Agent, as the Agent's own Environment tools do.
  it.each([
    ["environments.setAwake", { id: "env-own", awake: true }],
    ["environments.extend", { id: "env-own", expiresAt: "never" }],
    ["environments.delete", { id: "env-own" }],
  ])("is let through %s on its own Agent", async (path, input) => {
    expect(await call(key, path, input)).toEqual({
      refused: null,
      boundTo: [["agent-a"]],
    });
  });

  // TEST_SCENARIO: who may open an Environment is never an Agent key's to choose, on its own Agent or any other, whatever its lists name: the Agent's own tools refuse it too.
  it.each([
    [
      "environments.setMembers",
      { id: "env-own", emails: ["someone@example.com"] },
    ],
    [
      "environments.setAgentMembers",
      { owningAgentId: "agent-a", emails: ["someone@example.com"] },
    ],
  ])("is refused %s", async (path, input) => {
    expect(await call(key, path, input)).toEqual({
      refused: "An agent's key never holds environmentMembers:manage.",
      boundTo: [],
    });
  });

  // TEST_SCENARIO: a sub-agent's Environment is refused, though the key's list for sub-agents names the scope, because the table's row never gives that list Environments.
  it("is refused deleting a sub-agent's Environment", async () => {
    expect(
      await call(key, "environments.delete", { id: "env-of-sub" }),
    ).toEqual({
      refused: "This agent's key does not hold environments:manage there.",
      boundTo: [],
    });
  });
});
