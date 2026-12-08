import { afterEach, describe, expect, it, vi } from "vitest";
import { createSlackTokenRotation } from "../../modules/channels/infrastructure/slack-token-rotation.js";

/**
 * TEST_OVERVIEW: The rotation adapter asks Slack for a new token pair and
 * reports the outcome as a code this platform acts on. Its failure reaches a
 * log as that code, so a value Slack invents, or the text of an answer that is
 * not JSON, stays out of it.
 */

const MARKER = "provider-marker";

function slackAnswering(body: unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(typeof body === "string" ? body : JSON.stringify(body)),
    ),
  );
  return createSlackTokenRotation({
    clientId: "client-1",
    clientSecret: "secret-1",
    now: () => 1000,
  });
}

afterEach(() => vi.unstubAllGlobals());

describe("a Slack token grant", () => {
  it("mints the pair Slack sends back", async () => {
    const result = await slackAnswering({
      ok: true,
      access_token: "xoxe-new",
      refresh_token: "xoxe-1-new",
      expires_in: 43200,
    }).refresh("xoxe-1-old");

    expect(result).toEqual({
      ok: true,
      accessToken: "xoxe-new",
      refreshToken: "xoxe-1-new",
      expiresAt: 1000 + 43200 * 1000,
    });
  });

  // TEST_SCENARIO: Slack refuses with a code this platform knows to mean the credential is gone, so the refusal is that code and the credential reads as dead.
  it("reports a known refusal by its code", async () => {
    const result = await slackAnswering({
      ok: false,
      error: "token_revoked",
    }).refresh("xoxe-1-old");

    expect(result).toEqual({
      ok: false,
      credentialDead: true,
      error: "token_revoked",
    });
  });

  // TEST_SCENARIO: Slack refuses with a value this platform has no code for, which is Slack's own text; the refusal says only that it was refused.
  it("keeps a value it does not know out of the refusal", async () => {
    const result = await slackAnswering({
      ok: false,
      error: MARKER,
    }).exchange("xoxp-long");

    expect(result).toEqual({
      ok: false,
      credentialDead: false,
      error: "unknown",
    });
  });

  // TEST_SCENARIO: the answer is not JSON, and its text carries the marker a log must never show.
  it("keeps an unreadable answer out of the refusal", async () => {
    const result = await slackAnswering(`<html>${MARKER}</html>`).refresh(
      "xoxe-1-old",
    );

    expect(result).toEqual({
      ok: false,
      credentialDead: false,
      error: "grant-failed",
    });
  });

  // TEST_SCENARIO: the answer is JSON null, so nothing says what Slack decided. The call fails rather than reporting a refusal, because a refusal holds the caller off for minutes.
  it("fails a grant whose answer is null", async () => {
    await expect(slackAnswering("null").refresh("xoxe-1-old")).rejects.toThrow(
      "the Slack grant answer was not an object",
    );
  });

  // TEST_SCENARIO: the answer is JSON false, which names no refusal either. It stays an ordinary refusal, which the caller treats as Slack saying no.
  it("reads a grant whose answer is a primitive as a refusal", async () => {
    const result = await slackAnswering("false").exchange("xoxp-long");

    expect(result).toEqual({
      ok: false,
      credentialDead: false,
      error: "unknown",
    });
  });
});
