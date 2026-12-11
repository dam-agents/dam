// TEST_OVERVIEW: An API key can belong to an Agent. A call made with such a key is that Agent's call: the login names the Agent as the caller, and the security log names it. Every key of an Agent ends when the Agent is deleted. A key that belongs to nobody is its owner's. The key the platform issues to an Agent holds the platform's fixed lists.
import { describe, expect, it, vi } from "vitest";

vi.mock("jose", () => ({
  createRemoteJWKSet: () => Object.assign(() => ({}), { reload: vi.fn() }),
  jwtVerify: vi.fn(),
}));

import {
  ALL_KEY_SWITCH_IDS,
  ALL_PERMISSIONS,
  grants,
  PLATFORM_AGENT_KEY_SCOPES,
  type Permission,
} from "api-server-api";
import {
  createAuth,
  logWsAttach,
} from "../../apps/api-server/admission/auth.js";
import { createRelayAdmission } from "../../apps/api-server/agent-proxies/upgrade.js";
import { configureLogger } from "../../core/logger.js";
import type { ApiKeyRow } from "../../modules/api-keys/domain/types.js";
import { createAgentKeysCleanup } from "../../modules/api-keys/services/agent-keys-cleanup.js";
import { createAgentKeyIssuer } from "../../modules/api-keys/services/agent-key-issuer.js";
import type { NewApiKey } from "../../modules/api-keys/domain/types.js";
import {
  agentKeyScopesOf,
  createApiKeyValidator,
} from "../../modules/api-keys/services/api-key-validator.js";
import {
  signedIn,
  verified,
  noAccessChanges,
  worldEnforcement,
} from "../helpers/caller-context.js";

const OWNER = "owner-1";
const AGENT = "agent-a";
const READ: Permission[] = ["agents:read"];

function capture() {
  const lines: string[] = [];
  configureLogger({ level: "info", write: (l) => lines.push(l) });
  return { records: () => lines.map((l) => JSON.parse(l)) };
}

function login(row: ApiKeyRow) {
  return createAuth(
    { issuers: ["http://kc/realms/platform"], jwksUrl: "http://kc/jwks" },
    {
      verifyApiKey: createApiKeyValidator({
        hashToken: (token) => token,
        findByHash: async () => row,
        touchLastUsed: async () => {},
      }),
      verifyOwnerActive: async () => "active",
    },
  );
}

const keyRow = (over: Partial<ApiKeyRow> = {}): ApiKeyRow => ({
  id: "key-1",
  ownerSub: OWNER,
  name: "helper",
  hash: "pk_token",
  scopes: READ,
  agentId: AGENT,
  subAgentScopes: [],
  expiresAt: null,
  createdAt: new Date(0),
  lastUsedAt: null,
  revokedAt: null,
  revokedReason: null,
  holdsRoles: false,
  ...over,
});

describe("a call made with a key that belongs to an Agent", () => {
  // TEST_SCENARIO: the login turns the key into a caller that is the Agent, in its owner's account, proved by the Agent's key with the key's id, so everything that limits an Agent's key still applies.
  it("makes the Agent the caller", async () => {
    const { caller } = await login(keyRow()).verify("pk_token");
    expect(caller).toMatchObject({
      principal: { kind: "agent", id: AGENT, account: { owner: OWNER } },
      credential: { kind: "agentKey", id: "key-1" },
    });
  });

  // TEST_SCENARIO: a key that names no Agent is its owner's call: the caller is the person, through their key.
  it("leaves the caller of any other key as the owner", async () => {
    const { caller } = await login(
      keyRow({ agentId: null, subAgentScopes: null }),
    ).verify("pk_token");
    expect(caller).toMatchObject({
      principal: { kind: "user", id: OWNER },
      credential: { kind: "userKey", id: "key-1" },
    });
  });

  // TEST_SCENARIO: an attach to a live socket is a security record. For the Agent's key it names the Agent as the actor, and for any other caller the person.
  it("names the Agent in the attach record, and the person otherwise", async () => {
    const cap = capture();
    const site = { edge: "ws" as const, relay: "trpc" };
    logWsAttach((await login(keyRow()).verify("pk_token")).caller, site);
    logWsAttach(signedIn(OWNER), site);
    const attaches = cap.records().filter((r) => r.msg === "relay.attach");
    expect(attaches.map((r) => [r.actor, r.actorKind])).toEqual([
      [AGENT, "agent"],
      [OWNER, "user"],
    ]);
  });

  // TEST_SCENARIO: the Agent's key tries a live socket of another Agent of the same owner, on which it holds no role. The refusal is the Agent's, so the record names the Agent, not the owner.
  it("names the Agent when a relay refuses it", async () => {
    const cap = capture();
    const admission = createRelayAdmission({
      authenticate: async () => ({
        ok: true,
        principal: verified(
          (await login(keyRow()).verify("pk_token")).caller,
          "",
        ),
      }),
      ...worldEnforcement(OWNER),
      accessChanges: noAccessChanges,
      isTermsAccepted: async () => true,
      surfaceAttribution: { uiClientId: "platform-ui", cliClientId: "cli" },
    });
    const admitted = await admission(
      { headers: {}, socket: {} } as never,
      new URL("http://x/api/agents/other/acp?token=pk_token"),
      "other",
      { kind: "acp", permission: "sessions:manage" },
    );
    expect(admitted).toEqual({ ok: false, kind: "not-owner" });
    const refusal = cap.records().find((r) => r.msg === "access.deny");
    expect(refusal).toMatchObject({ actor: AGENT, actorKind: "agent" });
  });
});

