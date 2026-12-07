/**
 * TEST_OVERVIEW: Sign-in on the artifact share host. The share host gets its own
 * Keycloak client and a server-side share session behind an HttpOnly cookie.
 * /auth/login starts an authorization-code + PKCE flow and remembers where to
 * return; /auth/callback redeems the code, verifies the ID token (issuer,
 * audience, nonce), and sets the cookie; a POST to /auth/logout drops the
 * session and sends the browser to Keycloak's end-session endpoint. The return path is only
 * ever a relative /a/<slug> path on this host, never an outside URL.
 */
import { Hono } from "hono";
import { generateKeyPair, SignJWT } from "jose";
import { describe, expect, it, vi } from "vitest";

import { createMemoryTtlStore } from "../../core/ttl-store.js";
import {
  isSafeNext,
  shareSessionCookie,
  SHARE_LOGIN_TTL_MS,
  SHARE_SESSION_TTL_MS,
  type PendingLogin,
  type ShareSession,
} from "../../modules/artifact-library/domain/share-session.js";
import { createKeycloakShareIdentity } from "../../modules/artifact-library/infrastructure/keycloak-share-identity.js";
import {
  createShareAuthService,
  type ShareIdentity,
  type ShareIdentityProvider,
} from "../../modules/artifact-library/services/share-auth-service.js";
import { createShareAuthRoutes } from "../../modules/artifact-library/viewer/share-auth-routes.js";
import { createShareHostApp } from "../../modules/kb-shares/serving/compose.js";
import { createBrandIconRoutes } from "../../apps/api-server/routes/brand.js";

const SHARE = "https://share.example.test";

type IdentityFn = (input: {
  code: string;
  codeVerifier: string;
  nonce: string;
}) => ShareIdentity | string;

function fakeProvider(identity: IdentityFn): ShareIdentityProvider {
  let lastNonce = "";
  return {
    authorizeUrl(input) {
      lastNonce = input.nonce;
      const url = new URL("https://kc.example.test/realms/r/auth");
      url.searchParams.set("state", input.state);
      url.searchParams.set("nonce", input.nonce);
      url.searchParams.set("code_challenge", input.codeChallenge);
      return url.href;
    },
    async redeemCode(input) {
      const out = identity({ ...input, nonce: lastNonce });
      return typeof out === "string"
        ? { ok: false, error: out }
        : { ok: true, value: out };
    },
    endSessionUrl(input) {
      return `https://kc.example.test/realms/r/logout?post_logout_redirect_uri=${encodeURIComponent(input.postLogoutRedirectUri)}`;
    },
  };
}

const alice: IdentityFn = ({ nonce }) => ({
  sub: "u1",
  email: "alice@example.com",
  emailVerified: true,
  nonce,
});

function setup(identity: IdentityFn = alice, shareBaseUrl = SHARE) {
  const pending = createMemoryTtlStore<PendingLogin>(SHARE_LOGIN_TTL_MS);
  const sessions = createMemoryTtlStore<ShareSession>(SHARE_SESSION_TTL_MS);
  const auth = createShareAuthService({
    provider: fakeProvider(identity),
    pending,
    sessions,
    shareBaseUrl,
    now: () => 1_000,
  });
  const host = createShareHostApp({
    viewer: new Hono().all("*", (c) => c.text("viewer", 200)),
    kbMcp: new Hono(),
    auth: createShareAuthRoutes({
      auth,
      brandName: "Acme",
      sessionCookie: shareSessionCookie(shareBaseUrl),
    }),
    brandIcon: createBrandIconRoutes(),
    environments: null,
  });
  const get = (path: string, cookie?: string) =>
    host.fetch(
      new Request(`${shareBaseUrl}${path}`, {
        headers: cookie ? { cookie } : {},
      }),
    );
  const post = (path: string, form: Record<string, string>, cookie?: string) =>
    host.fetch(
      new Request(`${shareBaseUrl}${path}`, {
        method: "POST",
        body: new URLSearchParams(form),
        headers: cookie ? { cookie } : {},
      }),
    );
  return { pending, sessions, auth, get, post };
}

async function signIn(s: ReturnType<typeof setup>, next: string) {
  const login = await s.get(`/auth/login?next=${encodeURIComponent(next)}`);
  const state = new URL(login.headers.get("location")!).searchParams.get(
    "state",
  )!;
  return s.get(`/auth/callback?state=${state}&code=c1`);
}

