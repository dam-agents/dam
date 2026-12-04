import { describe, it, expect, vi, beforeEach } from "vitest";

const { reloadMock } = vi.hoisted(() => ({ reloadMock: vi.fn() }));

vi.mock("jose", () => ({
  createRemoteJWKSet: () => Object.assign(() => ({}), { reload: reloadMock }),
  jwtVerify: vi.fn(),
}));

import { jwtVerify } from "jose";
import {
  JOSEError,
  JWKSInvalid,
  JWKSNoMatchingKey,
  JWKSTimeout,
  JWTExpired,
} from "jose/errors";
import {
  AGENT_KEY_REFUSAL,
  authenticatePrincipal,
  createAuth,
} from "../../apps/api-server/admission/auth.js";
import { createAuthMiddleware } from "../../apps/api-server/admission/auth-middleware.js";
import { configureLogger } from "../../core/logger.js";

const verifyMock = jwtVerify as unknown as ReturnType<typeof vi.fn>;

function capture() {
  const lines: string[] = [];
  configureLogger({ level: "info", write: (l) => lines.push(l) });
  return { records: () => lines.map((l) => JSON.parse(l)) };
}

function fakeCtx(headers: Record<string, string>, path = "/api/trpc/x") {
  const responses: { body: unknown; status: number }[] = [];
  const c = {
    req: { path, header: (n: string) => headers[n.toLowerCase()] },
    set: () => {},
    json: (body: unknown, status: number) => {
      responses.push({ body, status });
      return { body, status };
    },
  };
  return { c, responses };
}

const auth = createAuth({
  issuers: ["http://kc/realms/platform"],
  jwksUrl: "http://kc/jwks",
  audience: "platform-api",
  requiredRole: "platform-access",
});
const middleware = createAuthMiddleware(
  (token, site) => authenticatePrincipal(auth.verify, token, site),
  { uiClientId: "platform-ui", cliClientId: "platform-cli" },
);

const next = async () => "NEXT" as never;

function keyMiddleware(belongsTo: { agentId?: string }) {
  const keyAuth = createAuth(
    { issuers: ["http://kc/realms/platform"], jwksUrl: "http://kc/jwks" },
    {
      verifyApiKey: async () => ({
        ok: true,
        value: {
          id: "key-1",
          ownerSub: "owner-1",
          scopes: ["agent:read"],
          ...belongsTo,
        },
      }),
    },
  );
  return createAuthMiddleware(
    (token, site) => authenticatePrincipal(keyAuth.verify, token, site),
    { uiClientId: "platform-ui", cliClientId: "platform-cli" },
  );
}

beforeEach(() => verifyMock.mockReset());

