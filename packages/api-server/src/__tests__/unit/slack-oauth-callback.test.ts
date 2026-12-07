// TEST_OVERVIEW: The Slack sign-in page names both accounts and links them only when the person confirms there. The callback signs the person in and writes nothing; a confirmation needs the token it rendered and the cookie that browser holds, links once, and expires. A page forwarded to another browser links nothing, a reused confirmation links nothing, and Cancel links nothing.
import { createMemoryTtlStore } from "../../core/ttl-store.js";
import { createInspectableTtlStore } from "../helpers/ttl-store.js";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Hono } from "hono";
import {
  createSlackOAuthRoutes,
  SLACK_LINK_COOKIE,
} from "../../modules/channels/infrastructure/slack-oauth.js";
import { createFlowStore } from "../../modules/channels/infrastructure/bind-flow-store.js";
import type { SlackPendingBind } from "../../modules/channels/infrastructure/slack-flows.js";
import type { SlackOAuthPending } from "../../modules/channels/infrastructure/slack.js";
import type { IdentityLinkService } from "../../modules/channels/services/identity-link-service.js";
import type { KeycloakOAuthConfig } from "../../modules/channels/infrastructure/identity-oauth.js";
import { configureLogger } from "../../core/logger.js";

const exchangeCodeForTokens = vi.fn();

vi.mock("../../modules/channels/infrastructure/identity-oauth.js", () => ({
  exchangeCodeForTokens: (...args: unknown[]) => exchangeCodeForTokens(...args),
}));

configureLogger({ level: "error", write: () => {} });

const SLACK_USER_ID = "U-42";
const KEYCLOAK_SUB = "kc-sub-abc";
const PLATFORM_NAME = "bob@example.com";
const UI = "https://app.example";

const oauthConfig: KeycloakOAuthConfig = {
  keycloakExternalUrl: "https://kc.example",
  keycloakUrl: "https://kc.internal",
  keycloakRealm: "platform",
  keycloakClientId: "slack",
  callbackUrl: `${UI}/api/slack/oauth/callback`,
};

function makeHarness(opts: {
  intent: "login" | "bind";
  pendingCreatedAt?: number;
  confirmTtlMs?: number;
}) {
  const { store: pendingFlows, map: pendingFlowsMap } =
    createInspectableTtlStore<SlackOAuthPending>();
  pendingFlowsMap.set("state-1", {
    slackUserId: SLACK_USER_ID,
    channelId: "C-123",
    teamId: "T-WORKSPACE",
    codeVerifier: "verifier",
    intent: opts.intent,
    createdAt: opts.pendingCreatedAt ?? Date.now(),
  });

  const bindFlows = createFlowStore<SlackPendingBind>({
    store: createMemoryTtlStore(600_000),
  });
  const link = vi.fn(async () => {});
  const identityLinks = { link } as unknown as IdentityLinkService;

  const routes = new Hono().route(
    "/api/slack",
    createSlackOAuthRoutes({
      pendingFlows,
      confirms: createMemoryTtlStore(opts.confirmTtlMs ?? 600_000),
      bindFlows,
      identityLinks,
      oauthConfig,
      uiBaseUrl: UI,
      brandShort: "dam",
      brandName: "Dam",
      cookieSecure: true,
    }),
  );

  return { routes, pendingFlowsMap, bindFlows, link };
}

function cookieOf(res: Response): string {
  const header = res.headers.get("set-cookie") ?? "";
  const match = new RegExp(`${SLACK_LINK_COOKIE}=([^;]+)`).exec(header);
  if (!match) throw new Error("the page set no cookie");
  return match[1]!;
}

function tokenOf(html: string): string {
  const match = /name="token" value="([^"]+)"/.exec(html);
  if (!match) throw new Error("the page carried no token");
  return match[1]!;
}

const confirm = (
  routes: Hono,
  token: string,
  opts: { cookie?: string; decision?: string } = {},
) =>
  routes.request("/api/slack/oauth/link/confirm", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...(opts.cookie === undefined
        ? {}
        : { cookie: `${SLACK_LINK_COOKIE}=${opts.cookie}` }),
    },
    body: new URLSearchParams({
      token,
      decision: opts.decision ?? "confirm",
    }).toString(),
  });

