import { describe, expect, test } from "vitest";

import {
  isFeatureOffered,
  offeredFeatures,
} from "../../modules/features/lib/visible-features.js";

/**
 * TEST_OVERVIEW: Settings offers a switch for a feature only once the install has answered and only while the install leaves the feature to each user. Experimental features lists the experimental ones and the hidden Internal features page lists the internal ones, which the install cannot pin.
 */
describe("the features Settings offers", () => {
  // TEST_SCENARIO: nothing is offered until the install has answered.
  test("offers nothing before the install answers", () => {
    expect(isFeatureOffered("hermes", undefined)).toBe(false);
    expect(offeredFeatures("experimental", undefined)).toEqual([]);
  });

  // TEST_SCENARIO: a feature the install pins on or off is hidden; one left to each user, or omitted, is offered.
  test("hides a feature the install pins", () => {
    const install = (mode?: "off" | "user" | "on") => ({
      features: mode ? { hermes: mode } : {},
    });
    expect(isFeatureOffered("hermes", install())).toBe(true);
    expect(isFeatureOffered("hermes", install("user"))).toBe(true);
    expect(isFeatureOffered("hermes", install("on"))).toBe(false);
    expect(isFeatureOffered("hermes", install("off"))).toBe(false);
  });

  // TEST_SCENARIO: the switches of dormant features are offered only when the install names `user` for them: an older api-server, still serving during a rolling deploy, omits the mode, and reading that as `user` would offer a switch on an install that never opted in.
  test("offers a dormant switch only when the install names it", () => {
    const install = (features: Record<string, "off" | "user" | "on">) => ({
      features,
    });
    expect(isFeatureOffered("slack-dm-actions", install({}))).toBe(false);
    expect(
      isFeatureOffered(
        "slack-dm-actions",
        install({ "slack-dm-actions": "off" }),
      ),
    ).toBe(false);
    expect(
      isFeatureOffered(
        "slack-dm-actions",
        install({ "slack-dm-actions": "on" }),
      ),
    ).toBe(false);
    expect(
      isFeatureOffered(
        "slack-dm-actions",
        install({ "slack-dm-actions": "user" }),
      ),
    ).toBe(true);
    /* TEST_SCENARIO: the older features keep the fallback they had. */
    expect(isFeatureOffered("hermes", install({}))).toBe(true);
  });

  // TEST_SCENARIO: an install turned every experimental feature off. Experimental features then offers nothing, so its tab hides, while the internal features stay each person's own to switch. An install that leaves the experimental feature to each person offers it.
  test("splits the switches by level", () => {
    const install = {
      features: {
        "slack-owner-requests": "off",
        "slack-dm-actions": "off",
        environments: "user",
        hermes: "user",
      },
    } as const;
    expect(offeredFeatures("experimental", install)).toEqual([]);
    expect(offeredFeatures("internal", install)).toContain("environments");
    expect(offeredFeatures("internal", install)).toContain("hermes");
    expect(
      offeredFeatures("experimental", {
        features: { "slack-owner-requests": "user", "slack-dm-actions": "off" },
      }),
    ).toEqual(["slack-owner-requests"]);
  });
});
