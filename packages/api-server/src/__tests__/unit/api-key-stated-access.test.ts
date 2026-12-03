// TEST_OVERVIEW: an API key can hold access entries of its own, each action with its own reach. Only the platform writes them, on the key it issues to an Agent; a person makes keys of scopes and one binding, stored as before. The login turns a key with entries into a caller that holds them, and each procedure runs in the reach of the area and action it needs.
import { describe, expect, it, vi } from "vitest";

vi.mock("jose", () => ({
  createRemoteJWKSet: () => Object.assign(() => ({}), { reload: vi.fn() }),
  jwtVerify: vi.fn(),
}));

import {
  narrowestReach,
  type AccessEntry,
  type ApiContext,
  type UserIdentity,
} from "api-server-api";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";

import {
  createAuth,
  operatesAgent,
  operatesAgents,
} from "../../apps/api-server/admission/auth.js";
import type {
  ApiKeyRow,
  NewApiKey,
  StoredAccessEntry,
} from "../../modules/api-keys/domain/types.js";
import { createApiKeyValidator } from "../../modules/api-keys/services/api-key-validator.js";
import { agentKeyAccess } from "../../modules/api-keys/services/agent-key-issuer.js";
import { createApiKeysService } from "../../modules/api-keys/services/api-keys-service.js";
import { callerContext } from "../helpers/caller-context.js";

const OWNER = "owner-1";

const READS_ALL_OPERATES_BOT: AccessEntry[] = [
  { area: "agents", action: "read", reach: "all" },
  { area: "agents", action: "operate", reach: ["bot"] },
];

const rowOf = (row: NewApiKey): ApiKeyRow => ({
  ...row,
  createdAt: new Date(0),
  lastUsedAt: null,
  revokedAt: null,
});

function keysDeps(owned: string[] = ["bot", "other"]) {
  return {
    ownerSub: OWNER,
    surface: "web",
    list: async () => [],
    insert: async (row: NewApiKey) => rowOf(row),
    revoke: async () => true,
    mintToken: () => ({ token: "pk_token", hash: "hash" }),
    isAgentOwnedBy: async (id: string) => owned.includes(id),
    createdBy: async (id: string) => (id === "bot" ? ["sub-agent-1"] : []),
  };
}

function service(owned?: string[]) {
  const rows: NewApiKey[] = [];
  const deps = keysDeps(owned);
  const keys = createApiKeysService({
    ...deps,
    insert: async (row) => {
      rows.push(row);
      return rowOf(row);
    },
  });
  return { keys, rows };
}

describe("the key the platform issues to an Agent", () => {
  // TEST_SCENARIO: an Agent's key reads its Agent, and operates and manages the sub-agents it created, by relation, so a sub-agent created later is in reach without a new key. The owner's key list shows the agents those relations name now.
  it("reads its agent and drives its sub-agents, shown by id in the key list", async () => {
    const access = agentKeyAccess();
    expect(access).toEqual([
      { area: "agents", action: "read", reach: "self" },
      { area: "agents", action: "operate", reach: "created" },
      { area: "agents", action: "manage", reach: "created" },
    ]);
    const row = rowOf({
      id: "key-1",
      ownerSub: OWNER,
      name: "bot's key",
      hash: "pk_token",
      scopes: [],
      agentIds: [],
      agentId: "bot",
      access,
      expiresAt: null,
    });
    const view = createApiKeysService({
      ...keysDeps(),
      list: async () => [row],
    });
    expect((await view.list())[0]?.access).toEqual([
      { area: "agents", action: "read", reach: ["bot"] },
      { area: "agents", action: "operate", reach: ["sub-agent-1"] },
      { area: "agents", action: "manage", reach: ["sub-agent-1"] },
    ]);
  });
});

