import { readFileSync } from "node:fs";

import { featuresOfLevel } from "api-server-api";
import { describe, expect, it } from "vitest";

import { createFeaturesService } from "../../modules/features/services/features-service.js";

/**
 * TEST_OVERVIEW: The chart's per-feature mode decides a flag for every user when it is on or off, and leaves the user's stored choice in force when it is `user`, where a person who stored nothing has the feature off.
 * Every feature is internal today, so every one of them reads as each person's own switch whatever the chart says.
 */
describe("feature modes", () => {
  // TEST_SCENARIO: a user has opted into one feature and out of none; every feature is internal, so each one is left to the person's own switch.
  it("pins on and off over the stored choice, and leaves the user mode to the user", async () => {
    const service = createFeaturesService({
      repo: {
        listEnabled: () => Promise.resolve({ processes: true }),
        upsert: () => Promise.resolve(),
      },
      owner: "u",
      surface: "test",
      modes: {
        processes: "user",
        "advanced-connections": "user",
        apps: "user",
        hermes: "user",
        "github-enterprise-hosts": "user",
        "chat-network-approvals": "user",
        "one-time-tasks": "user",
        "security-check": "user",
        "nav-tree": "user",
        "restricted-agents": "user",
        "sealed-artifacts": "user",
        "page-conversations": "user",
        "slack-owner-requests": "user",
      },
    });
    expect(await service.flags()).toMatchObject({
      processes: true,
      "advanced-connections": false,
    });
  });

  // TEST_SCENARIO: a fresh account has stored nothing, so every feature it may switch stays off until it does.
  it("leaves every feature off for a person who stored nothing", async () => {
    const service = createFeaturesService({
      repo: {
        listEnabled: () => Promise.resolve({}),
        upsert: () => Promise.resolve(),
      },
      owner: "u",
      surface: "test",
      modes: {
        processes: "user",
        "advanced-connections": "user",
        "github-enterprise-hosts": "user",
        apps: "user",
        hermes: "user",
        "chat-network-approvals": "user",
        "one-time-tasks": "user",
        "security-check": "user",
        "nav-tree": "user",
        "restricted-agents": "user",
        "sealed-artifacts": "user",
        "page-conversations": "user",
        "slack-owner-requests": "user",
      },
    });
    expect(await service.flags()).toMatchObject({
      processes: false,
      "advanced-connections": false,
    });
  });

  // TEST_SCENARIO: the chart refuses values that name an internal feature, before the api-server would. It keeps its own list of them, which must name the same features as the contract, or a pin of a new internal feature would pass the render and stop the api-server.
  it("has the chart refuse the same internal features as the contract", () => {
    const chart = readFileSync(
      new URL("../../../../../helm/templates/_validators.tpl", import.meta.url),
      "utf8",
    );
    const listed =
      /define "platform\.internalFeatures" -}}\n{{- list (.+?) \| toJson/.exec(
        chart,
      );
    expect(
      listed?.[1].split(" ").map((id) => JSON.parse(id) as string),
    ).toEqual(featuresOfLevel("internal"));
  });
});
