// TEST_OVERVIEW: Making an API key stores only what the key can ever use. A person's key names no permission only a person signed in may use. A key made for an Agent names one Agent the person owns, holds on it only what the `agent` role includes, and on its sub-agents only what the `parentAgent` role includes. Every refusal names the permission and writes nothing. The list shows the keys the platform revoked with a reason, and revoking one again takes it off the list.
import { TRPCError } from "@trpc/server";
import {
  KEY_PERMISSIONS,
  PERMISSIONS,
  ROLES,
  apiKeyCreateInputSchema,
  grants,
  type ApiKeyCreateInput,
  type Permission,
} from "api-server-api";
import { describe, expect, it } from "vitest";

import type {
  ApiKeyRow,
  NewApiKey,
} from "../../modules/api-keys/domain/types.js";
import { createApiKeysService } from "../../modules/api-keys/services/api-keys-service.js";

const OWNER = "ada";

function world(owned: readonly string[] = ["triage"]) {
  const rows: ApiKeyRow[] = [];
  const service = createApiKeysService({
    ownerSub: OWNER,
    surface: "ui",
    list: async (ownerSub) =>
      rows.filter(
        (r) =>
          r.ownerSub === ownerSub &&
          (r.revokedAt === null || r.revokedReason !== null),
      ),
    insert: async (row: NewApiKey) => {
      const stored: ApiKeyRow = {
        ...row,
        createdAt: new Date(0),
        lastUsedAt: null,
        revokedAt: null,
        revokedReason: null,
      };
      rows.push(stored);
      return stored;
    },
    revoke: async (id, ownerSub) => {
      const row = rows.find(
        (r) =>
          r.id === id &&
          r.ownerSub === ownerSub &&
          (r.revokedAt === null || r.revokedReason !== null),
      );
      if (!row) return false;
      row.revokedAt ??= new Date(1);
      row.revokedReason = null;
      return true;
    },
    mintToken: () => ({ token: "pk_new", hash: "hash" }),
    isAgentOwnedBy: async (agentId, ownerSub) =>
      ownerSub === OWNER && owned.includes(agentId),
  });
  const create = (input: ApiKeyCreateInput) =>
    service.create(apiKeyCreateInputSchema.parse(input));
  return { service, create, rows };
}

async function refusal(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(error instanceof TRPCError)) throw new Error("expected a refusal");
  expect(error.code).toBe("BAD_REQUEST");
  return error.message;
}

const SIGNED_IN_ONLY = (Object.keys(PERMISSIONS) as Permission[]).filter(
  (p) => PERMISSIONS[p].signedInOnly === true,
);
const NOT_AN_AGENT_PERMISSION = KEY_PERMISSIONS.filter(
  (p) => !grants(ROLES.agent, p),
);
const NOT_A_PARENT_PERMISSION = KEY_PERMISSIONS.filter(
  (p) => !grants(ROLES.parentAgent, p),
);

describe("making a person's key", () => {
  // TEST_SCENARIO: a key made with permissions a key may hold stores them, sorted and each once, and names no Agent and no list on sub-agents.
  it("stores the permissions it was made with", async () => {
    const w = world();
    const made = await w.create({
      name: "ci",
      scopes: ["sessions:read", "agents:read", "agents:read"],
    });
    expect(made.key).toMatchObject({
      name: "ci",
      scopes: ["agents:read", "sessions:read"],
    });
    expect(made.key).not.toHaveProperty("agentId");
    expect(w.rows[0]).toMatchObject({ agentId: null, subAgentScopes: null });
  });

  // TEST_SCENARIO: each permission only a person signed in may use is refused by name, and nothing is stored.
  it.each(SIGNED_IN_ONLY)("refuses %s", async (permission) => {
    const w = world();
    expect(
      await refusal(
        w.create({ name: "x", scopes: ["agents:read", permission] }),
      ),
    ).toContain(permission);
    expect(w.rows).toEqual([]);
  });

  // TEST_SCENARIO: a person's key holds no list on sub-agents, since only an Agent has sub-agents.
  it("refuses a list on sub-agents", async () => {
    const w = world();
    await refusal(
      w.create({
        name: "x",
        scopes: ["agents:read"],
        subAgentScopes: ["agents:read"],
      }),
    );
    expect(w.rows).toEqual([]);
  });

  // TEST_SCENARIO: a name that is not a permission of the table, such as a scope of the earlier model, and a key with no permission at all, are refused before the service runs.
  it("refuses a name that is not a permission, and an empty list", () => {
    for (const scopes of [["agents:operate"], ["satellites:serve"], []])
      expect(
        apiKeyCreateInputSchema.safeParse({ name: "x", scopes }).success,
      ).toBe(false);
  });
});

