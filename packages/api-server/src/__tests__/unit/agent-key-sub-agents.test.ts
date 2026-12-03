// TEST_OVERVIEW: an Agent whose own key manages the Agents it created makes sub-agents with it, as `dam agent create` does. A sub-agent is recorded as its creator's child, created with its key, holds only Connections its creator holds and follows the creator's egress, gets no provider or Secret of the owner's that the create does not name, and is swept once it has slept a week at most. It runs on its creator's provider unless it names one, and cannot create sub-agents of its own. The same key deletes only the sub-agents in its reach, and deleting an Agent deletes them with it, as the platform. The key the platform issues passes every gate on that path, from its login to the relays that `dam run` and `dam ssh` open, and no gate to any other Agent.
import { describe, expect, it, vi } from "vitest";

vi.mock("jose", () => ({
  createRemoteJWKSet: () => Object.assign(() => ({}), { reload: vi.fn() }),
  jwtVerify: vi.fn(),
}));
import type { AccessEntry, ApiContext, UserIdentity } from "api-server-api";
import { narrowestReach } from "api-server-api";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";
import { parseInfraAgent } from "../../modules/agents/infrastructure/agent-mappers.js";
import { createAuth } from "../../apps/api-server/admission/auth.js";
import { createRelayAdmission } from "../../apps/api-server/agent-proxies/upgrade.js";
import { createAgentsService } from "../../modules/agents/services/agents-service.js";
import type { ApiKeyRow } from "../../modules/api-keys/domain/types.js";
import { agentKeyAccess } from "../../modules/api-keys/services/agent-key-issuer.js";
import { createApiKeyValidator } from "../../modules/api-keys/services/api-key-validator.js";
import {
  createSubAgentCascade,
  SUB_AGENT_CASCADE_ACTOR,
} from "../../modules/agents/services/sub-agent-cascade.js";
import { callerContext } from "../helpers/caller-context.js";

const OWNER = "owner-1";
const WEEK = 7 * 24 * 60 * 60 * 1000;

const KEY_OF_CREATOR_OF_SUB_AGENT_1: AccessEntry[] = [
  { area: "agents", action: "read", reach: ["bot"] },
  { area: "agents", action: "read", reach: ["sub-agent-1"] },
  { area: "agents", action: "manage", reach: ["sub-agent-1"] },
];

function calling(
  access: AccessEntry[] | null,
  fields: Partial<UserIdentity> = {},
  identity?: UserIdentity,
) {
  const create = vi.fn(async (input: { name: string }) =>
    parseInfraAgent({
      metadata: {
        name: "sub-agent-2",
        labels: { "agent-platform.ai/owner": OWNER },
      },
      spec: { displayName: input.name, image: "example.com/agent:latest" },
    }),
  );
  const remove = vi.fn(async () => {});
  const contextOf = (user: UserIdentity): ApiContext => {
    const ctx = callerContext({
      user,
      withReach: (agentIds: UserIdentity["agentIds"]) =>
        contextOf({ ...user, agentIds }),
      agents: { create, delete: remove },
      connections: {
        getAgentConnections: async (agentId: string) => ({
          connections:
            agentId === "bot"
              ? ["github", "openai", "anthropic"].map((id) => ({
                  connectionId: id,
                  connection: { templateId: id },
                }))
              : [],
        }),
      },
    } as unknown as Partial<ApiContext>);
    markTermsProven(ctx);
    return ctx;
  };
  const caller = appRouter.createCaller(
    contextOf(
      identity ?? {
        sub: OWNER,
        preferredUsername: OWNER,
        scopes: access === null ? ["agents:read", "agents:manage"] : [],
        agentIds: access === null ? "*" : narrowestReach(access),
        ...(access === null ? {} : { access }),
        keyId: "key-1",
        actingAgent: "bot",
        ...fields,
      },
    ),
  );
  return { caller, create, remove };
}

