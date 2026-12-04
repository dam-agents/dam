// TEST_OVERVIEW: A sub-agent that belongs to its parent, as `dam agent create --sub-agent-of` makes it through agents.createSubAgent. The agents service decides what it gets: only Connections its parent holds, its parent's provider unless it names another of them, its parent's egress rules and spend, no egress preset of its own, and the Agent Sweep after a week asleep at most. A parent that is itself a child of any kind is refused, one level deep. The procedure acts on the parent, so an Agent's own key makes sub-agents of itself and of no other Agent, and deletes only the sub-agents that belong to it. It operates them for their sessions and terminals alone, at the relays and at the route to their runtime, so it gives a sub-agent nothing its owner did not. Deleting a parent deletes its sub-agents, as the platform.
import type { IncomingMessage } from "node:http";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { ApiContext, UserIdentity } from "api-server-api";
import { narrowestReach } from "api-server-api";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";
import { TRPCError } from "@trpc/server";

import { stubAgentsService } from "../helpers/agents-service-stub.js";
import {
  operatesAgent,
  operatesAgents,
} from "../../apps/api-server/admission/auth.js";
import { createAgentTrpcProxy } from "../../apps/api-server/agent-proxies/trpc-proxy.js";
import { createRelayAdmission } from "../../apps/api-server/agent-proxies/upgrade.js";
import type { ApiVariables } from "../../apps/api-server/deps.js";
import { createActOnAgent } from "../../apps/api-server/trpc/act-on-agent.js";
import { createAgentTargetResolver } from "../../apps/api-server/trpc/agent-target.js";
import { agentKeyAccess } from "../../modules/api-keys/services/agent-key-issuer.js";
import { resolvedAccess } from "../../modules/api-keys/domain/stored-access.js";
import { createDriverResolution } from "../../modules/invocations/services/driver-resolution.js";
import {
  createSubAgentCascade,
  SUB_AGENT_CASCADE_ACTOR,
} from "../../modules/agents/services/sub-agent-cascade.js";

const WEEK = 7 * 24 * 60 * 60 * 1000;

function service(opts: { parentIsChild?: boolean; spec?: object } = {}) {
  const { agents } = stubAgentsService(
    (id) =>
      id === "bot"
        ? { harness: "claude-code", ...(opts.spec ?? {}) }
        : { harness: "claude-code" },
    {
      inheritance: {
        record: async () => {},
        get: async () =>
          opts.parentIsChild ? { parentAgentId: "grand-parent" } : null,
      },
      grantProvisioner: {
        held: async (agentId: string) =>
          agentId === "bot"
            ? ["conn-github", "conn-openai", "conn-claude"]
            : [],
        providerHarnesses: async (ids: readonly string[]) =>
          new Map(
            [
              ["conn-openai", ["codex"]],
              ["conn-claude", ["claude-code"]],
            ].filter(([id]) => ids.includes(id as string)) as [
              string,
              string[],
            ][],
          ),
      } as never,
    },
  );
  const create = vi.fn(async (_input: unknown) => ({}) as never);
  agents.create = create;
  return { agents, create };
}