describe("the keys of a deleted Agent", () => {
  // TEST_SCENARIO: an Agent is deleted while it has a key of its own, another Agent has one, and its owner has one. Only the deleted Agent's key is revoked, because it names an Agent that is gone.
  it("revokes the Agent's keys and no other", async () => {
    const own = keyRow({ id: "key-own" });
    const other = keyRow({ id: "key-other", agentId: "agent-b" });
    const owners = keyRow({ id: "key-owner", agentId: null });
    const rows = [own, other, owners];
    const cleanup = createAgentKeysCleanup({
      revokeOwn: async (agentId) => {
        for (const row of rows)
          if (row.agentId === agentId) row.revokedAt = new Date(1);
      },
    });
    await cleanup(AGENT);
    expect(own.revokedAt).not.toBeNull();
    expect(other.revokedAt).toBeNull();
    expect(owners.revokedAt).toBeNull();
  });
});

describe("issuing a key that belongs to an Agent", () => {
  function issuer(owned: readonly string[] = [AGENT]) {
    const rows: ApiKeyRow[] = [];
    const revoked: string[] = [];
    const issue = createAgentKeyIssuer({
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
      revoke: async (id) => {
        const row = rows.find((r) => r.id === id && r.revokedAt === null);
        if (!row) return false;
        row.revokedAt = new Date(1);
        revoked.push(id);
        return true;
      },
      setSwitches: async (id, ownerSub, switched) => {
        const row = rows.find(
          (r) =>
            r.id === id &&
            r.ownerSub === ownerSub &&
            r.holdsRoles &&
            r.revokedAt === null,
        );
        if (!row) return false;
        row.scopes = switched.itself;
        row.subAgentScopes = switched.subAgents;
        return true;
      },
      mintToken: () => ({ token: "pk_agent_token", hash: "hash-1" }),
      isAgentOwnedBy: async (agentId, ownerSub) =>
        ownerSub === OWNER && owned.includes(agentId),
    });
    return { issue, rows, revoked };
  }

  // TEST_SCENARIO: the platform issues the key of an opted-in Agent. The key belongs to that Agent, is marked as the platform's, and is issued with no switch: its grant gives it its switches before anything names it.
  it("issues a key of the Agent marked as the platform's, with no switch yet", async () => {
    const { issue, rows } = issuer();
    const issued = await issue.issue({
      ownerSub: OWNER,
      agentId: AGENT,
      name: "helper's key",
    });
    expect(issued).toEqual({
      ok: true,
      value: { id: rows[0]!.id, plaintext: "pk_agent_token" },
    });
    expect(rows[0]).toMatchObject({
      ownerSub: OWNER,
      agentId: AGENT,
      scopes: [],
      subAgentScopes: [],
      holdsRoles: true,
      expiresAt: null,
    });
  });

  // TEST_SCENARIO: a key is an Agent's identity only for that Agent's owner. An Agent of someone else, or one that is gone, gets no key and nothing is written.
  it("refuses an Agent its caller does not own", async () => {
    const { issue, rows } = issuer([]);
    expect(
      await issue.issue({ ownerSub: OWNER, agentId: AGENT, name: "x" }),
    ).toEqual({ ok: false, error: "not-owned" });
    expect(rows).toEqual([]);
  });

  // TEST_SCENARIO: revoking is done once and a second revoke of the same key is a no-op, so a retried opt-out or delete does not fail.
  it("revokes a key once, and a second revoke does nothing", async () => {
    const { issue, revoked } = issuer();
    const issued = await issue.issue({
      ownerSub: OWNER,
      agentId: AGENT,
      name: "x",
    });
    if (!issued.ok) throw new Error("not issued");
    await issue.revoke({ ownerSub: OWNER, id: issued.value.id });
    await issue.revoke({ ownerSub: OWNER, id: issued.value.id });
    expect(revoked).toEqual([issued.value.id]);
  });

  // TEST_SCENARIO: the platform grants the key the switches its grant lists: the same key, with its id and token, stores those switches' permissions and holds them with every read. Every switch granted, it holds everything its roles give. A key the owner does not have gets nothing.
  it("gives its key the granted switches in place", async () => {
    const { issue, rows } = issuer();
    const issued = await issue.issue({
      ownerSub: OWNER,
      agentId: AGENT,
      name: "x",
    });
    if (!issued.ok) throw new Error("not issued");
    expect(agentKeyScopesOf(rows[0]!).itself).not.toContain("schedules:manage");
    expect(
      await issue.grantSwitches({
        ownerSub: OWNER,
        id: issued.value.id,
        switches: ["schedules", "sub-agent-sessions"],
      }),
    ).toBe(true);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: issued.value.id,
      hash: "hash-1",
      holdsRoles: true,
      scopes: ["schedules:manage"],
      subAgentScopes: [
        "sessions:manage",
        "sessionMessages:manage",
        "ownerRequests:manage",
      ],
    });
    expect(agentKeyScopesOf(rows[0]!).itself).not.toContain("skills:manage");
    expect(agentKeyScopesOf(rows[0]!).itself).toContain("skills:read");
    await issue.grantSwitches({
      ownerSub: OWNER,
      id: issued.value.id,
      switches: ALL_KEY_SWITCH_IDS,
    });
    const held = agentKeyScopesOf(rows[0]!);
    for (const p of ALL_PERMISSIONS) {
      expect(grants(held.itself, p)).toBe(
        grants(PLATFORM_AGENT_KEY_SCOPES.itself, p),
      );
      expect(grants(held.subAgents, p)).toBe(
        grants(PLATFORM_AGENT_KEY_SCOPES.subAgents, p),
      );
    }
    expect(
      await issue.grantSwitches({
        ownerSub: "kim",
        id: issued.value.id,
        switches: [],
      }),
    ).toBe(false);
  });
});
