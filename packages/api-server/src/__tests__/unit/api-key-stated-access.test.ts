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

import { createAuth } from "../../apps/api-server/admission/auth.js";
import type {
  ApiKeyRow,
  NewApiKey,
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
    subAgentsOf: async (_id: string): Promise<string[]> => [],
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
  // TEST_SCENARIO: an Agent's key reads its Agent, manages its schedules and its sub-agents, reads the sub-agents that belong to it, operates them for their sessions and terminals, and deletes them. Its entries are stored with the reaches `self` and `subAgents`, and the owner sees them in the key list with each reach worked out: the key's Agent, and the sub-agents it has now.
  it("shows its entries in the key list", async () => {
    const access = agentKeyAccess();
    expect(access).toEqual([
      { area: "agents", action: "read", reach: "self" },
      {
        area: "agents",
        action: "manage",
        reach: "self",
        permissions: ["schedules", "subAgents"],
      },
      { area: "agents", action: "read", reach: "subAgents" },
      {
        area: "agents",
        action: "operate",
        reach: "subAgents",
        permissions: ["sessions", "terminal"],
      },
      {
        area: "agents",
        action: "manage",
        reach: "subAgents",
        permissions: ["delete"],
      },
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
      subAgentsOf: async (id) => (id === "bot" ? ["sub-1"] : []),
    });
    expect((await view.list())[0]?.access).toEqual([
      { area: "agents", action: "read", reach: ["bot"] },
      {
        area: "agents",
        action: "manage",
        reach: ["bot"],
        permissions: ["schedules", "subAgents"],
      },
      { area: "agents", action: "read", reach: ["sub-1"] },
      {
        area: "agents",
        action: "operate",
        reach: ["sub-1"],
        permissions: ["sessions", "terminal"],
      },
      {
        area: "agents",
        action: "manage",
        reach: ["sub-1"],
        permissions: ["delete"],
      },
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

function login(access: readonly AccessEntry[] | null) {
  const row: ApiKeyRow = rowOf({
    id: "key-1",
    ownerSub: OWNER,
    name: "ci",
    hash: "pk_token",
    scopes: access === null ? ["agents:read"] : [],
    agentIds: access === null ? null : [],
    agentId: null,
    access,
    expiresAt: null,
  });
  return createAuth(
    { issuers: ["http://kc/realms/platform"], jwksUrl: "http://kc/jwks" },
    {
      verifyApiKey: createApiKeyValidator({
        hashToken: (token) => token,
        subAgentsOf: async () => [],
        findByHash: async () => row,
        touchLastUsed: async () => {},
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

  // TEST_SCENARIO: the agents every entry reaches. Entries that all reach every agent give every agent, named reaches give what they share, and a principal with no entry reaches no agent. An entry that reaches no agent narrows nothing, and entries that all reach none reach no agent, never every agent.
  it("is bound to the agents all its entries share", () => {
    const entry = (reach: AccessEntry["reach"]): AccessEntry => ({
      area: "agents",
      action: "read",
      reach,
    });
    expect(narrowestReach([entry("all"), entry("all")])).toBe("*");
    expect(
      narrowestReach([entry(["a", "b"]), entry("all"), entry(["b", "c"])]),
    ).toEqual(["b"]);
    expect(narrowestReach([entry(["a"]), entry(["b"])])).toEqual([]);
    expect(narrowestReach([])).toEqual([]);
    expect(narrowestReach([entry(["a"]), entry([])])).toEqual(["a"]);
    expect(narrowestReach([entry("all"), entry([])])).toBe("*");
    expect(narrowestReach([entry([]), entry([])])).toEqual([]);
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
