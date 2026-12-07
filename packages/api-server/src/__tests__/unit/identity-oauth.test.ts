import { afterEach, describe, expect, it, vi } from "vitest";
import {
  exchangeCodeForTokens,
  type KeycloakOAuthConfig,
} from "../../modules/channels/infrastructure/identity-oauth.js";

/**
 * TEST_OVERVIEW: The Keycloak code exchange shared by the Slack and Telegram
 * sign-ins. It answers with the account the token names, or with a fixed
 * failure: an answer that is not a token, or a token that is not a readable
 * JWT, is refused rather than thrown, and its own text reaches nothing.
 */

const MARKER = "provider-marker";

const config: KeycloakOAuthConfig = {
  keycloakExternalUrl: "https://kc.example",
  keycloakUrl: "https://kc.internal",
  keycloakRealm: "platform",
  keycloakClientId: "slack",
  callbackUrl: "https://app.example/api/slack/oauth/callback",
};

function tokenEndpointAnswering(body: string) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response(body)),
  );
}

function jwtOf(payload: unknown): string {
  return `header.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.signature`;
}

afterEach(() => vi.unstubAllGlobals());

describe("the Keycloak code exchange", () => {
  it("names the account the token carries", async () => {
    tokenEndpointAnswering(
      JSON.stringify({
        access_token: jwtOf({ sub: "kc-sub-1", preferred_username: "bob" }),
      }),
    );

    expect(await exchangeCodeForTokens(config, "code", "verifier")).toEqual({
      keycloakSub: "kc-sub-1",
      preferredUsername: "bob",
    });
  });

  // TEST_SCENARIO: the answer is not JSON at all, and its text names the thing a failure must not carry. The exchange fails as a value rather than throwing at the HTTP handler.
  it("refuses an answer it cannot read", async () => {
    tokenEndpointAnswering(`<html>${MARKER}</html>`);

    const result = await exchangeCodeForTokens(config, "code", "verifier");

    expect(result).toEqual({
      error: "token exchange failed: unreadable response",
    });
  });

  // TEST_SCENARIO: the answer is JSON but its token is not a JWT, so the account cannot be named; the exchange fails as a value, and the token's own text is not repeated.
  it("refuses a token it cannot decode", async () => {
    tokenEndpointAnswering(
      JSON.stringify({ access_token: `not-a-jwt-${MARKER}` }),
    );

    const result = await exchangeCodeForTokens(config, "code", "verifier");

    expect(result).toEqual({
      error: "token exchange failed: unreadable response",
    });
  });
});