describe("making a key for an Agent", () => {
  // TEST_SCENARIO: a key for an Agent the person owns stores the Agent and both lists.
  it("stores the Agent and its two lists", async () => {
    const w = world();
    const made = await w.create({
      name: "triage",
      agentId: "triage",
      scopes: [...ROLES.agent],
      subAgentScopes: ["agents:read"],
    });
    expect(made.key).toMatchObject({
      agentId: "triage",
      scopes: [...ROLES.agent].sort(),
      subAgentScopes: ["agents:read"],
    });
  });

  // TEST_SCENARIO: only the platform marks a key as holding its roles. A person who asks for the mark, on a key for an Agent or on their own, gets a key that stores its list and carries no mark: the input has no such field.
  it("never marks a key a person makes as holding its roles", async () => {
    const w = world();
    const asked = { holdsRoles: true } as unknown as Partial<ApiKeyCreateInput>;
    const forAgent = await w.create({
      name: "triage",
      agentId: "triage",
      scopes: ["agents:read"],
      ...asked,
    });
    const own = await w.create({
      name: "mine",
      scopes: ["agents:read"],
      ...asked,
    });
    expect(w.rows.map((r) => r.holdsRoles)).toEqual([false, false]);
    expect(forAgent.key.holdsRoles).toBeUndefined();
    expect(own.key.holdsRoles).toBeUndefined();
    expect(forAgent.key.scopes).toEqual(["agents:read"]);
  });

  // TEST_SCENARIO: an Agent the person does not own, or one that does not exist, gets no key.
  it("refuses an Agent the person does not own", async () => {
    const w = world([]);
    expect(
      await refusal(
        w.create({ name: "x", agentId: "triage", scopes: ["agents:read"] }),
      ),
    ).toContain("triage");
    expect(w.rows).toEqual([]);
  });

  // TEST_SCENARIO: every key permission that the `agent` role does not include is refused on the Agent itself, by name: an Agent's key can never hold more than an Agent may.
  it.each(NOT_AN_AGENT_PERMISSION)(
    "refuses %s on the Agent itself",
    async (permission) => {
      const w = world();
      expect(
        await refusal(
          w.create({ name: "x", agentId: "triage", scopes: [permission] }),
        ),
      ).toContain(permission);
      expect(w.rows).toEqual([]);
    },
  );

  // TEST_SCENARIO: every key permission that the `parentAgent` role does not include is refused on sub-agents, by name: a key can never give a sub-agent's parent more than a parent may.
  it.each(NOT_A_PARENT_PERMISSION)(
    "refuses %s on sub-agents",
    async (permission) => {
      const w = world();
      expect(
        await refusal(
          w.create({
            name: "x",
            agentId: "triage",
            scopes: ["agents:read"],
            subAgentScopes: [permission],
          }),
        ),
      ).toContain(permission);
      expect(w.rows).toEqual([]);
    },
  );

  // TEST_SCENARIO: a permission only a person signed in may use is refused on either list.
  it("refuses a person-only permission on either list", async () => {
    const w = world();
    await refusal(
      w.create({ name: "x", agentId: "triage", scopes: ["apiKeys:manage"] }),
    );
    await refusal(
      w.create({
        name: "x",
        agentId: "triage",
        scopes: ["agents:read"],
        subAgentScopes: ["apiKeys:manage"],
      }),
    );
    expect(w.rows).toEqual([]);
  });
});

describe("the keys the platform revoked with a reason", () => {
  // TEST_SCENARIO: a key revoked with a reason is listed with it and does not count toward the limit of live keys; revoking it again takes it off the list.
  it("lists the reason until the owner dismisses it", async () => {
    const w = world();
    const made = await w.create({ name: "old", scopes: ["agents:read"] });
    const row = w.rows[0]!;
    row.revokedAt = new Date(1);
    row.revokedReason = "boundToSeveralAgents";
    expect(await w.service.list()).toEqual([
      expect.objectContaining({
        id: made.key.id,
        revokedReason: "boundToSeveralAgents",
      }),
    ]);
    for (let i = 0; i < 50; i += 1)
      await w.create({ name: `k${i}`, scopes: ["agents:read"] });
    await w.service.revoke(made.key.id);
    expect(row.revokedReason).toBeNull();
    expect(row.revokedAt).not.toBeNull();
    expect((await w.service.list()).map((k) => k.id)).not.toContain(
      made.key.id,
    );
  });
});
