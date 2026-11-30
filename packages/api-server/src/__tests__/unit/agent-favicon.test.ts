import { describe, expect, it } from "vitest";

import { createAgentFavicon } from "../../modules/artifact-library/infrastructure/agent-favicon.js";

const AGENTS = {
  lens: { name: "Bee", spec: { avatar: "lens" } },
  leftover: { name: "Scout", spec: { avatar: "image:" + "a".repeat(64) } },
  hashed: { name: "Scout", spec: {} },
} as const;

describe("agent favicon", () => {
  // TEST_SCENARIO: A chosen character becomes an inline SVG, and so does a value no character names, which falls back to the character picked from the Agent's owner and name; an Agent that is gone, or belongs to someone else, gives no icon so the page keeps the brand icon.
  it("inlines the avatar and gives nothing for a missing Agent", async () => {
    const favicon = createAgentFavicon({
      getAgent: (id, owner) =>
        Promise.resolve(
          owner !== "o1" ? null : (AGENTS[id as keyof typeof AGENTS] ?? null),
        ),
    });
    expect(await favicon("lens", "o1")).toMatch(
      /^data:image\/svg\+xml,%3Csvg%20xmlns/,
    );
    expect(await favicon("leftover", "o1")).toBe(await favicon("hashed", "o1"));
    expect(await favicon("gone", "o1")).toBeNull();
    expect(await favicon("lens", "o2")).toBeNull();
  });
});
