// TEST_OVERVIEW: the token commands print what a key may do. A key whose entries share one reach, as every key a person makes does, prints as its scopes and one set of agents, as before; a key whose entries differ in reach prints scope by scope.
import type { AccessEntry } from "api-server-api";
import { describe, expect, it } from "vitest";

import {
  accessColumns,
  accessLines,
} from "../modules/auth/domain/key-access.js";

describe("what a key may do, in print", () => {
  // TEST_SCENARIO: every entry of the key reaches the same agents. The list line and the create summary read as they did for a key of scopes and one binding.
  it("reads as scopes and one set of agents when the entries share a reach", () => {
    const access: AccessEntry[] = [
      { area: "agents", action: "read", reach: ["bot"] },
      { area: "agents", action: "operate", reach: ["bot"] },
    ];
    expect(accessColumns(access)).toBe(
      "[agents:read,agents:operate]\tagents=bot",
    );
    expect(accessLines(access)).toEqual([
      "scopes: agents:read, agents:operate",
      "agents: bot",
    ]);
    expect(
      accessColumns([{ area: "agents", action: "manage", reach: "all" }]),
    ).toBe("[agents:manage]\tagents=*");
  });

  // TEST_SCENARIO: the entries reach different agents. Each scope is printed with its own agents.
  it("reads scope by scope when the entries differ in reach", () => {
    const access: AccessEntry[] = [
      { area: "agents", action: "read", reach: "all" },
      { area: "agents", action: "operate", reach: ["bot", "other"] },
    ];
    expect(accessColumns(access)).toBe(
      "[agents:read=* agents:operate=bot,other]\tagents=per-scope",
    );
    expect(accessLines(access)).toEqual([
      "agents:read: all owned agents",
      "agents:operate: bot, other",
    ]);
  });

  // TEST_SCENARIO: one entry of the key names Agent Permissions. It is printed with them, as one word, so it does not read as managing the agent whole and a list line still splits on spaces and commas.
  it("names the Agent Permissions of an entry that holds only those", () => {
    const access: AccessEntry[] = [
      { area: "agents", action: "read", reach: ["bot"] },
      {
        area: "agents",
        action: "manage",
        reach: ["bot"],
        permissions: ["schedules", "skills"],
      },
    ];
    expect(accessColumns(access)).toBe(
      "[agents:read,agents:manage[schedules+skills]]\tagents=bot",
    );
    expect(accessLines(access)).toEqual([
      "scopes: agents:read, agents:manage[schedules+skills]",
      "agents: bot",
    ]);
  });
});
