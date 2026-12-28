// TEST_OVERVIEW: the Artifacts page's agent filter groups the agents that published something listed, the person's own apart from the ones shared with them.
import { expect, it } from "vitest";

import { agentFilterGroups } from "../../modules/artifacts/lib/agent-filter.js";

// TEST_SCENARIO: two own agents, one of which published nothing, and one shared agent that did.
it("groups own and shared publishers, and leaves out agents with nothing", () => {
  expect(
    agentFilterGroups(
      [{ agentId: "a" }, { agentId: "s" }, { agentId: null }],
      [
        { id: "a", name: "atlas" },
        { id: "b", name: "bare" },
      ],
      [{ id: "s", name: "triage" }],
    ),
  ).toEqual([
    { label: "My agents", agents: [{ id: "a", name: "atlas" }] },
    { label: "Shared with me", agents: [{ id: "s", name: "triage" }] },
  ]);
});
