// TEST_OVERVIEW: an agent made without a starter kit is named general-agent,
// TEST_OVERVIEW: then general-agent-2, general-agent-3, ..., counting on from
// TEST_OVERVIEW: the highest number the user already has, compared case-insensitively,
// TEST_OVERVIEW: so its name says it is not from a kit.
import { describe, expect, test } from "vitest";

import { nextAgentName } from "../../modules/agents/lib/sandbox-name.js";

describe("nextAgentName", () => {
  test("names the first agent general-agent", () => {
    expect(nextAgentName([])).toBe("general-agent");
    expect(nextAgentName(["curvebender", "Dammy"])).toBe("general-agent");
  });

  // TEST_SCENARIO: the user already has general agents, in another case and with stray spaces; the next one counts on from the highest number.
  test("counts on from the general agents the user already has", () => {
    expect(nextAgentName(["general-agent"])).toBe("general-agent-2");
    expect(nextAgentName([" General-Agent ", "general-agent-4"])).toBe(
      "general-agent-5",
    );
  });

  test("ignores a renamed agent that only starts with the prefix", () => {
    expect(nextAgentName(["general-agent-notes"])).toBe("general-agent");
  });
});