describe("auth middleware audit", () => {
  it("logs authn.deny with reason=missing-bearer and no token when the header is absent", async () => {
    const cap = capture();
    const { c, responses } = fakeCtx({});
    await middleware(c as any, next as any);
    expect(responses[0]!.status).toBe(401);
    const rec = cap.records().find((r) => r.msg === "authn.deny")!;
    expect(rec.category).toBe("authn");
    expect(rec.reason).toBe("missing-bearer");
    expect(rec.target).toBe("/api/trpc/x");
  });

  it("logs authn.deny with the verify-error class (never the token) on a bad JWT", async () => {
    const cap = capture();
    verifyMock.mockRejectedValueOnce(
      new JWTExpired('"exp" claim timestamp check failed', {}),
    );
    const { c, responses } = fakeCtx({
      authorization: "Bearer SECRET.JWT.VAL",
    });
    await middleware(c as any, next as any);
    expect(responses[0]!.status).toBe(401);
    const rec = cap.records().find((r) => r.msg === "authn.deny")!;
    expect(rec.reason).toBe("JWTExpired");
    expect(JSON.stringify(cap.records())).not.toContain("SECRET.JWT.VAL");
  });

  it("returns 503 and logs authn.unavailable when the JWKS fetch fails", async () => {
    const cap = capture();
    verifyMock.mockRejectedValueOnce(
      new TypeError("fetch failed", {
        cause: Object.assign(new Error("connect ECONNREFUSED"), {
          code: "ECONNREFUSED",
        }),
      }),
    );
    const { c, responses } = fakeCtx({
      authorization: "Bearer SECRET.JWT.VAL",
    });
    await middleware(c as any, next as any);
    expect(responses[0]).toEqual({
      body: { error: "auth unavailable" },
      status: 503,
    });
    const rec = cap.records().find((r) => r.msg === "authn.unavailable")!;
    expect(rec.reason).toBe("jwks-unavailable");
    expect(rec.detail.cause).toBe("TypeError: ECONNREFUSED");
    expect(cap.records().some((r) => r.msg === "authn.deny")).toBe(false);
    expect(JSON.stringify(cap.records())).not.toContain("SECRET.JWT.VAL");
  });

  it("keeps a message-only TypeError (jose-internal, attacker-forgeable) at 401", async () => {
    const cap = capture();
    verifyMock.mockRejectedValueOnce(
      new TypeError("non-ASCII string encountered in encode()"),
    );
    const { c, responses } = fakeCtx({ authorization: "Bearer x" });
    await middleware(c as any, next as any);
    expect(responses[0]!.status).toBe(401);
    const rec = cap.records().find((r) => r.msg === "authn.deny")!;
    expect(rec.reason).toBe("TypeError");
    expect(cap.records().some((r) => r.msg === "authn.unavailable")).toBe(
      false,
    );
  });

  it("returns 503 on a JWKS fetch timeout", async () => {
    const cap = capture();
    verifyMock.mockRejectedValueOnce(new JWKSTimeout());
    const { c, responses } = fakeCtx({ authorization: "Bearer x" });
    await middleware(c as any, next as any);
    expect(responses[0]!.status).toBe(503);
    const rec = cap.records().find((r) => r.msg === "authn.unavailable")!;
    expect(rec.reason).toBe("jwks-unavailable");
  });

  it("returns 503 when the JWKS endpoint answers non-200/non-JSON", async () => {
    const cap = capture();
    verifyMock.mockRejectedValueOnce(
      new JOSEError("Expected 200 OK from the JSON Web Key Set HTTP response"),
    );
    const { c, responses } = fakeCtx({ authorization: "Bearer x" });
    await middleware(c as any, next as any);
    expect(responses[0]!.status).toBe(503);
    expect(cap.records().some((r) => r.msg === "authn.unavailable")).toBe(true);
  });

  it("returns 503 when a fetched JWKS body is malformed (200 non-key-set)", async () => {
    const cap = capture();
    verifyMock.mockRejectedValueOnce(
      new JWKSInvalid("JSON Web Key Set malformed"),
    );
    const { c, responses } = fakeCtx({ authorization: "Bearer x" });
    await middleware(c as any, next as any);
    expect(responses[0]!.status).toBe(503);
    expect(cap.records().some((r) => r.msg === "authn.unavailable")).toBe(true);
  });

  it("keeps a fetched-but-unmatched key (kid probing, rotation) at 401", async () => {
    const cap = capture();
    verifyMock.mockRejectedValueOnce(new JWKSNoMatchingKey());
    const { c, responses } = fakeCtx({ authorization: "Bearer x" });
    await middleware(c as any, next as any);
    expect(responses[0]!.status).toBe(401);
    const rec = cap.records().find((r) => r.msg === "authn.deny")!;
    expect(rec.reason).toBe("JWKSNoMatchingKey");
  });

  it("keeps API-key denials at 401 with their reason", async () => {
    const cap = capture();
    const apiKeyAuth = createAuth(
      {
        issuers: ["http://kc/realms/platform"],
        jwksUrl: "http://kc/jwks",
      },
      { verifyApiKey: async () => ({ ok: false, error: "revoked" }) },
    );
    const apiKeyMiddleware = createAuthMiddleware(
      (token, site) => authenticatePrincipal(apiKeyAuth.verify, token, site),
      { uiClientId: "platform-ui", cliClientId: "platform-cli" },
    );
    const { c, responses } = fakeCtx({ authorization: "Bearer pk_x" });
    await apiKeyMiddleware(c as any, next as any);
    expect(responses[0]!.status).toBe(401);
    const rec = cap.records().find((r) => r.msg === "authn.deny")!;
    expect(rec.reason).toBe("revoked");
  });

  // TEST_SCENARIO: a live key that belongs to an Agent calls an address that is not a procedure of the API, such as an upload of the owner's or a route to one Agent's machine. It is refused at the door with 403, the answer says why in words the CLI prints, the request goes no further, and the record names the Agent.
  it.each([
    "/api/artifact-library/upload",
    "/api/oauth/start",
    "/api/usage",
    "/api/agents/agent-1/trpc/files.list",
    "/api/agents/agent-1/files/upload",
    "/api/agents/agent-1/import",
  ])(
    "refuses a key that belongs to an Agent at %s, and names the Agent in the record",
    async (path) => {
      const cap = capture();
      const { c, responses } = fakeCtx(
        { authorization: "Bearer pk_agent" },
        path,
      );
      const reached: string[] = [];
      await keyMiddleware({ agentId: "agent-1" })(
        c as any,
        (async () => reached.push("handler")) as any,
      );
      expect(responses[0]).toEqual({
        status: 403,
        body: { error: "forbidden", message: AGENT_KEY_REFUSAL },
      });
      expect(reached).toEqual([]);
      const rec = cap.records().find((r) => r.msg === "authz.deny")!;
      expect(rec.actor).toBe("agent-1");
      expect(rec.actorKind).toBe("agent");
      expect(rec.reason).toBe("agent-key-not-here");
    },
  );

  // TEST_SCENARIO: the same key calls procedures of the API. The door lets it through, as the Agent and holding the two lists of actions every Agent's key holds: each procedure then decides by the action it names.
  it.each(["/api/trpc/agents.list", "/api/trpc/agents.get,schedules.list"])(
    "lets a key that belongs to an Agent through at %s",
    async (path) => {
      const { c, responses } = fakeCtx(
        { authorization: "Bearer pk_agent" },
        path,
      );
      let seen: unknown;
      await keyMiddleware({ agentId: "agent-1" })(
        {
          ...c,
          set: (key: string, value: unknown) => {
            if (key === "user") seen = value;
          },
          res: { body: null, headers: new Headers() },
        } as any,
        (async () => {}) as any,
      );
      expect(responses).toEqual([]);
      expect(seen).toMatchObject({
        sub: "owner-1",
        holder: {
          kind: "agentKey",
          agentId: "agent-1",
          itself: ["agent:read"],
          subAgents: [],
        },
        agentIds: ["agent-1"],
      });
    },
  );

  // TEST_SCENARIO: a path that only starts like the API's is not the API: the key is refused.
  it.each(["/api/trpcx/agents.list", "/api/trpc"])(
    "refuses a key that belongs to an Agent at the look-alike %s",
    async (path) => {
      const { c, responses } = fakeCtx(
        { authorization: "Bearer pk_agent" },
        path,
      );
      await keyMiddleware({ agentId: "agent-1" })(c as any, next as any);
      expect(responses[0]?.status).toBe(403);
    },
  );

  // TEST_SCENARIO: an owner's own key bound to the same Agent belongs to no Agent, so the door lets it through as before: only a key that is an Agent's own is refused.
  it("lets through an owner's key that is bound to an Agent", async () => {
    const { c, responses } = fakeCtx({ authorization: "Bearer pk_owner" });
    const reached: string[] = [];
    await keyMiddleware({})(
      { ...c, res: { body: null, headers: new Headers() } } as any,
      (async () => reached.push("handler")) as any,
    );
    expect(responses).toEqual([]);
    expect(reached).toEqual(["handler"]);
  });

  it("logs authz.deny against the decoded sub when the required role is missing", async () => {
    const cap = capture();
    verifyMock.mockResolvedValueOnce({
      payload: {
        sub: "kc-denied",
        azp: "platform-ui",
        preferred_username: "u",
        realm_access: { roles: ["some-other-role"] },
      },
    });
    const { c, responses } = fakeCtx({ authorization: "Bearer x" });
    await middleware(c as any, next as any);
    expect(responses[0]!.status).toBe(403);
    const rec = cap.records().find((r) => r.msg === "authz.deny")!;
    expect(rec.category).toBe("authz");
    expect(rec.actor).toBe("kc-denied");
    expect(rec.detail.requiredRole).toBe("platform-access");
  });

  it("does not emit a deny line on a valid, authorized token", async () => {
    const cap = capture();
    verifyMock.mockResolvedValueOnce({
      payload: {
        sub: "kc-ok",
        azp: "platform-ui",
        preferred_username: "u",
        realm_access: { roles: ["platform-access"] },
      },
    });
    const { c } = fakeCtx({ authorization: "Bearer x" });
    const result = await middleware(c as any, next as any);
    expect(result).toBe("NEXT");
    expect(cap.records().some((r) => String(r.msg).endsWith(".deny"))).toBe(
      false,
    );
  });
});

