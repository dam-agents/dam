// TEST_OVERVIEW: the sidebar's agent view goes back to All agents once the loaded agent list no longer holds its Agent, or holds it disabled, since a disabled Agent's Sessions are on its stopped machine; an enabled Agent keeps the view, and All agents has no view to end.
import { describe, expect, it } from "vitest";

import { sidebarAgentViewEnds } from "../../modules/platform/lib/sidebar-agent-view.js";

describe("an agent view", () => {
  // TEST_SCENARIO: the viewed Agent is disabled, by its owner or an editor, so the view ends.
  it("ends when its Agent is disabled", () => {
    expect(sidebarAgentViewEnds("a-1", { disabled: true })).toBe(true);
  });

  // TEST_SCENARIO: the viewed Agent left the list, deleted or no longer shared, so the view ends.
  it("ends when its Agent is gone", () => {
    expect(sidebarAgentViewEnds("a-1", null)).toBe(true);
  });

  // TEST_SCENARIO: an enabled Agent keeps its view.
  it("stays while its Agent is enabled", () => {
    expect(sidebarAgentViewEnds("a-1", { disabled: false })).toBe(false);
  });

  // TEST_SCENARIO: in All agents there is no view to end.
  it("has nothing to end in All agents", () => {
    expect(sidebarAgentViewEnds(null, null)).toBe(false);
  });
});
