import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { createOAuthRoutes } from "../../modules/connections/oauth-routes.js";
import type { OAuthCallbackDeps } from "../../modules/connections/oauth-routes.js";
import type { OAuthEngine } from "../../modules/connections/infrastructure/oauth-engine.js";
import { unused } from "../helpers/connections-service.js";
import { configureLogger } from "../../core/logger.js";

/**
 * TEST_OVERVIEW: the OAuth callback page of a popup sign-in hands its result
 * to the app on two channels: postMessage to window.opener, and a
 * BroadcastChannel named "platform-oauth" on the app's origin. An
 * authorization server that sends Cross-Origin-Opener-Policy: same-origin
 * leaves the callback page with no opener, so the broadcast is the one that
 * arrives. The result names the connection, so a tab takes only its own.
 * The page tells the person they can close it, as the app finishes alone.
 */

const UI = "https://platform.example.com";

function app(popup: boolean, park?: OAuthEngine["park"]) {
  const engine = unused<OAuthEngine>({
    peek: (async () => ({
      ctx: { connectionId: "conn-1", ownerId: "owner-1", popup },
    })) as unknown as OAuthEngine["peek"],
    ...(park ? { park } : {}),
  });
  const routes = createOAuthRoutes(
    unused<OAuthCallbackDeps>({
      uiBaseUrl: UI,
      brandName: "Test",
      db: {} as never,
      engine,
      githubAppEngine: {} as never,
      templates: {} as never,
      secretStore: {} as never,
      runtimeMutator: {} as never,
      mcpToolLister: {} as never,
    }),
  );
  const server = new Hono().route("/api/oauth", routes);
  return { request: (path: string) => server.request(new URL(path, UI)) };
}

describe("OAuth popup callback page", () => {
  // TEST_SCENARIO: the provider answers with an error; the popup page broadcasts local copy with the connection it belongs to, beside the postMessage to the opener, and the value the provider wrote goes nowhere.
  it("broadcasts the result with its connection", async () => {
    const res = await app(true).request(
      "/api/oauth/callback?error=access_denied&state=s1",
    );
    const html = await res.text();

    expect(res.status).toBe(200);
    expect(html).toContain('new BroadcastChannel("platform-oauth")');
    expect(html).toContain("window.opener.postMessage(result,");
    expect(html).toContain(
      '{"source":"platform-oauth","oauth":"error","message":"The sign-in was cancelled.","connection":"conn-1"}',
    );
    expect(html).toContain(
      "The sign-in did not finish. You can close this window and try again in Test.",
    );
  });

  // TEST_SCENARIO: the provider writes its own reason in the error value, which is not something the person or the app may see; both channels carry the fixed line instead.
  it("carries none of the provider's own error text", async () => {
    const popup = await app(true).request(
      "/api/oauth/callback?error=provider-marker&state=s1",
    );
    const html = await popup.text();
    const fullPage = await app(false).request(
      "/api/oauth/callback?error=provider-marker&state=s1",
    );

    expect(html).not.toContain("provider-marker");
    expect(html).toContain('"message":"The sign-in did not finish."');
    expect(fullPage.headers.get("location")).not.toContain("provider-marker");
    expect(fullPage.headers.get("location")).toContain(
      "message=The+sign-in+did+not+finish.",
    );
  });

  // TEST_SCENARIO: parking the authorization code fails while the code is stored, and the failure's own text can name what the provider sent. Both channels answer the fixed completion failure instead, and the log line carries the event and nothing of the failure.
  it("answers a failed completion with its own copy", async () => {
    const lines: string[] = [];
    configureLogger({ level: "warn", write: (line) => lines.push(line) });
    const park = (async () => {
      throw new Error("provider-marker in a parked code");
    }) as unknown as OAuthEngine["park"];

    const popup = await app(true, park).request(
      "/api/oauth/callback?code=abc&state=s1",
    );
    const html = await popup.text();
    const fullPage = await app(false, park).request(
      "/api/oauth/callback?code=abc&state=s1",
    );

    expect(html).not.toContain("provider-marker");
    expect(html).toContain('"message":"The sign-in did not finish."');
    expect(fullPage.headers.get("location")).not.toContain("provider-marker");
    expect(fullPage.headers.get("location")).toContain(
      "message=The+sign-in+did+not+finish.",
    );

    configureLogger({ level: "info" });
    const logged = lines.filter((line) =>
      String(JSON.parse(line).msg).startsWith("oauth.callback.park_failed"),
    );
    expect(logged).toHaveLength(2);
    expect(logged.join("")).not.toContain("provider-marker");
    expect(logged.join("")).not.toContain("s1");
  });

  // TEST_SCENARIO: an alias callback has lost its opener through COOP and cannot broadcast across origins. Move the pending popup flow to the canonical app host before parking the code, preserving its state and provider response.
  it("moves an alias popup callback to the app origin before completion", async () => {
    let parked = false;
    const park = (async () => {
      parked = true;
      throw new Error("not reached");
    }) as unknown as OAuthEngine["park"];
    const response = await app(true, park).request(
      "http://127.0.0.1:4444/api/oauth/callback?code=abc&state=s1",
    );
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      `${UI}/api/oauth/callback?code=abc&state=s1`,
    );
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(parked).toBe(false);
  });

  // TEST_SCENARIO: the public origin is HTTPS but the ingress reaches the server over HTTP. A matching host is already canonical and must not redirect forever.
  it("accepts the canonical host behind a TLS proxy", async () => {
    const response = await app(true).request(
      "http://platform.example.com/api/oauth/callback?error=access_denied&state=s1",
    );
    expect(response.status).toBe(200);
    expect(await response.text()).toContain(
      'new BroadcastChannel("platform-oauth")',
    );
  });

  // TEST_SCENARIO: a full-page sign-in has no popup to answer; it still redirects back to the app.
  it("redirects a full-page sign-in", async () => {
    const res = await app(false).request(
      "/api/oauth/callback?error=access_denied&state=s1",
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("oauth=error");
  });
});