describe("a sub-agent an Agent creates with its own key", () => {
  // TEST_SCENARIO: the creator asks for a sub-agent holding a Connection it holds, with its provider, for two weeks. The sub-agent is created as the creator's child: Connections a subset of the creator's, egress the creator's and no rules of its own, the provider it named, its model calls stamped with the creator's id so they count for the creator's spend, and swept once it has slept a week.
  it("belongs to its creator, with no more than the creator holds", async () => {
    const { caller, create } = calling(KEY_OF_CREATOR_OF_SUB_AGENT_1);
    await caller.agents.create({
      name: "sub-agent",
      connectionIds: ["github"],
      providerConnectionId: "anthropic",
      lifetimeMs: 2 * WEEK,
    });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        connectionIds: ["github"],
        providerConnectionId: "anthropic",
        inheritance: {
          parentAgentId: "bot",
          connectionsFrom: "subset",
          egressFrom: "parent",
          createdWithKey: true,
        },
        noDefaultProvider: true,
        telemetryAttributionId: "bot",
        egressPreset: "none",
        sweepable: true,
        lifetimeMs: WEEK,
      }),
    );
  });

  // TEST_SCENARIO: the create names no provider, so the sub-agent runs on its creator's: the first of the creator's providers in the order of the harness the sub-agent starts on, which a Connection that is no provider never is. The owner's own default provider is not picked for it.
  it("runs on its creator's provider when it names none", async () => {
    const { caller, create } = calling(KEY_OF_CREATOR_OF_SUB_AGENT_1);
    await caller.agents.create({ name: "sub-agent", harness: "claude-code" });
    expect(create).toHaveBeenLastCalledWith(
      expect.objectContaining({
        providerConnectionId: "anthropic",
        noDefaultProvider: true,
      }),
    );
    await caller.agents.create({ name: "sub-agent", harness: "codex" });
    expect(create).toHaveBeenLastCalledWith(
      expect.objectContaining({ providerConnectionId: "openai" }),
    );
  });

  // TEST_SCENARIO: an Agent with no sub-agent yet holds the manage entry with an empty reach. It creates its first sub-agent, which keeps the shorter lifetime it asked for, none included: deleted as soon as it sleeps.
  it("is the first one, with the lifetime it asked for", async () => {
    const { caller, create } = calling([
      { area: "agents", action: "read", reach: ["bot"] },
      { area: "agents", action: "manage", reach: [] },
    ]);
    await caller.agents.create({ name: "sub-agent", lifetimeMs: 60_000 });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ lifetimeMs: 60_000, sweepable: true }),
    );
    await caller.agents.create({ name: "sub-agent", lifetimeMs: 0 });
    expect(create).toHaveBeenLastCalledWith(
      expect.objectContaining({ lifetimeMs: 0 }),
    );
  });

  // TEST_SCENARIO: the create names a Connection, a provider or a Secret the creator does not hold. Each is refused before anything is created.
  it.each([
    { label: "a Connection", input: { connectionIds: ["slack"] } },
    { label: "a provider", input: { providerConnectionId: "bedrock" } },
    { label: "a Secret", input: { secretRef: "mine" } },
  ])("is refused $label the creator does not hold", async ({ input }) => {
    const { caller, create } = calling(KEY_OF_CREATOR_OF_SUB_AGENT_1);
    await expect(
      caller.agents.create({ name: "sub-agent", ...input }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(create).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: a key that manages one agent but is no Agent's own key has no creator to give a sub-agent to, so its create is refused.
  it("needs an Agent's own key", async () => {
    const { caller, create } = calling(KEY_OF_CREATOR_OF_SUB_AGENT_1, {
      actingAgent: undefined,
    });
    await expect(
      caller.agents.create({ name: "sub-agent" }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Only an agent's own key creates a sub-agent.",
    });
    expect(create).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: a key that manages every Agent creates as before: the create is passed on as it was asked.
  it("leaves a create that reaches every Agent as it was", async () => {
    const { caller, create } = calling(null);
    await caller.agents.create({ name: "plain", lifetimeMs: 2 * WEEK });
    expect(create).toHaveBeenCalledWith({
      name: "plain",
      lifetimeMs: 2 * WEEK,
    });
  });
});

async function botsIssuedKeyLoggedIn(created: string[]): Promise<UserIdentity> {
  const row: ApiKeyRow = {
    id: "key-1",
    ownerSub: OWNER,
    name: "bot's key",
    hash: "pk_token",
    scopes: [],
    agentIds: [],
    agentId: "bot",
    access: agentKeyAccess(),
    expiresAt: null,
    createdAt: new Date(0),
    lastUsedAt: null,
    revokedAt: null,
  };
  const { user } = await createAuth(
    { issuers: ["http://kc/realms/platform"], jwksUrl: "http://kc/jwks" },
    {
      verifyApiKey: createApiKeyValidator({
        hashToken: (token) => token,
        findByHash: async () => row,
        touchLastUsed: async () => {},
        createdBy: async (id) => (id === "bot" ? created : []),
      }),
      verifyOwnerActive: async () => "active",
    },
  ).verify("pk_token");
  return user;
}

function relayTo(user: UserIdentity) {
  const admission = createRelayAdmission({
    authenticate: async () => ({
      ok: true,
      principal: { user, azp: "", roles: [] },
    }),
    standingOf: async () => ({ role: "owner" }) as never,
    editorSockets: { track: () => {}, close: () => {} },
    isTermsAccepted: async () => true,
    surfaceAttribution: { uiClientId: "platform-ui", cliClientId: "cli" },
  });
  return async (agentId: string, kind: "acp" | "ssh") =>
    (
      await admission(
        { headers: {}, socket: {} } as never,
        new URL(`http://x/api/agents/${agentId}/${kind}?token=pk_token`),
        agentId,
        kind === "acp"
          ? { kind: "acp", permission: "sessions" }
          : { kind: "ssh", permission: "terminal" },
      )
    ).ok;
}

describe("the key the platform issues to an Agent, from login to the gates", () => {
  // TEST_SCENARIO: an Agent with no sub-agent yet runs `dam agent create` with its own key, as the platform stores and resolves it. The create passes the gate and makes a sub-agent of the Agent.
  it("creates its first sub-agent", async () => {
    const { caller, create } = calling(
      null,
      {},
      await botsIssuedKeyLoggedIn([]),
    );
    await caller.agents.create({ name: "sub-agent" });
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        inheritance: expect.objectContaining({
          parentAgentId: "bot",
          createdWithKey: true,
        }),
      }),
    );
  });

  // TEST_SCENARIO: once the sub-agent exists the same stored key reaches it on its next request. `dam run` and `dam ssh` open their relays to it, and `dam agent delete` removes it. The key opens no relay to its own Agent or to another of its owner's Agents, and deletes neither.
  it("runs, enters and deletes that sub-agent, and nothing else", async () => {
    const user = await botsIssuedKeyLoggedIn(["sub-agent-1"]);
    const relay = relayTo(user);
    expect(await relay("sub-agent-1", "acp")).toBe(true);
    expect(await relay("sub-agent-1", "ssh")).toBe(true);
    for (const id of ["bot", "other"]) {
      expect(await relay(id, "acp")).toBe(false);
      expect(await relay(id, "ssh")).toBe(false);
    }
    const { caller, remove } = calling(null, {}, user);
    await caller.agents.delete({ id: "sub-agent-1" });
    expect(remove).toHaveBeenCalledWith("sub-agent-1");
    for (const id of ["bot", "other"])
      await expect(caller.agents.delete({ id })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    expect(remove).toHaveBeenCalledOnce();
  });
});

describe("a sub-agent that tries to create its own", () => {
  // TEST_SCENARIO: every Agent's key may create sub-agents, so the one-level limit is in the create: a creator that is itself a child of another Agent is refused before anything is written.
  it("is refused, one level deep", async () => {
    const persist = vi.fn();
    const agents = createAgentsService({
      owner: OWNER,
      repo: { create: persist },
      cleanupHooks: [],
      inheritance: {
        record: async () => {},
        get: async (id: string) =>
          id === "sub-agent-1" ? { parentAgentId: "bot" } : null,
      },
    } as unknown as Parameters<typeof createAgentsService>[0]);
    await expect(
      agents.create({
        name: "deeper",
        inheritance: {
          parentAgentId: "sub-agent-1",
          connectionsFrom: "subset",
          egressFrom: "parent",
          createdWithKey: true,
        },
      }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "A sub-agent cannot create sub-agents of its own.",
    });
    expect(persist).not.toHaveBeenCalled();
  });
});

describe("deleting with a key that manages sub-agents", () => {
  // TEST_SCENARIO: the creator's key deletes its sub-agent, and is refused the delete of itself and of another Agent, which its manage entry does not reach.
  it("reaches only its sub-agents", async () => {
    const { caller, remove } = calling(KEY_OF_CREATOR_OF_SUB_AGENT_1);
    await caller.agents.delete({ id: "sub-agent-1" });
    expect(remove).toHaveBeenCalledWith("sub-agent-1");
    for (const id of ["bot", "other"])
      await expect(caller.agents.delete({ id })).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: `API key is not bound to agent ${id}`,
      });
    expect(remove).toHaveBeenCalledOnce();
  });
});