describe("ws edge auth denials", () => {
  const site = {
    edge: "ws" as const,
    relay: "trpc",
    agentId: "agent-1",
    sourceIp: "1.2.3.4",
  };

  it("logs ws.authn_deny with a decision for a missing token", async () => {
    const cap = capture();
    const result = await authenticatePrincipal(auth.verify, null, site);
    expect(result).toEqual({ ok: false, kind: "missing-token" });
    const rec = cap.records()[0]!;
    expect(rec).toMatchObject({
      msg: "ws.authn_deny",
      category: "authn",
      actor: null,
      actorKind: "external",
      decision: "deny",
      reason: "missing-token",
      surface: "ws",
      agentId: "agent-1",
      sourceIp: "1.2.3.4",
      detail: { relay: "trpc" },
    });
    expect(rec.result).toBeUndefined();
  });

  it("logs ws.authn_unavailable with a failure result and no decision", async () => {
    const cap = capture();
    verifyMock.mockRejectedValueOnce(new JWKSTimeout());
    const result = await authenticatePrincipal(auth.verify, "x", site);
    expect(result).toEqual({ ok: false, kind: "auth-unavailable" });
    const rec = cap.records()[0]!;
    expect(rec).toMatchObject({
      msg: "ws.authn_unavailable",
      category: "authn",
      actorKind: "external",
      result: "failure",
      reason: "jwks-unavailable",
      surface: "ws",
    });
    expect(rec.decision).toBeUndefined();
    expect(rec.detail).toEqual({ relay: "trpc" });
  });

  it("logs ws.authz_deny against the decoded sub when the role is missing", async () => {
    const cap = capture();
    verifyMock.mockResolvedValueOnce({
      payload: {
        sub: "kc-denied",
        azp: "platform-ui",
        preferred_username: "u",
        realm_access: { roles: ["some-other-role"] },
      },
    });
    const result = await authenticatePrincipal(auth.verify, "x", site);
    expect(result).toEqual({ ok: false, kind: "forbidden" });
    expect(cap.records()[0]).toMatchObject({
      msg: "ws.authz_deny",
      category: "authz",
      actor: "kc-denied",
      actorKind: "user",
      decision: "deny",
      reason: "missing-required-role",
      surface: "ws",
      detail: { relay: "trpc" },
    });
  });

  it("logs ws.authn_deny with the verify-error class on a bad JWT", async () => {
    const cap = capture();
    verifyMock.mockRejectedValueOnce(
      new JWTExpired('"exp" claim timestamp check failed', {}),
    );
    const result = await authenticatePrincipal(auth.verify, "x", site);
    expect(result).toEqual({ ok: false, kind: "unauthorized" });
    expect(cap.records()[0]).toMatchObject({
      msg: "ws.authn_deny",
      category: "authn",
      actor: null,
      decision: "deny",
      reason: "JWTExpired",
      surface: "ws",
    });
  });
});