describe("a key the owner makes with scopes", () => {
  // TEST_SCENARIO: a key made of scopes and one binding is stored as before, with no entries of its own, and its view shows one entry for each scope with the binding as reach. A key with no binding reaches every agent.
  it("is stored as before, and reads as entries", async () => {
    const { keys, rows } = service();
    const bound = await keys.create({
      name: "ci",
      scopes: ["agents:read", "agents:operate"],
      agentIds: ["bot"],
    });
    expect(rows[0]).toMatchObject({
      scopes: ["agents:read", "agents:operate"],
      agentIds: ["bot"],
      access: null,
    });
    expect(bound.key.access).toEqual([
      { area: "agents", action: "read", reach: ["bot"] },
      { area: "agents", action: "operate", reach: ["bot"] },
    ]);
    const open = await keys.create({
      name: "ci",
      scopes: ["agents:manage"],
      agentIds: "*",
    });
    expect(rows[1]).toMatchObject({ agentIds: null, access: null });
    expect(open.key.access).toEqual([
      { area: "agents", action: "manage", reach: "all" },
    ]);
  });

  // TEST_SCENARIO: a key that manages agents and is bound to one agent is refused, as before entries.
  it("still refuses a bound key that manages agents", async () => {
    const { keys } = service();
    await expect(
      keys.create({
        name: "ci",
        scopes: ["agents:read", "agents:manage"],
        agentIds: ["bot"],
      }),
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("agents:manage keys must be"),
    });
  });
});

function login(
  access: readonly StoredAccessEntry[] | null,
  of: { agentId: string | null; created: string[] } = {
    agentId: null,
    created: [],
  },
) {
  const row: ApiKeyRow = rowOf({
    id: "key-1",
    ownerSub: OWNER,
    name: "ci",
    hash: "pk_token",
    scopes: access === null ? ["agents:read"] : [],
    agentIds: access === null ? null : [],
    agentId: of.agentId,
    access,
    expiresAt: null,
  });
  return createAuth(
    { issuers: ["http://kc/realms/platform"], jwksUrl: "http://kc/jwks" },
    {
      verifyApiKey: createApiKeyValidator({
        hashToken: (token) => token,
        findByHash: async () => row,
        touchLastUsed: async () => {},
        createdBy: async (id) => (id === of.agentId ? of.created : []),
      }),
      verifyOwnerActive: async () => "active",
    },
  ).verify("pk_token");
}

describe("the caller a key with entries becomes", () => {
  // TEST_SCENARIO: the login of a key that reads every agent and operates one. The caller holds the entries, and its binding is the agents every entry reaches, so a part of the API that asks for no area and action gives it the narrowest of them.
  it("holds the entries, bound to what every entry reaches", async () => {
    const { user } = await login(READS_ALL_OPERATES_BOT);
    expect(user).toEqual({
      sub: OWNER,
      preferredUsername: OWNER,
      scopes: [],
      agentIds: ["bot"],
      access: READS_ALL_OPERATES_BOT,
      keyId: "key-1",
    });
  });

  // TEST_SCENARIO: the agents a key reaches whatever it does. Entries for the same action add up, an action that reaches every agent leaves the others to decide, reading comes with operating, and of the actions the narrowest decides; a principal with no entry reaches no agent.
  it("is bound to the agents every action reaches", () => {
    const entry = (
      action: AccessEntry["action"],
      reach: AccessEntry["reach"],
    ): AccessEntry => ({ area: "agents", action, reach });
    expect(narrowestReach([entry("read", "all")])).toBe("*");
    expect(
      narrowestReach([entry("read", ["self"]), entry("read", ["sub-agent"])]),
    ).toEqual(["self", "sub-agent"]);
    expect(
      narrowestReach([entry("read", "all"), entry("operate", ["bot"])]),
    ).toEqual(["bot"]);
    expect(
      narrowestReach([entry("read", ["a"]), entry("operate", ["b"])]),
    ).toEqual(["b"]);
    expect(
      narrowestReach([entry("operate", ["a"]), entry("manage", "all")]),
    ).toEqual(["a"]);
    expect(narrowestReach([])).toEqual([]);
  });

  // TEST_SCENARIO: an Agent's key, as the platform issues it, logs in after its Agent created two sub-agents. The caller reads the Agent, and operates and manages both sub-agents, by the ids the reaches name now. Outside a named need it is bound to the sub-agents, the reach every action shares. The relays to an Agent let it into a sub-agent, and into neither itself nor any other Agent.
  it("names the agent and the sub-agents it created", async () => {
    const { user } = await login(agentKeyAccess(), {
      agentId: "bot",
      created: ["sub-agent-1", "sub-agent-2"],
    });
    const created = ["sub-agent-1", "sub-agent-2"];
    expect(user.access).toEqual([
      { area: "agents", action: "read", reach: ["bot"] },
      { area: "agents", action: "operate", reach: created },
      { area: "agents", action: "manage", reach: created },
    ]);
    expect(user.agentIds).toEqual(created);
    expect(user.actingAgent).toBe("bot");
    expect(operatesAgent(user, "sub-agent-1")).toBe(true);
    expect(operatesAgent(user, "bot")).toBe(false);
    expect(operatesAgent(user, "other")).toBe(false);
  });

  // TEST_SCENARIO: the same key before its Agent created anything. It reads its Agent, is bound to no Agent elsewhere, and still holds the manage entry its first create needs.
  it("reaches only its agent before it created any", async () => {
    const { user } = await login(agentKeyAccess(), {
      agentId: "bot",
      created: [],
    });
    expect(user.agentIds).toEqual([]);
    expect(user.access).toEqual([
      { area: "agents", action: "read", reach: ["bot"] },
      { area: "agents", action: "operate", reach: [] },
      { area: "agents", action: "manage", reach: [] },
    ]);
    expect(operatesAgents(user)).toBe(true);
    expect(operatesAgent(user, "bot")).toBe(false);
  });

  // TEST_SCENARIO: a key made of scopes logs in as before: no entries on the caller, and the binding the key was given.
  it("stays as it was for a key made of scopes", async () => {
    const { user } = await login(null);
    expect(user).not.toHaveProperty("access");
    expect(user.agentIds).toBe("*");
  });
});