describe("isSafeNext", () => {
  /**
   * TEST_SCENARIO: The return path after sign-in comes from the query string.
   * Only a share page or its raw download on this host may be returned to,
   * or an Environment's front door, whose address is one DNS label.
   */
  it("accepts only relative /a/<slug> and /e/<address> paths", () => {
    expect(isSafeNext("/a/xyz")).toBe(true);
    expect(isSafeNext("/a/xyz/raw?v=2&download=1")).toBe(true);
    expect(isSafeNext("/a/xyz?v=3")).toBe(true);
    expect(isSafeNext("/")).toBe(false);
    expect(isSafeNext("/f/folder")).toBe(false);
    expect(isSafeNext("//evil.example/a/x")).toBe(false);
    expect(isSafeNext("https://evil.example")).toBe(false);
    expect(isSafeNext("/a/xyz/../../auth/login")).toBe(false);
    expect(isSafeNext("/a/xyz?v=1#C-35")).toBe(true);
    expect(isSafeNext("/a/xyz#C 35")).toBe(false);
    expect(isSafeNext("/a/xyz#\u00e9")).toBe(false);
    expect(isSafeNext("/e/app-pr-42-ab12cd?next=%2Fpage")).toBe(true);
    expect(isSafeNext("/e/App.evil.example")).toBe(false);
    expect(isSafeNext("/e/")).toBe(false);
  });
});

