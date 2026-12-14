import { describe, expect, it } from "vitest";

import {
  readCallbackErrorFromSearch,
  readFlowIdFromSearch,
} from "../../modules/agents/components/bind/bind-flow.js";
import {
  bindErrorCopy as slackBindErrorCopy,
  callbackErrorCopy as slackCallbackErrorCopy,
  onboardStep,
} from "../../modules/slack/lib/bind-flow.js";
import {
  bindErrorCopy as telegramBindErrorCopy,
  callbackErrorCopy as telegramCallbackErrorCopy,
} from "../../modules/telegram/lib/bind-flow.js";

const BRAND = "acme";

describe("a chat bind page's search string", () => {
  it("reads the flow id from the search string", () => {
    expect(readFlowIdFromSearch("?flow=abc-123")).toBe("abc-123");
    expect(readFlowIdFromSearch("?flow=abc&x=1")).toBe("abc");
    expect(readFlowIdFromSearch("?x=1")).toBe(null);
    expect(readFlowIdFromSearch("?flow=")).toBe(null);
    expect(readFlowIdFromSearch("")).toBe(null);
  });

  it("reads the callback error from the search string", () => {
    expect(readCallbackErrorFromSearch("?error=denied")).toBe("denied");
    expect(readCallbackErrorFromSearch("?x=1")).toBe(null);
  });
});

describe("slack bind error copy", () => {
  it("maps bind mutation error codes to brand-aware copy", () => {
    expect(slackBindErrorCopy("BAD_REQUEST", BRAND).terminal).toBe(true);
    expect(slackBindErrorCopy("CONFLICT", BRAND).terminal).toBe(false);
    expect(slackBindErrorCopy("CONFLICT", BRAND).hint).toContain(
      "Pick a different agent",
    );
    expect(slackBindErrorCopy("NOT_FOUND", BRAND).terminal).toBe(false);
    expect(slackBindErrorCopy("UNPROCESSABLE_CONTENT", BRAND).terminal).toBe(
      true,
    );
    expect(slackBindErrorCopy("UNPROCESSABLE_CONTENT", BRAND).hint).toContain(
      `/${BRAND} bind`,
    );
    expect(slackBindErrorCopy("SERVICE_UNAVAILABLE", BRAND).terminal).toBe(
      false,
    );
    expect(slackBindErrorCopy(undefined, BRAND).terminal).toBe(false);
  });

  it("maps callback error codes to terminal copy that names the brand command", () => {
    for (const code of ["denied", "expired", "exchange_failed"]) {
      const copy = slackCallbackErrorCopy(code, BRAND);
      expect(copy.terminal).toBe(true);
      expect(copy.hint).toContain(`/${BRAND} bind`);
    }
  });
});

describe("telegram bind error copy", () => {
  it("maps bind mutation error codes to copy", () => {
    expect(telegramBindErrorCopy("BAD_REQUEST").terminal).toBe(true);
    expect(telegramBindErrorCopy("CONFLICT").terminal).toBe(true);
    expect(telegramBindErrorCopy("CONFLICT").hint).toContain("`/unbind`");
    expect(telegramBindErrorCopy("NOT_FOUND").terminal).toBe(false);
    expect(telegramBindErrorCopy(undefined).terminal).toBe(false);
  });

  it("maps callback error codes to terminal copy", () => {
    for (const code of ["denied", "expired", "exchange_failed"]) {
      expect(telegramCallbackErrorCopy(code).terminal).toBe(true);
    }
  });
});

describe("a page opened from a DM's Get started", () => {
  const at = (over: Partial<Parameters<typeof onboardStep>[0]>) =>
    onboardStep({
      assistantReady: false,
      sameAccount: false,
      timedOut: false,
      bind: "idle",
      bindErrorCode: undefined,
      ...over,
    });

  // TEST_SCENARIO: AC-2 — once the assistant is ready the page asks to confirm (a forwarded link must not connect the reader's assistant unasked), then says to go back to Slack, with no picker; the assistant already in the DM counts as done.
  it("confirms, binds the assistant and ends on going back to Slack", () => {
    expect(at({})).toBe("waiting");
    expect(at({ assistantReady: true })).toBe("confirm");
    expect(at({ bind: "pending" })).toBe("binding");
    expect(at({ bind: "success" })).toBe("done");
    expect(at({ bind: "error", bindErrorCode: "CONFLICT" })).toBe("done");
  });

  // TEST_SCENARIO: AC-2 — when the server proved the signed-in account is the Slack person the link was issued for, the page binds without the Connect click; a link opened by any other account, or one the server could not prove, keeps the click, and a timed-out page keeps the picker.
  it("skips the Connect click only for a proven account", () => {
    expect(at({ assistantReady: true, sameAccount: true })).toBe("auto");
    expect(at({ assistantReady: true, sameAccount: false })).toBe("confirm");
    expect(at({ sameAccount: true })).toBe("waiting");
    expect(
      at({ sameAccount: true, assistantReady: true, timedOut: true }),
    ).toBe("picker");
    expect(
      at({ sameAccount: true, assistantReady: true, bind: "pending" }),
    ).toBe("binding");
  });

  // TEST_SCENARIO: a person with no assistant in time, or a bind that failed for another reason, gets the ordinary picker on the same link.
  it("falls back to the picker", () => {
    expect(at({ timedOut: true })).toBe("picker");
    expect(at({ timedOut: true, assistantReady: true })).toBe("picker");
    expect(at({ bind: "error", bindErrorCode: "NOT_FOUND" })).toBe("picker");
  });
});
