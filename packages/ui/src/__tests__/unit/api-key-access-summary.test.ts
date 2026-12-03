// TEST_OVERVIEW: the line under an API key's name says what the key may do: its scopes and how many agents they reach. Scopes that share a reach are named together, so a key of scopes and one binding reads as it always did, and a key with a reach of its own for one scope names that scope apart.
import type { AccessEntry } from "api-server-api";
import { describe, expect, it } from "vitest";

import { accessSummary } from "@/modules/api-keys/lib/access-summary";

describe("the summary of what a key may do", () => {
  // TEST_SCENARIO: every scope of the key reaches the same agents: every agent, one agent, or two. The line is the scopes, then the reach, once.
  it("names the scopes and their one reach", () => {
    const key = (reach: AccessEntry["reach"]): AccessEntry[] => [
      { area: "agents", action: "read", reach },
      { area: "agents", action: "operate", reach },
    ];
    expect(accessSummary(key("all"))).toBe(
      "agents:read, agents:operate · all owned agents",
    );
    expect(accessSummary(key(["bot"]))).toBe(
      "agents:read, agents:operate · 1 agent",
    );
    expect(accessSummary(key(["bot", "other"]))).toBe(
      "agents:read, agents:operate · 2 agents",
    );
  });

  // TEST_SCENARIO: the key reads every agent and operates one. Each reach is named with its own scopes, in the order the key holds them.
  it("names each reach with its own scopes", () => {
    expect(
      accessSummary([
        { area: "agents", action: "read", reach: "all" },
        { area: "agents", action: "operate", reach: ["bot"] },
        { area: "credentials", action: "read", reach: "all" },
      ]),
    ).toBe(
      "agents:read, credentials:read · all owned agents; agents:operate · 1 agent",
    );
  });

  // TEST_SCENARIO: the key reads one agent and manages it for the schedules permission alone. The managing entry reads as its scope with that permission only, so the line never says the key manages the agent as a whole.
  it("names the permissions of an entry that gives only some", () => {
    expect(
      accessSummary([
        { area: "agents", action: "read", reach: ["bot"] },
        {
          area: "agents",
          action: "manage",
          reach: ["bot"],
          permissions: ["schedules", "skills"],
        },
      ]),
    ).toBe("agents:read, agents:manage (schedules, skills only) · 1 agent");
  });
});
