// TEST_OVERVIEW: An Agent's own key on the API, after the door lets it through. The key holds the access entries the platform wrote for it, and the procedures' declared rules answer it as any other key: it reads its own Agent and manages that Agent's schedules, is refused every other Agent, and changes nothing else. An act the owner makes in their own name, such as accepting the Terms of Use, is refused to it, and so is everything that needs a person signed in.
import { describe, expect, it } from "vitest";
import {
  narrowestReach,
  type ApiContext,
  type UserIdentity,
} from "api-server-api";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";
import { TRPCError } from "@trpc/server";

import { createActOnAgent } from "../../apps/api-server/trpc/act-on-agent.js";
import { createAgentTargetResolver } from "../../apps/api-server/trpc/agent-target.js";
import { agentKeyAccess } from "../../modules/api-keys/index.js";
import { resolvedAccess } from "../../modules/api-keys/domain/stored-access.js";

const access = resolvedAccess(agentKeyAccess(), {
  agentId: "agent-a",
  subAgents: [],
});

/* UNIT_BOUNDARY_DESCRIPTION: the caller the door makes of the key of agent-a, as `verifyApiKey` builds it. */
const AGENT_KEY: UserIdentity = {
  sub: "owner-1",
  preferredUsername: "owner-1",
  scopes: [],
  agentIds: narrowestReach(access),
  access,
  keyId: "key-agent-a",
  actingAgent: "agent-a",
};

const resolveTarget = createAgentTargetResolver({
  schedules: {
    getById: async (id) => ({
      agentId: id === "sched-z" ? "agent-z" : "agent-a",
    }),
  },
  egressRules: { getById: async () => null },
  environments: { get: async () => null },
  approvals: { getPending: async () => null },
});

const reached = new Error("the service was reached");

function contextOf(user: UserIdentity, seen: UserIdentity[]): ApiContext {
  const service: unknown = new Proxy(() => undefined, {
    get: () => service,
    apply: () => {
      seen.push(user);
      throw reached;
    },
  });
  /* UNIT_BOUNDARY_DESCRIPTION: what the context holds as its own, so a gate that narrows the caller, whose context tRPC spreads into a new object, keeps them; every service is the proxy that records the call. */
  const own: Record<string, unknown> = {
    user,
    withReach: (agentIds: UserIdentity["agentIds"]) =>
      contextOf({ ...user, agentIds }, seen),
  };
  const ctx = new Proxy(own, {
    get: (target, key) => (key in target ? target[key as string] : service),
  }) as unknown as ApiContext;
  own.actOnAgent = createActOnAgent({
    user,
    self: () => ctx,
    agentOfTarget: resolveTarget,
    editorStanding: async () => null,
    contextFor: (identity) => contextOf(identity, seen),
  });
  markTermsProven(ctx);
  return ctx;
}

async function call(path: string, input?: unknown) {
  const seen: UserIdentity[] = [];
  const fn = path
    .split(".")
    .reduce<unknown>(
      (at, key) => (at as Record<string, unknown>)[key],
      appRouter.createCaller(contextOf(AGENT_KEY, seen)),
    ) as (input?: unknown) => Promise<unknown>;
  try {
    await fn(input);
    return { refused: null, seen };
  } catch (e) {
    if (e === reached) return { refused: null, seen };
    if (e instanceof TRPCError && e.code === "FORBIDDEN")
      return { refused: e.message, seen };
    return { refused: null, seen };
  }
}

