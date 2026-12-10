// TEST_OVERVIEW: the parent an access decision reads for an Agent: a sub-agent's is its stored one, an Environment's is the Agent it belongs to, and any other Agent has none; the parent comes with its owner and its Editor List, and one that is gone comes with no owner, so the resource builder refuses it.
import { describe, expect, it } from "vitest";

import { parentFactsReader } from "../../modules/agents/services/parent-facts.js";

const reader = (stored: Record<string, string>, live: Record<string, string>) =>
  parentFactsReader({
    parents: { parentOf: async (id) => stored[id] ?? null },
    repo: {
      get: async (id) =>
        live[id] === undefined ? null : ({ id, owner: live[id] } as never),
    },
    editors: {
      list: async (id) => (id === "builder" ? ["ben@example.test"] : []),
    },
  });

describe("the parent of an Agent", () => {
  // TEST_SCENARIO: tester's stored parent is builder, with builder's owner and editors.
  it("is a sub-agent's stored parent", async () => {
    const read = reader({ tester: "builder" }, { builder: "ada" });
    expect(await read({ id: "tester", spec: {} })).toEqual({
      id: "builder",
      owner: "ada",
      editors: ["ben@example.test"],
    });
  });

  // TEST_SCENARIO: an Environment has no stored parent; the Agent it belongs to is its parent.
  it("is the Agent an Environment belongs to", async () => {
    const read = reader({}, { builder: "ada" });
    expect(
      await read({ id: "env-pr-1", spec: { environmentOf: "builder" } }),
    ).toEqual({ id: "builder", owner: "ada", editors: ["ben@example.test"] });
  });

  // TEST_SCENARIO: an Agent its account holds has no parent.
  it("is none for any other Agent", async () => {
    const read = reader({}, { builder: "ada" });
    expect(await read({ id: "builder", spec: {} })).toBeNull();
  });

  // TEST_SCENARIO: a parent that is gone comes back with no owner and no editors, so the one resource builder makes nobody a parent from it.
  it("that is gone has no owner", async () => {
    const read = reader({ tester: "builder" }, {});
    expect(await read({ id: "tester", spec: {} })).toEqual({
      id: "builder",
      owner: undefined,
      editors: [],
    });
  });
});
