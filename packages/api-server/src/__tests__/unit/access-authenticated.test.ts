// TEST_OVERVIEW: authentication's one answer, the caller: a sign-in proves a user with a verified email only; a stored key that names an Agent proves that Agent with the key's two lists, and any other key its person with the key's one list. A stored name that is not a permission of the table allows nothing, and a stored permission outside what the key's principal may ever be given is still denied by `authorize`.
import {
  authorize,
  accountOfUser,
  keySwitchPermissions,
  platformKeyScopes,
  type AccountResource,
  type AgentResource,
  type Authenticated,
} from "api-server-api";
import { describe, expect, it } from "vitest";

import {
  callerOfKey,
  callerOfSignIn,
} from "../../apps/api-server/access/authenticated.js";
import type { ApiKeyRow } from "../../modules/api-keys/domain/types.js";
import { createApiKeyValidator } from "../../modules/api-keys/services/api-key-validator.js";

const row = (over: Partial<ApiKeyRow> = {}): ApiKeyRow => ({
  id: "k1",
  ownerSub: "ada",
  name: "key",
  hash: "pk_token",
  scopes: ["agents:read"],
  agentId: null,
  subAgentScopes: null,
  expiresAt: null,
  createdAt: new Date(0),
  lastUsedAt: null,
  revokedAt: null,
  revokedReason: null,
  holdsRoles: false,
  ...over,
});

async function callerOfStored(stored: ApiKeyRow): Promise<Authenticated> {
  const validate = createApiKeyValidator({
    hashToken: (token) => token,
    findByHash: async () => stored,
    touchLastUsed: async () => {},
  });
  const key = await validate("pk_token");
  if (!key.ok) throw new Error(`the key is refused: ${key.error}`);
  return callerOfKey(key.value);
}

const ACCOUNT: AccountResource = {
  kind: "account",
  id: accountOfUser("ada"),
  owner: "ada",
};

const agent = (id: string): AgentResource => ({
  kind: "agent",
  id,
  account: ACCOUNT,
  parent: null,
  editors: [],
  actsAsOwner: false,
  restricted: false,
});

describe("the caller a sign-in proves", () => {
  // TEST_SCENARIO: a verified email is kept, trimmed and in lower case; an unverified one, or none, leaves the user without an email, so they match no Editor List.
  it("keeps a verified email only", () => {
    expect(
      callerOfSignIn({
        sub: "ben",
        email: " Ben@Example.TEST ",
        emailVerified: true,
        operator: false,
      }).principal,
    ).toMatchObject({
      kind: "user",
      id: "ben",
      verifiedEmail: "ben@example.test",
    });
    for (const emailVerified of [false, undefined, "true"])
      expect(
        callerOfSignIn({
          sub: "ben",
          email: "ben@example.test",
          emailVerified,
          operator: false,
        }).principal,
      ).toMatchObject({ verifiedEmail: null });
  });
});

describe("the caller a stored key proves", () => {
  // TEST_SCENARIO: a key that names an Agent proves that Agent, in its owner's account, with the list stored on itself and the list stored on its sub-agents.
  it("proves the Agent a key names, with its two lists", async () => {
    expect(
      await callerOfStored(
        row({
          agentId: "triage",
          scopes: ["agents:read", "sessions:read"],
          subAgentScopes: ["agents:read"],
        }),
      ),
    ).toEqual({
      principal: {
        kind: "agent",
        id: "triage",
        account: { kind: "account", id: "ada", owner: "ada" },
      },
      credential: {
        kind: "agentKey",
        id: "k1",
        scopes: {
          itself: ["agents:read", "sessions:read"],
          subAgents: ["agents:read"],
        },
      },
    });
  });

  // TEST_SCENARIO: the key the platform issues to an Agent is marked as the platform's and stores the permissions of the switches its grant gives: it is read as those, with every read of its roles.
  it("reads the platform-issued key as its switches and its roles' reads", async () => {
    const stored = keySwitchPermissions(["schedules", "sub-agent-files"]);
    const caller = await callerOfStored(
      row({
        agentId: "triage",
        scopes: stored.itself,
        subAgentScopes: stored.subAgents,
        holdsRoles: true,
      }),
    );
    expect(caller.credential).toEqual({
      kind: "agentKey",
      id: "k1",
      scopes: platformKeyScopes(stored),
    });
  });

  // TEST_SCENARIO: the mark counts only on a key that names an Agent. A user's key that somehow carries it holds only the list it stores, so a stray mark widens nothing.
  it("ignores the mark on a user's key", async () => {
    const caller = await callerOfStored(
      row({ scopes: ["agents:read"], holdsRoles: true }),
    );
    expect(caller.credential).toEqual({
      kind: "userKey",
      id: "k1",
      scopes: ["agents:read"],
    });
  });

  // TEST_SCENARIO: any other key proves its person with no email, so it is never an editor, and never as a platform operator, with the list stored on it.
  it("proves the person who made any other key", async () => {
    expect(await callerOfStored(row({ scopes: ["credentials:read"] }))).toEqual(
      {
        principal: {
          kind: "user",
          id: "ada",
          verifiedEmail: null,
          operator: false,
        },
        credential: { kind: "userKey", id: "k1", scopes: ["credentials:read"] },
      },
    );
  });

  // TEST_SCENARIO: a stored name that is not a permission of the table, such as a scope of the earlier model, is dropped, and an Agent's key with no stored list on sub-agents holds none there.
  it("drops a stored name that is not a permission", async () => {
    const user = await callerOfStored(
      row({ scopes: ["agents:operate", "satellites:serve", "agents:read"] }),
    );
    expect(user.credential).toMatchObject({ scopes: ["agents:read"] });
    const own = await callerOfStored(
      row({
        agentId: "triage",
        scopes: ["agents:manage:all"],
        subAgentScopes: null,
      }),
    );
    expect(own.credential).toMatchObject({
      scopes: { itself: [], subAgents: [] },
    });
  });
});

describe("a stored key that names more than it may be given", () => {
  // TEST_SCENARIO: a key cannot be made with a permission only a person signed in uses, but if one were stored anyway, `authorize` still refuses it, because the credential is not a sign-in.
  it("is refused a person-only permission by authorize", async () => {
    const user = await callerOfStored(row({ scopes: ["apiKeys:manage"] }));
    expect(authorize(user, "apiKeys:manage", ACCOUNT)).toMatchObject({
      allowed: false,
      denial: { reason: "signedInOnly" },
    });
  });

  // TEST_SCENARIO: an Agent's key stored with a permission no Agent role includes is still refused it on its own Agent, and gets nothing on a sub-agent its list there does not name.
  it("holds an Agent's key within the Agent's roles", async () => {
    const own = await callerOfStored(
      row({
        agentId: "triage",
        scopes: ["connections:manage", "agents:read"],
        subAgentScopes: [],
      }),
    );
    expect(authorize(own, "connections:manage", agent("triage"))).toMatchObject(
      {
        allowed: false,
        denial: { reason: "roleLacks" },
      },
    );
    expect(authorize(own, "agents:read", agent("triage"))).toMatchObject({
      allowed: true,
      role: "agent",
    });
    expect(
      authorize(own, "agents:read", { ...agent("helper"), parent: "triage" }),
    ).toMatchObject({ allowed: false, denial: { reason: "scopeLacks" } });
  });
});