describe("share host sign-in", () => {
  /**
   * TEST_SCENARIO: /auth/login must send the browser to Keycloak with a fresh
   * state, nonce, and S256 challenge, and keep the verifier server-side only.
   */
  it("redirects to the identity provider and keeps PKCE state server-side", async () => {
    const s = setup();
    const res = await s.get("/auth/login?next=/a/xyz");
    expect(res.status).toBe(302);
    const to = new URL(res.headers.get("location")!);
    expect(to.origin).toBe("https://kc.example.test");
    const state = to.searchParams.get("state")!;
    const stored = await s.pending.peek(state);
    expect(stored?.next).toBe("/a/xyz");
    expect(stored?.nonce).toBe(to.searchParams.get("nonce"));
    expect(to.searchParams.has("code_verifier")).toBe(false);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  /**
   * TEST_SCENARIO: A link to an item of a shared page carries the item in its
   * fragment. The Keycloak sign-in form drops the fragment, so the callback
   * must put it back on the page it returns to.
   */
  it("returns to the requested page with the fragment it was opened with", async () => {
    const res = await signIn(setup(), "/a/xyz#C-35");
    expect(res.headers.get("location")).toBe("/a/xyz#C-35");
  });

  /**
   * TEST_SCENARIO: After a good callback the browser holds only an opaque
   * session id in an HttpOnly, Secure, SameSite=Lax cookie and lands on `next`.
   * The __Host- prefix and the missing Domain make the browser refuse a cookie
   * of that name from any other host, the content host included.
   */
  it("sets the share session cookie and returns to the requested page", async () => {
    const s = setup();
    const res = await signIn(s, "/a/xyz?v=2");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/a/xyz?v=2");
    const cookie = res.headers.get("set-cookie")!;
    expect(cookie).toMatch(/^__Host-share_session=[A-Za-z0-9_-]{40,};/);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Path=/");
    expect(cookie).not.toContain("Domain");
    const id = /^__Host-share_session=([^;]+)/.exec(cookie)![1]!;
    expect(await s.sessions.peek(id)).toEqual({
      sub: "u1",
      email: "alice@example.com",
      emailVerified: true,
      createdAt: 1_000,
    });
  });

  /**
   * TEST_SCENARIO: An outside URL in `next` must never be followed after
   * sign-in; the fallback is the host root.
   */
  it("falls back to / when next is not a share path", async () => {
    const s = setup();
    const res = await signIn(s, "https://evil.example/");
    expect(res.headers.get("location")).toBe("/");
  });

  /**
   * TEST_SCENARIO: A state that was never issued, already consumed, or expired
   * must not create a session. The pending entry is single-use.
   */
  it("rejects an unknown or replayed state", async () => {
    const s = setup();
    const first = await signIn(s, "/a/xyz");
    const state = new URL(
      (await s.get("/auth/login?next=/a/xyz")).headers.get("location")!,
    ).searchParams.get("state")!;
    await s.get(`/auth/callback?state=${state}&code=c1`);
    const replay = await s.get(`/auth/callback?state=${state}&code=c1`);
    expect(first.status).toBe(302);
    expect(replay.status).toBe(400);
    expect(replay.headers.get("set-cookie")).toBeNull();
    expect(await replay.text()).toContain("/auth/login?next=%2F");
    const bogus = await s.get("/auth/callback?state=nope&code=c1");
    expect(bogus.status).toBe(400);
  });

  /**
   * TEST_SCENARIO: The ID token's nonce must match the one minted at login;
   * otherwise a token from another flow could be injected into this session.
   */
  it("rejects an ID token whose nonce does not match", async () => {
    const s = setup(() => ({
      sub: "u1",
      email: null,
      emailVerified: false,
      nonce: "someone-elses",
    }));
    const res = await signIn(s, "/a/xyz");
    expect(res.status).toBe(400);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  /**
   * TEST_SCENARIO: Logout must drop the server-side session, clear the cookie,
   * and send the browser to Keycloak so the SSO cookie is dropped too, with a
   * safe return to /auth/login carrying the same `next`. It only answers a
   * form POST: a cross-site link (a GET) must not be able to sign the viewer
   * out.
   */
  it("ends the session and redirects to the provider's end-session endpoint", async () => {
    const s = setup();
    const signedIn = await signIn(s, "/a/xyz");
    const cookie = signedIn.headers.get("set-cookie")!.split(";")[0]!;
    const id = cookie.split("=")[1]!;
    expect(await s.auth.getSession(id)).not.toBeNull();

    const viaGet = await s.get("/auth/logout?next=/a/xyz", cookie);
    expect(viaGet.headers.get("set-cookie")).toBeNull();
    expect(viaGet.headers.get("location")).toBeNull();
    expect(await s.auth.getSession(id)).not.toBeNull();

    const res = await s.post("/auth/logout", { next: "/a/xyz" }, cookie);
    expect(res.status).toBe(302);
    expect(await s.auth.getSession(id)).toBeNull();
    expect(res.headers.get("set-cookie")).toMatch(
      /^__Host-share_session=;.*Max-Age=0/,
    );
    const to = new URL(res.headers.get("location")!);
    expect(to.pathname).toBe("/realms/r/logout");
    expect(to.searchParams.get("post_logout_redirect_uri")).toBe(
      `${SHARE}/auth/login?next=%2Fa%2Fxyz`,
    );
  });

  /**
   * TEST_SCENARIO: A share_session cookie planted by another host under the
   * same parent domain must not decide whose session sign-out ends. Sign-out
   * ends the session in the share host's own cookie, and leaves the planted
   * one's session alone.
   */
  it("signs out the share host's own session, not a planted one", async () => {
    const s = setup();
    const own = (await signIn(s, "/a/xyz")).headers
      .get("set-cookie")!
      .split(";")[0]!;
    const ownId = own.split("=")[1]!;
    const plantedId = (await signIn(s, "/a/xyz")).headers
      .get("set-cookie")!
      .split(";")[0]!
      .split("=")[1]!;

    const res = await s.post(
      "/auth/logout",
      { next: "/a/xyz" },
      `share_session=${plantedId}; ${own}`,
    );
    expect(res.status).toBe(302);
    expect(await s.auth.getSession(ownId)).toBeNull();
    expect(await s.auth.getSession(plantedId)).not.toBeNull();
    expect(res.headers.get("set-cookie")).toMatch(/^__Host-share_session=;/);
  });

  /**
   * TEST_SCENARIO: A browser drops a __Host- cookie that is not Secure, so a
   * share host on plain http, as on the local cluster, keeps the bare name.
   */
  it("keeps the bare cookie name on a plain-http share host", async () => {
    const s = setup(alice, "http://share.localhost:4444");
    const cookie = (await signIn(s, "/a/xyz")).headers.get("set-cookie")!;
    expect(cookie).toMatch(/^share_session=[A-Za-z0-9_-]{40,};/);
    expect(cookie).not.toContain("Secure");
  });

  /**
   * TEST_SCENARIO: Non-auth paths still reach the viewer app; the auth sub-app
   * only claims /auth/*.
   */
  it("leaves other share-host paths to the viewer", async () => {
    const s = setup();
    const res = await s.get("/a/xyz");
    expect(await res.text()).toBe("viewer");
  });
});

describe("share host brand icon", () => {
  /**
   * TEST_SCENARIO: Share pages link the brand icon from their own host, since app routes never reach it. The SVG is sandboxed so it cannot run script as the share origin.
   */
  it("serves the brand icon as a sandboxed SVG", async () => {
    const res = await setup().get("/brand/icon.svg");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("image/svg+xml");
    expect(res.headers.get("Content-Security-Policy")).toContain("sandbox");
  });
});

describe("Keycloak share identity", () => {
  const cfg = {
    keycloakExternalUrl: "https://kc.example.test",
    keycloakUrl: "http://keycloak.internal:8080",
    realm: "platform",
    clientId: "platform-share",
    callbackUrl: `${SHARE}/auth/callback`,
  };

  /**
   * TEST_SCENARIO: The authorize URL is browser-facing, so it must use the
   * external Keycloak URL and carry the share client and PKCE parameters.
   */
  it("builds the authorize URL on the external Keycloak host", () => {
    const provider = createKeycloakShareIdentity(cfg, {
      fetch: () => Promise.reject(new Error("unused")),
      idTokenKey: () => Promise.reject(new Error("unused")),
    });
    const url = new URL(
      provider.authorizeUrl({ state: "s", nonce: "n", codeChallenge: "c" }),
    );
    expect(url.origin).toBe("https://kc.example.test");
    expect(url.pathname).toBe("/realms/platform/protocol/openid-connect/auth");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      client_id: "platform-share",
      redirect_uri: `${SHARE}/auth/callback`,
      scope: "openid email",
      state: "s",
      nonce: "n",
      code_challenge: "c",
      code_challenge_method: "S256",
    });
  });

  /**
   * TEST_SCENARIO: The code is redeemed over the in-cluster Keycloak URL and the
   * ID token is verified against issuer and audience before any claim is read.
   * A token minted for another client (audience) is refused.
   */
  it("redeems the code internally and verifies the ID token", async () => {
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const mint = (aud: string) =>
      new SignJWT({
        email: "alice@example.com",
        email_verified: true,
        nonce: "n1",
      })
        .setProtectedHeader({ alg: "RS256" })
        .setIssuer("https://kc.example.test/realms/platform")
        .setAudience(aud)
        .setSubject("u1")
        .setIssuedAt()
        .setExpirationTime("5m")
        .sign(privateKey);
    const calls: { url: string; body: URLSearchParams }[] = [];
    const providerFor = (aud: string) =>
      createKeycloakShareIdentity(cfg, {
        idTokenKey: () => Promise.resolve(publicKey),
        fetch: async (input, init) => {
          calls.push({
            url: String(input),
            body: init?.body as URLSearchParams,
          });
          return new Response(JSON.stringify({ id_token: await mint(aud) }), {
            status: 200,
          });
        },
      });

    const good = await providerFor("platform-share").redeemCode({
      code: "c1",
      codeVerifier: "v1",
    });
    expect(good).toEqual({
      ok: true,
      value: {
        sub: "u1",
        email: "alice@example.com",
        emailVerified: true,
        nonce: "n1",
      },
    });
    expect(calls[0]!.url).toBe(
      "http://keycloak.internal:8080/realms/platform/protocol/openid-connect/token",
    );
    expect(Object.fromEntries(calls[0]!.body)).toEqual({
      grant_type: "authorization_code",
      code: "c1",
      redirect_uri: `${SHARE}/auth/callback`,
      client_id: "platform-share",
      code_verifier: "v1",
    });

    const wrongAudience = await providerFor("platform-ui").redeemCode({
      code: "c1",
      codeVerifier: "v1",
    });
    expect(wrongAudience.ok).toBe(false);
  });

  /**
   * TEST_SCENARIO: A failing or malformed token response from Keycloak carries
   * provider text that must never surface in the returned error result.
   */
  it("keeps provider response text out of token exchange errors", async () => {
    const marker = "KC_SHARE_SECRET_MARKER_812";
    const failingProvider = createKeycloakShareIdentity(cfg, {
      idTokenKey: () => Promise.reject(new Error("unused")),
      fetch: async () => new Response(`bad token ${marker}`, { status: 400 }),
    });
    const failed = await failingProvider.redeemCode({
      code: "c1",
      codeVerifier: "v1",
    });
    expect(failed.ok).toBe(false);
    if (!failed.ok) {
      expect(failed.error).toContain("400");
      expect(failed.error).not.toContain(marker);
    }

    const malformedProvider = createKeycloakShareIdentity(cfg, {
      idTokenKey: () => Promise.reject(new Error("unused")),
      fetch: async () =>
        new Response("S3CR3T81 not-json", {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    });
    const malformed = await malformedProvider.redeemCode({
      code: "c1",
      codeVerifier: "v1",
    });
    expect(malformed).toEqual({
      ok: false,
      error: "token response has no id_token",
    });

    const validShapeJwt = [
      Buffer.from(JSON.stringify({ alg: "RS256" })).toString("base64url"),
      Buffer.from(JSON.stringify({ sub: "u1" })).toString("base64url"),
      "c2ln",
    ].join(".");
    const arbitraryCodeProvider = createKeycloakShareIdentity(cfg, {
      idTokenKey: () =>
        Promise.reject(
          Object.assign(new Error("provider failure"), {
            code: "CUSTOM_SECRET_CODE_812",
          }),
        ),
      fetch: async () =>
        new Response(JSON.stringify({ id_token: validShapeJwt }), {
          status: 200,
        }),
    });
    const arbitrary = await arbitraryCodeProvider.redeemCode({
      code: "c1",
      codeVerifier: "v1",
    });
    expect(arbitrary).toEqual({
      ok: false,
      error: "id_token verification failed",
    });
  });

  /**
   * TEST_SCENARIO: A transport failure from fetch (which in Node can quote a
   * credential-bearing configured Keycloak URL) must be caught in redeemCode
   * so /auth/callback returns its normal 400 failure page and nothing logged
   * to Hono's default error logger contains the URL or credentials.
   */
  it("handles fetch transport rejection on /auth/callback without logging the Keycloak URL", async () => {
    const kcUrl = "http://kc-user:kc-secret-pw@keycloak.internal:8080";
    const provider = createKeycloakShareIdentity(
      { ...cfg, keycloakUrl: kcUrl },
      {
        idTokenKey: () => Promise.reject(new Error("unused")),
        fetch: async () => {
          throw new TypeError(`fetch failed for ${kcUrl}/realms/platform`);
        },
      },
    );

    const direct = await provider.redeemCode({
      code: "c1",
      codeVerifier: "v1",
    });
    expect(direct).toEqual({
      ok: false,
      error: "token exchange could not reach Keycloak",
    });

    const pending = createMemoryTtlStore<PendingLogin>(SHARE_LOGIN_TTL_MS);
    const sessions = createMemoryTtlStore<ShareSession>(SHARE_SESSION_TTL_MS);
    const auth = createShareAuthService({
      provider,
      pending,
      sessions,
      shareBaseUrl: SHARE,
      now: () => 1_000,
    });
    const host = createShareHostApp({
      viewer: new Hono().all("*", (c) => c.text("viewer", 200)),
      kbMcp: new Hono(),
      auth: createShareAuthRoutes({
        auth,
        brandName: "Acme",
        sessionCookie: shareSessionCookie(SHARE),
      }),
      brandIcon: createBrandIconRoutes(),
      environments: null,
    });

    const errorLogs: string[] = [];
    const errorSpy = vi
      .spyOn(console, "error")
      .mockImplementation((...args: unknown[]) => {
        errorLogs.push(args.map(String).join(" "));
      });
    try {
      const login = await host.fetch(
        new Request(`${SHARE}/auth/login?next=%2Fa%2Fxyz`),
      );
      const state = new URL(login.headers.get("location")!).searchParams.get(
        "state",
      )!;
      const res = await host.fetch(
        new Request(`${SHARE}/auth/callback?state=${state}&code=c1`),
      );
      expect(res.status).toBe(400);
      expect(res.headers.get("set-cookie")).toBeNull();
      expect(errorLogs.join("\n")).not.toContain("kc-secret-pw");
      expect(errorLogs.join("\n")).not.toContain("keycloak.internal");
    } finally {
      errorSpy.mockRestore();
    }
  });
});