describe("an Agent's own key on the API", () => {
  // TEST_SCENARIO: the key reads its own Agent and the Agent's schedules: the procedure runs, bound to that one Agent.
  it.each([
    ["agents.get", { id: "agent-a" }],
    ["schedules.list", { agentId: "agent-a" }],
    ["egressRules.listForAgent", { agentId: "agent-a" }],
  ])("reads its own Agent through %s", async (path, input) => {
    const { refused, seen } = await call(path, input);
    expect(refused).toBeNull();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((u) => u.agentIds !== "*")).toBe(true);
    expect(seen.flatMap((u) => u.agentIds)).toEqual(
      expect.arrayContaining(["agent-a"]),
    );
  });

  // TEST_SCENARIO: a list across the owner's Agents runs bound to the key's one Agent, so the service lists that Agent alone.
  it("lists agents bound to its own Agent", async () => {
    const { refused, seen } = await call("agents.list");
    expect(refused).toBeNull();
    expect(seen[0]?.agentIds).toEqual(["agent-a"]);
  });

  // TEST_SCENARIO: the same reads of another Agent of the same owner are refused before the procedure runs.
  it.each([
    ["agents.get", { id: "agent-z" }],
    ["schedules.list", { agentId: "agent-z" }],
    ["egressRules.listForAgent", { agentId: "agent-z" }],
  ])("is refused another Agent through %s", async (path, input) => {
    const { refused, seen } = await call(path, input);
    expect(refused).toBe("API key is not bound to agent agent-z");
    expect(seen).toEqual([]);
  });

  // TEST_SCENARIO: it manages its own Agent's schedules: a change of one of them runs, bound to that one Agent.
  it.each([
    ["schedules.toggle", { id: "sched-a", enabled: false }],
    ["schedules.delete", { id: "sched-a" }],
    ["schedules.runNow", { id: "sched-a" }],
  ])("changes a schedule of its own Agent through %s", async (path, input) => {
    const { refused, seen } = await call(path, input);
    expect(refused).toBeNull();
    expect(seen[0]?.agentIds).toEqual(["agent-a"]);
  });

  // TEST_SCENARIO: a schedule of another Agent of the same owner is refused before the procedure runs.
  it.each([
    ["schedules.toggle", { id: "sched-z", enabled: false }],
    ["schedules.delete", { id: "sched-z" }],
  ])(
    "is refused a schedule of another Agent through %s",
    async (path, input) => {
      const { refused, seen } = await call(path, input);
      expect(refused).toBe("API key is not bound to agent agent-z");
      expect(seen).toEqual([]);
    },
  );

  // TEST_SCENARIO: it changes nothing else, not even on its own Agent: every other write needs an action or a permission its entries do not hold there. Deleting and operating it holds on its sub-agents alone, so on its own Agent the one-Agent check refuses it.
  it.each([
    ["agents.update", { id: "agent-a", description: "x" }],
    ["agents.delete", { id: "agent-a" }],
    ["agents.restart", { id: "agent-a" }],
    ["agents.create", { name: "minion" }],
    [
      "files.upload",
      { agentId: "agent-a", path: "notes.txt", contentBase64: "" },
    ],
  ])("is refused the write %s", async (path, input) => {
    const { refused, seen } = await call(path, input);
    expect(refused).toMatch(
      /^Requires one of: |^API key is not bound to agent agent-a$/,
    );
    expect(seen).toEqual([]);
  });

  // TEST_SCENARIO: an act in the owner's own name is the owner's, so the Agent's key is refused it; reading the Terms is not such an act.
  it("is refused accepting the Terms and the usage note, but reads the Terms", async () => {
    expect((await call("terms.accept", { version: "v1" })).refused).toMatch(
      /^An agent's own key cannot do this/,
    );
    expect(
      (await call("usage.entryPointChosen", { choice: "chat" })).refused,
    ).toMatch(/^An agent's own key cannot do this/);
    expect((await call("terms.current")).refused).toBeNull();
  });

  // TEST_SCENARIO: what needs a person signed in, such as making a key, and what reaches credentials, is refused.
  it.each([
    ["apiKeys.create", { name: "k", scopes: ["agents:read"] }],
    ["connections.list", undefined],
  ])("is refused %s", async (path, input) => {
    const { refused, seen } = await call(path, input);
    expect(refused).not.toBeNull();
    expect(seen).toEqual([]);
  });
});