describe("a sub-agent that belongs to its parent", () => {
  // TEST_SCENARIO: the parent asks for a sub-agent with a Connection it holds, with its provider, for two weeks. The sub-agent is the parent's: Connections copied from the parent's, egress under the parent's rules with no preset of its own, the provider it named, its model calls stamped with the parent's id, and swept once it has slept a week.
  it("gets no more than its parent holds", async () => {
    const { agents, create } = service();
    await agents.createSubAgent({
      parentId: "bot",
      name: "sub-agent",
      connectionIds: ["conn-github"],
      providerConnectionId: "conn-claude",
      lifetimeMs: 2 * WEEK,
    });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "sub-agent",
        connectionIds: ["conn-github"],
        providerConnectionId: "conn-claude",
        inheritance: {
          parentAgentId: "bot",
          connectionsFrom: "subset",
          egressFrom: "parent",
          belongsToParent: true,
        },
        linkFrom: "bot",
        noDefaultProvider: true,
        egressPreset: "none",
        telemetryAttributionId: "bot",
        sweepable: true,
        lifetimeMs: WEEK,
      }),
    );
    expect(create.mock.calls[0]![0]).not.toHaveProperty("parentId");
  });

  // TEST_SCENARIO: the create names no provider, so the sub-agent runs on its parent's: the first of the parent's providers that runs the harness the sub-agent starts on, else the parent's harness; a Connection that is no provider is never picked.
  it("runs on its parent's provider when it names none", async () => {
    const { agents, create } = service();
    await agents.createSubAgent({ parentId: "bot", name: "a" });
    expect(create).toHaveBeenLastCalledWith(
      expect.objectContaining({ providerConnectionId: "conn-claude" }),
    );
    await agents.createSubAgent({
      parentId: "bot",
      name: "b",
      harness: "codex",
    });
    expect(create).toHaveBeenLastCalledWith(
      expect.objectContaining({ providerConnectionId: "conn-openai" }),
    );
  });

  // TEST_SCENARIO: a shorter lifetime is kept, none included: the sweep then takes it as soon as it sleeps.
  it("keeps a shorter lifetime it asks for", async () => {
    const { agents, create } = service();
    await agents.createSubAgent({ parentId: "bot", name: "a", lifetimeMs: 0 });
    expect(create).toHaveBeenLastCalledWith(
      expect.objectContaining({ lifetimeMs: 0, sweepable: true }),
    );
  });

  // TEST_SCENARIO: the create names a Connection or a provider the parent does not hold. It is refused before anything is created.
  it.each([
    { connectionIds: ["conn-slack"] },
    { providerConnectionId: "conn-other" },
  ])("refuses what the parent does not hold: %o", async (asked) => {
    const { agents, create } = service();
    await expect(
      agents.createSubAgent({ parentId: "bot", name: "a", ...asked }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(create).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: a parent that is itself a child, a sub-agent or an Environment, is refused: sub-agents go one level deep.
  it("refuses a parent that is itself a child", async () => {
    const { agents, create } = service({ parentIsChild: true });
    await expect(
      agents.createSubAgent({ parentId: "bot", name: "a" }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "A sub-agent cannot create sub-agents of its own.",
    });
    expect(create).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: an Environment is no parent of a sub-agent; it reads as an Agent that does not exist.
  it("refuses an Environment as parent", async () => {
    const { agents } = service({ spec: { environmentOf: "other" } });
    await expect(
      agents.createSubAgent({ parentId: "bot", name: "a" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

/* UNIT_BOUNDARY_DESCRIPTION: the caller the door makes of the key of bot, with sub-agent-1 belonging to it, as the validator resolves its stored entries. */
const access = resolvedAccess(agentKeyAccess(), {
  agentId: "bot",
  subAgents: ["sub-agent-1"],
});
const BOT_KEY: UserIdentity = {
  sub: "owner-1",
  preferredUsername: "owner-1",
  scopes: [],
  agentIds: narrowestReach(access),
  access,
  keyId: "key-bot",
  actingAgent: "bot",
};

const noRecords = createAgentTargetResolver({
  schedules: { getById: async () => null },
  egressRules: { getById: async () => null },
  environments: { get: async () => null },
  approvals: { getPending: async () => null },
});

function caller(user: UserIdentity) {
  const createSubAgent = vi.fn(async () => ({
    id: "sub-agent-2",
    name: "x",
    owner: "owner-1",
    spec: {},
  }));
  const remove = vi.fn(async () => {});
  const contextOf = (u: UserIdentity): ApiContext => {
    const ctx = {
      user: u,
      withReach: (agentIds: UserIdentity["agentIds"]) =>
        contextOf({ ...u, agentIds }),
      agents: { createSubAgent, delete: remove },
      actOnAgent: createActOnAgent({
        user: u,
        self: () => ctx,
        agentOfTarget: noRecords,
        editorStanding: async () => null,
        contextFor: contextOf,
      }),
    } as unknown as ApiContext;
    markTermsProven(ctx);
    return ctx;
  };
  return {
    api: appRouter.createCaller(contextOf(user)),
    createSubAgent,
    remove,
  };
}

async function refusal(call: Promise<unknown>): Promise<string | null> {
  try {
    await call;
    return null;
  } catch (e) {
    if (e instanceof TRPCError && e.code === "FORBIDDEN") return e.message;
    return null;
  }
}

describe("an Agent's own key and its sub-agents", () => {
  // TEST_SCENARIO: the key makes a sub-agent of its own Agent: the procedure runs, and hands the service the parent the input names.
  it("makes a sub-agent of its own Agent", async () => {
    const { api, createSubAgent } = caller(BOT_KEY);
    await api.agents.createSubAgent({ parentId: "bot", name: "reviewer" });
    expect(createSubAgent).toHaveBeenCalledWith(
      expect.objectContaining({ parentId: "bot", name: "reviewer" }),
    );
  });

  // TEST_SCENARIO: a sub-agent of another Agent, of its own sub-agent included, is refused before the service is reached: the key manages sub-agents on its own Agent alone.
  it.each(["other-agent", "sub-agent-1"])(
    "is refused a sub-agent of %s",
    async (parentId) => {
      const { api, createSubAgent } = caller(BOT_KEY);
      expect(
        await refusal(
          api.agents.createSubAgent({ parentId, name: "reviewer" }),
        ),
      ).not.toBeNull();
      expect(createSubAgent).not.toHaveBeenCalled();
    },
  );

  // TEST_SCENARIO: the key deletes a sub-agent that belongs to its Agent, and nothing else: neither its own Agent nor another of the owner's.
  it("deletes only a sub-agent that belongs to its Agent", async () => {
    const { api, remove } = caller(BOT_KEY);
    await api.agents.delete({ id: "sub-agent-1" });
    expect(remove).toHaveBeenCalledWith("sub-agent-1");
    for (const id of ["bot", "other-agent"])
      expect(await refusal(api.agents.delete({ id }))).not.toBeNull();
    expect(remove).toHaveBeenCalledTimes(1);
  });

  // TEST_SCENARIO: the key runs work in its sub-agent and is refused every change of its settings: operating a sub-agent gives no manage action but delete.
  it("changes nothing else of its sub-agent", async () => {
    const { api } = caller(BOT_KEY);
    expect(
      await refusal(api.agents.update({ id: "sub-agent-1", description: "x" })),
    ).toMatch(/^Requires one of: /);
    expect(await refusal(api.agents.restart({ id: "sub-agent-1" }))).toMatch(
      /^Requires one of: /,
    );
  });

  // TEST_SCENARIO: the key operates its sub-agent for the Agent Permissions `sessions` and `terminal` alone, never whole, and operates neither its own Agent nor another one for any permission.
  it("operates its sub-agents for sessions and terminals alone", () => {
    expect(operatesAgents(BOT_KEY)).toBe(true);
    expect(operatesAgent(BOT_KEY, "sub-agent-1", "sessions")).toBe(true);
    expect(operatesAgent(BOT_KEY, "sub-agent-1", "terminal")).toBe(true);
    expect(operatesAgent(BOT_KEY, "sub-agent-1")).toBe(false);
    expect(operatesAgent(BOT_KEY, "sub-agent-1", "connections")).toBe(false);
    expect(operatesAgent(BOT_KEY, "bot", "sessions")).toBe(false);
    expect(operatesAgent(BOT_KEY, "other-agent", "terminal")).toBe(false);
  });

  // TEST_SCENARIO: the relays `dam run` and `dam ssh connect` go through carry the calls of one permission each, so the key is let into them for its sub-agent. The relay of the runtime's whole API carries calls of many permissions and refuses the key; so does every relay to its own Agent.
  it("is let into the session and SSH relays of its sub-agent only", async () => {
    const admit = (
      agentId: string,
      relay: Parameters<ReturnType<typeof createRelayAdmission>>[3],
    ) =>
      createRelayAdmission({
        authenticate: async () =>
          ({
            ok: true,
            principal: { user: BOT_KEY, azp: "", roles: [] },
          }) as never,
        standingOf: async () => ({ role: "owner" }),
        editorSockets: { track: () => {}, close: () => {} },
        isTermsAccepted: async () => true,
        surfaceAttribution: { uiClientId: "platform-ui", cliClientId: "cli" },
      })(
        { headers: {}, socket: {} } as IncomingMessage,
        new URL(`http://x/api/agents/${agentId}/acp?token=pk_x&passive=1`),
        agentId,
        relay,
      );
    expect(
      await admit("sub-agent-1", { kind: "acp", permission: "sessions" }),
    ).toMatchObject({ ok: true });
    expect(
      await admit("sub-agent-1", { kind: "ssh", permission: "terminal" }),
    ).toMatchObject({ ok: true });
    expect(
      await admit("sub-agent-1", {
        kind: "trpc",
        permission: "sessions",
        carries: "many",
      }),
    ).toEqual({ ok: false, kind: "not-permitted" });
    expect(await admit("bot", { kind: "acp", permission: "sessions" })).toEqual(
      { ok: false, kind: "not-permitted" },
    );
  });

  // TEST_SCENARIO: the key calls its sub-agent's runtime over HTTP. A call that needs `sessions` or `terminal` is passed on, the SSH key that `dam ssh connect` registers included. A call that stays with whoever operates the Agent whole is refused, also when it shares a batch with one that is allowed, and so is every call to its own Agent.
  it("calls only the session and terminal procedures of its sub-agent's runtime", async () => {
    const passed: string[] = [];
    const app = new Hono<{ Variables: ApiVariables }>();
    app.use("*", async (c, next) => {
      c.set("user", BOT_KEY);
      await next();
    });
    app.all(
      "/api/agents/:id/trpc/*",
      createAgentTrpcProxy({
        namespace: "ns",
        verifyOwner: async () => true,
        editorRuntime: async () => false,
        ensureReady: async () => {
          passed.push("ready");
          throw new Error("no machine in a unit test");
        },
      }),
    );
    const status = async (agentId: string, paths: string) =>
      (await app.request(`/api/agents/${agentId}/trpc/${paths}`)).status;
    expect(await status("sub-agent-1", "sessions.list")).toBe(502);
    expect(await status("sub-agent-1", "ssh.authorizeKey")).toBe(502);
    expect(await status("sub-agent-1", "files.read,sessions.history")).toBe(
      502,
    );
    expect(passed).toHaveLength(3);
    expect(await status("sub-agent-1", "skills.publish")).toBe(403);
    expect(await status("sub-agent-1", "sessions.list,skills.publish")).toBe(
      403,
    );
    expect(await status("sub-agent-1", "sessions.list%2Cskills.publish")).toBe(
      403,
    );
    expect(await status("bot", "sessions.list")).toBe(403);
    expect(passed).toHaveLength(3);
  });

  // TEST_SCENARIO: what operating a sub-agent whole would give is refused to the key: a Connection or a Satellite its parent may not hold, an answer to the sub-agent's approvals, and a file put into it past its sessions.
  it("gives its sub-agent nothing its owner did not", async () => {
    const { api } = caller(BOT_KEY);
    for (const call of [
      api.connections.setAgentConnections({
        agentId: "sub-agent-1",
        connectionIds: ["conn-slack"],
      } as never),
      api.satellites.grant({ agentId: "sub-agent-1", satellite: "laptop" }),
      api.approvals.listForInstance({ agentId: "sub-agent-1" } as never),
      api.files.upload({
        agentId: "sub-agent-1",
        path: "notes.txt",
        contentBase64: "",
      }),
    ])
      expect(await refusal(call)).toMatch(/^Requires one of: /);
  });

  // TEST_SCENARIO: before its Agent has a sub-agent, the key operates no Agent; its entries that reach no Agent do not narrow what it reads.
  it("operates nothing before it has a sub-agent", () => {
    const none = resolvedAccess(agentKeyAccess(), {
      agentId: "bot",
      subAgents: [],
    });
    const key = { ...BOT_KEY, access: none, agentIds: narrowestReach(none) };
    expect(operatesAgent(key, "bot", "sessions")).toBe(false);
    expect(operatesAgent(key, "sub-agent-1", "sessions")).toBe(false);
    expect(key.agentIds).toEqual(["bot"]);
  });

  // TEST_SCENARIO: a person signed in makes a sub-agent of any of their Agents.
  it("lets the owner make a sub-agent of their Agent", async () => {
    const { api, createSubAgent } = caller({
      sub: "owner-1",
      preferredUsername: "owner-1",
      scopes: ["agents:read", "agents:operate", "agents:manage"],
      agentIds: "*",
    });
    await api.agents.createSubAgent({ parentId: "other-agent", name: "h" });
    expect(createSubAgent).toHaveBeenCalled();
  });
});

describe("deleting a parent", () => {
  // TEST_SCENARIO: a parent with two sub-agents is deleted. Each goes through its owner's agents service, as the platform; one already gone only loses its record; one that fails does not keep the other, and the failure is thrown after.
  it("deletes its sub-agents, as the platform", async () => {
    const deleted: string[] = [];
    const forgot: string[] = [];
    const as: unknown[] = [];
    const cascade = createSubAgentCascade({
      subAgentsOf: async () => ["sub-1", "sub-gone", "sub-fails", "sub-2"],
      forget: async (id) => void forgot.push(id),
      ownerOf: async (id) => (id === "sub-gone" ? null : "owner-1"),
      agentsFor: (_owner, actor) => {
        as.push(actor);
        return {
          delete: async (id) => {
            if (id === "sub-fails") throw new Error("busy");
            deleted.push(id);
          },
        };
      },
    });
    await expect(cascade("bot")).rejects.toThrow(
      "sub-agents of bot not deleted: sub-fails: busy",
    );
    expect(deleted).toEqual(["sub-1", "sub-2"]);
    expect(forgot).toEqual(["sub-gone"]);
    expect(as.every((a) => a === SUB_AGENT_CASCADE_ACTOR)).toBe(true);
  });
});

describe("the launch chain of a sub-agent", () => {
  // TEST_SCENARIO: a sub-agent has no Invocation, so its parent is the next link: its network rules and spend resolve to the parent's root. A child launched by the sub-agent through an Invocation resolves through the sub-agent to the same root, and an Agent with neither link is its own root.
  it("leads to its parent's root", async () => {
    const resolution = createDriverResolution({
      repo: {
        get: async (id: string) =>
          (id === "invoked" ? { driverAgentId: "sub-1" } : null) as never,
      },
      parentOwning: async (id) => (id === "sub-1" ? "bot" : null),
    });
    expect(await resolution.resolveRoot("sub-1")).toBe("bot");
    expect(await resolution.resolveRoot("invoked")).toBe("bot");
    expect(await resolution.resolveRoot("bot")).toBe("bot");
  });
});