describe("slack oauth callback — the confirm page", () => {
  beforeEach(() => exchangeCodeForTokens.mockReset());

  // TEST_SCENARIO: the login link names both accounts on the page and writes nothing; the person's confirm is what links them.
  it("names both accounts and links nothing until the person confirms", async () => {
    const h = makeHarness({ intent: "login" });
    exchangeCodeForTokens.mockResolvedValue({
      keycloakSub: KEYCLOAK_SUB,
      preferredUsername: PLATFORM_NAME,
    });

    const page = await h.routes.request(
      "/api/slack/oauth/callback?code=abc&state=state-1",
    );
    const html = await page.text();

    expect(page.status).toBe(200);
    const cookie = page.headers.get("set-cookie") ?? "";
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toContain("Path=/api/slack");
    expect(cookie).toContain("Secure");
    expect(html).toContain(SLACK_USER_ID);
    expect(html).toContain("T-WORKSPACE");
    expect(html).toContain(PLATFORM_NAME);
    expect(html).toContain(KEYCLOAK_SUB);
    expect(h.link).not.toHaveBeenCalled();

    const token = tokenOf(html);
    const confirmed = await confirm(h.routes, token, {
      cookie: cookieOf(page),
    });

    expect(confirmed.status).toBe(200);
    expect(await confirmed.text()).toContain("Account linked");
    expect(h.link).toHaveBeenCalledWith(
      "slack",
      SLACK_USER_ID,
      KEYCLOAK_SUB,
      "T-WORKSPACE",
    );
  });

  // TEST_SCENARIO: a bind link shows the same page, and only the confirm mints the bind flow that the picker page uses.
  it("mints the bind flow only after the person confirms", async () => {
    const h = makeHarness({ intent: "bind" });
    exchangeCodeForTokens.mockResolvedValue({
      keycloakSub: KEYCLOAK_SUB,
      preferredUsername: PLATFORM_NAME,
    });

    const page = await h.routes.request(
      "/api/slack/oauth/callback?code=abc&state=state-1",
    );
    const token = tokenOf(await page.text());
    const cookie = cookieOf(page);
    expect(h.link).not.toHaveBeenCalled();

    const confirmed = await confirm(h.routes, token, { cookie });

    expect(confirmed.status).toBe(303);
    const location = confirmed.headers.get("location")!;
    expect(location.startsWith(`${UI}/slack/bind?flow=`)).toBe(true);
    const flowId = new URL(location).searchParams.get("flow")!;
    expect(await h.bindFlows.peek(flowId)).toMatchObject({
      slackChannelId: "C-123",
      teamId: "T-WORKSPACE",
      slackUserId: SLACK_USER_ID,
      keycloakSub: KEYCLOAK_SUB,
    });
    expect(h.link).toHaveBeenCalledTimes(1);
  });

  // TEST_SCENARIO: the confirmation page opened in another browser, as a forwarded link would, holds no cookie for it, so nothing is linked.
  it("refuses a confirmation this browser did not receive", async () => {
    const h = makeHarness({ intent: "login" });
    exchangeCodeForTokens.mockResolvedValue({
      keycloakSub: KEYCLOAK_SUB,
      preferredUsername: PLATFORM_NAME,
    });
    const page = await h.routes.request(
      "/api/slack/oauth/callback?code=abc&state=state-1",
    );
    const token = tokenOf(await page.text());
    h.pendingFlowsMap.set("state-2", {
      slackUserId: "U-99",
      channelId: "C-999",
      teamId: "T-OTHER",
      codeVerifier: "verifier",
      intent: "login",
      createdAt: Date.now(),
    });
    const second = await h.routes.request(
      "/api/slack/oauth/callback?code=abc&state=state-2",
    );
    const anotherFlowsCookie = cookieOf(second);

    const withoutCookie = await confirm(h.routes, token);
    const otherBrowser = await confirm(h.routes, token, { cookie: "another" });
    const tokenWithAnotherCookie = await confirm(h.routes, token, {
      cookie: anotherFlowsCookie,
    });

    expect(withoutCookie.status).toBe(400);
    expect(otherBrowser.status).toBe(400);
    expect(tokenWithAnotherCookie.status).toBe(400);
    expect(h.link).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the same confirmation is posted twice. The second one links nothing more.
  it("links once, and refuses a reused confirmation", async () => {
    const h = makeHarness({ intent: "login" });
    exchangeCodeForTokens.mockResolvedValue({
      keycloakSub: KEYCLOAK_SUB,
      preferredUsername: PLATFORM_NAME,
    });
    const page = await h.routes.request(
      "/api/slack/oauth/callback?code=abc&state=state-1",
    );
    const token = tokenOf(await page.text());
    const cookie = cookieOf(page);

    await confirm(h.routes, token, { cookie });
    const again = await confirm(h.routes, token, { cookie });

    expect(again.status).toBe(400);
    expect(h.link).toHaveBeenCalledTimes(1);
  });

  // TEST_SCENARIO: the confirmation page is left open past its lifetime, so the record behind it is gone and the link written then is refused.
  it("refuses a confirmation whose record has expired", async () => {
    const h = makeHarness({ intent: "login", confirmTtlMs: 1 });
    exchangeCodeForTokens.mockResolvedValue({
      keycloakSub: KEYCLOAK_SUB,
      preferredUsername: PLATFORM_NAME,
    });
    const page = await h.routes.request(
      "/api/slack/oauth/callback?code=abc&state=state-1",
    );
    const token = tokenOf(await page.text());
    const cookie = cookieOf(page);
    await new Promise((r) => setTimeout(r, 10));

    const expired = await confirm(h.routes, token, { cookie });

    expect(expired.status).toBe(400);
    const notice = await expired.text();
    expect(notice).toContain("expired");
    expect(notice).not.toContain("not valid in this browser");
    expect(h.link).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the person chooses Cancel, so nothing is linked and no bind flow is minted.
  it("links nothing when the person cancels", async () => {
    const h = makeHarness({ intent: "bind" });
    exchangeCodeForTokens.mockResolvedValue({
      keycloakSub: KEYCLOAK_SUB,
      preferredUsername: PLATFORM_NAME,
    });
    const page = await h.routes.request(
      "/api/slack/oauth/callback?code=abc&state=state-1",
    );
    const token = tokenOf(await page.text());
    const cookie = cookieOf(page);

    const cancelled = await confirm(h.routes, token, {
      cookie,
      decision: "cancel",
    });

    expect(cancelled.status).toBe(200);
    expect(await cancelled.text()).toContain("Nothing was linked");
    expect(h.link).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the sign-in itself fails, so no page is shown and nothing is stored.
  it("keeps the failure pages for a token exchange that fails", async () => {
    const bind = makeHarness({ intent: "bind" });
    const login = makeHarness({ intent: "login" });
    exchangeCodeForTokens.mockResolvedValue({ error: "invalid_grant" });

    const bindRes = await bind.routes.request(
      "/api/slack/oauth/callback?code=abc&state=state-1",
    );
    const loginRes = await login.routes.request(
      "/api/slack/oauth/callback?code=abc&state=state-1",
    );

    expect(bindRes.status).toBe(302);
    expect(bindRes.headers.get("location")).toBe(
      `${UI}/slack/bind?error=exchange_failed`,
    );
    expect(loginRes.status).toBe(400);
    expect(await loginRes.text()).toContain("Token exchange failed");
    expect(bind.link).not.toHaveBeenCalled();
    expect(login.link).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the sign-in comes back refused, and the provider's own error value is not something the person may see; a known outcome gets local copy and anything else one fixed line.
  it("answers a refused sign-in in its own words", async () => {
    const h = makeHarness({ intent: "login" });

    const cancelled = await h.routes.request(
      "/api/slack/oauth/callback?error=access_denied&state=state-1",
    );
    const unusual = await h.routes.request(
      "/api/slack/oauth/callback?error=provider-marker&state=state-1",
    );

    expect(cancelled.status).toBe(400);
    expect(await cancelled.text()).toContain(
      "The sign-in was cancelled. Run the command again in Slack.",
    );
    expect(unusual.status).toBe(400);
    const page = await unusual.text();
    expect(page).not.toContain("provider-marker");
    expect(page).toContain("The sign-in did not finish");
    expect(exchangeCodeForTokens).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: a stale bind pending flow goes to the picker's error page, as before.
  it("expires a stale bind pending flow to the picker error page", async () => {
    const h = makeHarness({
      intent: "bind",
      pendingCreatedAt: Date.now() - 11 * 60 * 1000,
    });

    const res = await h.routes.request(
      "/api/slack/oauth/callback?code=abc&state=state-1",
    );

    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`${UI}/slack/bind?error=expired`);
  });

  // TEST_SCENARIO: a state the platform never minted is refused before any exchange.
  it("rejects an unknown or replayed state without exchanging", async () => {
    const h = makeHarness({ intent: "bind" });

    const res = await h.routes.request(
      "/api/slack/oauth/callback?code=abc&state=nope",
    );

    expect(res.status).toBe(400);
    expect(exchangeCodeForTokens).not.toHaveBeenCalled();
  });
});
