// TEST_OVERVIEW: the API keys page says whom each key acts as and what it holds: a person's key counts its permissions, a key made for an agent counts them on the agent and on its sub-agents, and the key the platform issues to an agent says it holds everything an agent may do, with no count.
import { describe, expect, it } from "vitest";

import { keyHolds } from "../../modules/api-keys/lib/key-holds.js";

describe("what a key holds, on the API keys page", () => {
  // TEST_SCENARIO: Ada's own key with one permission; a key for triage with two on it and none on its sub-agents; triage's platform key, marked as holding its roles.
  it("counts a key's lists, and names the platform's key as everything", () => {
    expect(keyHolds({ scopes: ["agents:read"] }, null)).toBe(
      "Acts as you · 1 permission",
    );
    expect(
      keyHolds(
        { scopes: ["agents:read", "schedules:manage"], subAgentScopes: [] },
        "triage",
      ),
    ).toBe(
      "Acts as triage · 2 permissions on it · 0 permissions on its sub-agents",
    );
    expect(
      keyHolds(
        { scopes: ["agents:read"], subAgentScopes: [], holdsRoles: true },
        "triage",
      ),
    ).toBe(
      "Acts as triage · everything an agent may do, on it and its sub-agents",
    );
  });
});
