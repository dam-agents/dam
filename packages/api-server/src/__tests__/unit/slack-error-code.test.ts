import { describe, expect, it } from "vitest";
import { slackErrorCode } from "../../modules/channels/infrastructure/slack-error-code.js";

/**
 * TEST_OVERVIEW: What a Slack failure leaves for a log line: the code Slack
 * names a refusal with, when it carries one in the shape Slack mints, and
 * nothing of the text beside it.
 */

describe("slackErrorCode", () => {
  it("names a code Slack mints", () => {
    expect(slackErrorCode({ data: { error: "channel_not_found" } })).toBe(
      "channel_not_found",
    );
  });

  // TEST_SCENARIO: the failure holds Slack's own sentence, or a value that is not shaped like a code at all, so no log line can carry it.
  it("drops a value that is not a code", () => {
    expect(
      slackErrorCode({
        data: { error: "An API error occurred: provider-marker" },
      }),
    ).toBeUndefined();
    expect(
      slackErrorCode({ data: { error: "provider-marker" } }),
    ).toBeUndefined();
    expect(slackErrorCode(new Error("provider-marker"))).toBeUndefined();
    expect(slackErrorCode(null)).toBeUndefined();
  });
});