function calling(access: AccessEntry[]) {
  const seen: Record<string, UserIdentity["agentIds"]> = {};
  const contextOf = (user: UserIdentity): ApiContext => {
    const ctx = callerContext({
      user,
      withReach: (agentIds: UserIdentity["agentIds"]) =>
        contextOf({ ...user, agentIds }),
      budgets: {
        reserved: async () => {
          seen.reserved = user.agentIds;
          return { agents: [] };
        },
      },
      approvals: {
        listForInstance: async () => {
          seen.approvals = user.agentIds;
          return [];
        },
      },
    } as unknown as Partial<ApiContext>);
    markTermsProven(ctx);
    return ctx;
  };
  const caller = appRouter.createCaller(
    contextOf({
      sub: OWNER,
      preferredUsername: OWNER,
      scopes: [],
      agentIds: narrowestReach(access),
      access,
      keyId: "key-1",
    }),
  );
  return { caller, seen };
}

describe("a procedure called with a key that states entries", () => {
  // TEST_SCENARIO: the key reads every agent and operates only "bot". A read across the owner's agents answers it with every agent in reach. Listing the approvals of "bot", which operates it, runs bound to "bot" alone; the same call for another agent is refused.
  it("runs in the reach of the action it needs", async () => {
    const { caller, seen } = calling(READS_ALL_OPERATES_BOT);
    await caller.budgets.reserved();
    expect(seen.reserved).toBe("*");
    await caller.approvals.listForInstance({ agentId: "bot" });
    expect(seen.approvals).toEqual(["bot"]);
    await expect(
      caller.approvals.listForInstance({ agentId: "other" }),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "API key is not bound to agent other",
    });
  });

  // TEST_SCENARIO: the reverse key operates every agent and reads only "bot" by its read entry. Operating gives reading, so it reads every agent too; it manages none, and a procedure that manages agents refuses it.
  it("reads what it operates, and manages nothing", async () => {
    const { caller, seen } = calling([
      { area: "agents", action: "read", reach: ["bot"] },
      { area: "agents", action: "operate", reach: "all" },
    ]);
    await caller.budgets.reserved();
    expect(seen.reserved).toBe("*");
    await expect(caller.agents.delete({ id: "bot" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  // TEST_SCENARIO: a key that reads only "bot" asks for a read across the owner's agents. The read is refused, as for a key bound to "bot".
  it("is refused what spans more than its reach", async () => {
    const { caller, seen } = calling([
      { area: "agents", action: "read", reach: ["bot"] },
    ]);
    await expect(caller.budgets.reserved()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(seen.reserved).toBeUndefined();
  });
});
