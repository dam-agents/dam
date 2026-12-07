// TEST_OVERVIEW: An API key is an owner key or an Agent key. A call made with an Agent key is that Agent's call: the login makes a caller that holds the key's two lists on its one Agent, and the security log names the Agent. An owner key is its owner's call, holding its scopes on all of the owner's Agents. The platform issues every Agent's own key, an Agent key that reads its Agent and manages its schedules.
import { describe, expect, it, vi } from "vitest";

vi.mock("jose", () => ({
  createRemoteJWKSet: () => Object.assign(() => ({}), { reload: vi.fn() }),
  jwtVerify: vi.fn(),
}));

import type { Scope } from "api-server-api";
import {
  createAuth,
  logWsAttach,
} from "../../apps/api-server/admission/auth.js";
import { createRelayAdmission } from "../../apps/api-server/agent-proxies/upgrade.js";
import { configureLogger } from "../../core/logger.js";
import type { ApiKeyRow } from "../../modules/api-keys/domain/types.js";
import { createAgentKeyIssuer } from "../../modules/api-keys/services/agent-key-issuer.js";
import type { NewApiKey } from "../../modules/api-keys/domain/types.js";
import { createApiKeyValidator } from "../../modules/api-keys/services/api-key-validator.js";

const OWNER = "owner-1";
const AGENT = "agent-a";
const OWN: Scope[] = ["agent:read", "schedules:manage"];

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
  scopes: OWN,
  agentId: AGENT,
  subAgentScopes: [],
  expiresAt: null,
  createdAt: new Date(0),
  lastUsedAt: null,
  revokedAt: null,
  revokedReason: null,
  ...over,
});

describe("a call made with an Agent key", () => {
  // TEST_SCENARIO: the login turns the key into a caller that is the Agent: it keeps the key's id, holds the key's two lists on its one Agent, and reaches that Agent alone until a check narrows it to the Agents an input names.
  it("makes the Agent the caller", async () => {
    const { user } = await login(keyRow()).verify("pk_token");
    expect(user).toEqual({
      sub: OWNER,
      preferredUsername: OWNER,
      holder: {
        kind: "agentKey",
        agentId: AGENT,
        itself: OWN,
        subAgents: [],
      },
      agentIds: [AGENT],
      keyId: "key-1",
    });
  });

  // TEST_SCENARIO: an owner key is its owner's call: it holds its scopes on all of the owner's Agents, and names no Agent.
  it("makes the owner the caller of an owner key", async () => {
    const { user } = await login(
      keyRow({ agentId: null, subAgentScopes: null, scopes: ["agent:read"] }),
    ).verify("pk_token");
    expect(user.holder).toEqual({ kind: "ownerKey", scopes: ["agent:read"] });
    expect(user.agentIds).toBe("*");
  });

  // TEST_SCENARIO: an attach to a live socket is a security record. For the Agent's key it names the Agent as the actor, and for any other caller the person.
  it("names the Agent in the attach record, and the person otherwise", () => {
    const cap = capture();
    const site = { edge: "ws" as const, relay: "trpc" };
    logWsAttach(
      {
        sub: OWNER,
        holder: { kind: "agentKey", agentId: AGENT, itself: [], subAgents: [] },
      },
      site,
    );
    logWsAttach({ sub: OWNER, holder: { kind: "person" } }, site);
    const attaches = cap.records().filter((r) => r.msg === "relay.attach");
    expect(attaches.map((r) => [r.actor, r.actorKind])).toEqual([
      [AGENT, "agent"],
      [OWNER, "user"],
    ]);
  });

  // TEST_SCENARIO: the Agent's key tries a live socket of an Agent its owner does not own. The refusal is the Agent's, so the record names the Agent, not the owner.
  it("names the Agent when a relay refuses it", async () => {
    const cap = capture();
    const admission = createRelayAdmission({
      authenticate: async () => ({
        ok: true,
        principal: {
          user: (await login(keyRow()).verify("pk_token")).user,
          azp: "",
          roles: [],
        },
      }),
      standingOf: async () => null,
      editorSockets: { track: () => {}, close: () => {} },
      isTermsAccepted: async () => true,
      surfaceAttribution: { uiClientId: "platform-ui", cliClientId: "cli" },
    });
    const admitted = await admission(
      { headers: {}, socket: {} } as never,
      new URL("http://x/api/agents/other/acp?token=pk_token"),
      "other",
      { kind: "acp", needs: "sessions:manage" },
    );
    expect(admitted).toEqual({ ok: false, kind: "not-owner" });
    const refusal = cap.records().find((r) => r.msg === "ws.owner_mismatch");
    expect(refusal).toMatchObject({ actor: AGENT, actorKind: "agent" });
  });
});

describe("issuing an Agent's own key", () => {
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
      mintToken: () => ({ token: "pk_agent_token", hash: "hash-1" }),
      isAgentOwnedBy: async (agentId, ownerSub) =>
        ownerSub === OWNER && owned.includes(agentId),
    });
    return { issue, rows, revoked };
  }

  // TEST_SCENARIO: the platform issues the key of an Agent. It is an Agent key of that Agent, which reads it and manages its schedules and holds nothing on its sub-agents.
  it("issues an Agent key that reads its Agent and manages its schedules", async () => {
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
      scopes: OWN,
      subAgentScopes: [],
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
});
