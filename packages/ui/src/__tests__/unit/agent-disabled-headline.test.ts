// TEST_OVERVIEW: the notice of a disabled Agent names who disabled it — "owner", or an Agent Editor's email — and the day, as the platform recorded them; a disable recorded without a name reads as plainly disabled.
import { describe, expect, it } from "vitest";

import { disabledHeadline } from "../../modules/agents/lib/disabled-headline.js";

describe("the disabled notice's headline", () => {
  // TEST_SCENARIO: the owner disabled the Agent, so the headline says owner and the day.
  it("names the owner and the day", () => {
    const day = new Date("2026-12-04T10:00:00Z").toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
    });
    expect(
      disabledHeadline({
        name: "helper",
        disabledBy: "owner",
        disabledAt: "2026-12-04T10:00:00Z",
      }),
    ).toBe(`helper was disabled by owner on ${day}.`);
  });

  // TEST_SCENARIO: an editor disabled the Agent; the headline names their email.
  it("names an editor by email", () => {
    expect(
      disabledHeadline({ name: "helper", disabledBy: "sam@example.com" }),
    ).toBe("helper was disabled by sam@example.com.");
  });

  // TEST_SCENARIO: a disable recorded before the platform kept a name says only that the Agent is disabled.
  it("reads plainly disabled with no name", () => {
    expect(
      disabledHeadline({ name: "helper", disabledAt: "2026-12-04T10:00:00Z" }),
    ).toBe("helper is disabled.");
  });
});