describe("deleting an Agent", () => {
  function cascade(
    created: Record<string, string[]>,
    owners: Record<string, string | null>,
    failing: string[] = [],
  ) {
    const deleted: { id: string; as: string; owner: string }[] = [];
    const forgotten: string[] = [];
    const run: (parentAgentId: string) => Promise<void> = createSubAgentCascade(
      {
        subAgentsCreatedBy: async (id) => created[id] ?? [],
        forget: async (id) => {
          forgotten.push(id);
        },
        ownerOf: async (id) => owners[id] ?? null,
        agentsFor: (owner, as) => ({
          delete: async (id) => {
            if (failing.includes(id)) throw new Error("the cluster said no");
            deleted.push({ id, as: as.actor, owner });
            await run(id);
          },
        }),
      },
    );
    return { run, deleted, forgotten };
  }

  // TEST_SCENARIO: a deleted Agent created two sub-agents, one of which created a sub-agent of its own. All three are deleted through their owner's Agents service, as the platform's cascade rather than a person.
  it("deletes its sub-agents, and theirs, as the platform", async () => {
    const { run, deleted } = cascade(
      { bot: ["sub-agent-1", "sub-agent-2"], "sub-agent-1": ["sub-agent-1a"] },
      { "sub-agent-1": OWNER, "sub-agent-2": OWNER, "sub-agent-1a": OWNER },
    );
    await run("bot");
    expect(deleted).toEqual(
      ["sub-agent-1", "sub-agent-1a", "sub-agent-2"].map((id) => ({
        id,
        as: SUB_AGENT_CASCADE_ACTOR.actor,
        owner: OWNER,
      })),
    );
  });

  // TEST_SCENARIO: one sub-agent's Agent is already gone, so only its inheritance record is left and is dropped. Another fails to delete: the rest still go, and the failure is reported, so the orphan sweep tries again.
  it("drops what is gone and keeps going past a failure", async () => {
    const { run, deleted, forgotten } = cascade(
      { bot: ["gone", "stuck", "sub-agent-2"] },
      { gone: null, stuck: OWNER, "sub-agent-2": OWNER },
      ["stuck"],
    );
    await expect(run("bot")).rejects.toThrow(
      "sub-agents of bot not deleted: stuck: the cluster said no",
    );
    expect(forgotten).toEqual(["gone"]);
    expect(deleted.map((d) => d.id)).toEqual(["sub-agent-2"]);
  });
});
