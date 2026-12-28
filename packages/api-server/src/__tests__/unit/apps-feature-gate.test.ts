// TEST_OVERVIEW: Making a new App waits for the Apps feature, on for the install or turned on by its owner; with the feature off, a create is refused as forbidden, with a message that says where the owner turns it on, and the Apps service is never asked. Everything else on the Apps that exist, by their owner or their owning Agent, goes through with the feature off, so turning it off strands none of them. The feature is read at each create, so turning it on lets the next create through.
import { describe, expect, it, vi } from "vitest";
import type { AgentEnvironmentView } from "api-server-api";
import { appsGatedByFeature } from "../../modules/environments/services/apps-feature-gate.js";
import type { EnvironmentsServiceImpl } from "../../modules/environments/services/environments-service.js";
import type { Principal } from "api-server-api";

const BY: Principal = {
  kind: "user",
  id: "alice",
  verifiedEmail: null,
  operator: false,
};

const view = { id: "agent-env1", name: "pr-1" } as AgentEnvironmentView;

function apps() {
  return {
    create: vi.fn(async () => view),
    ofAgent: vi.fn(async () => [view]),
    sharedWith: vi.fn(async () => []),
    update: vi.fn(async () => view),
    wake: vi.fn(async () => {}),
    list: vi.fn(async () => []),
    listAll: vi.fn(async () => []),
    agentMembers: vi.fn(async () => ({ emails: [], agents: [] })),
    setAgentMembers: vi.fn(async () => ({ emails: [], agents: [] })),
    setMembers: vi.fn(),
    lookupAgent: vi.fn(async () => ({ found: false as const })),
    panelTarget: vi.fn(async () => ({ url: null })),
    setAwake: vi.fn(),
    delete: vi.fn(async () => {}),
    remove: vi.fn(async () => {}),
  } satisfies EnvironmentsServiceImpl;
}

const input = { name: "pr-1", endpoints: [{ name: "app", port: 80 }] };

describe("the Apps feature gate", () => {
  // TEST_SCENARIO: the owner has not turned the Apps feature on, and an Agent asks for a new App. The create is refused as forbidden before the Apps service is asked, and the message says the owner turns the feature on in Settings.
  it("refuses a create while the feature is off", async () => {
    const inner = apps();
    const gated = appsGatedByFeature(inner, async () => false);

    const made = gated.create("agent-dev", input, BY);

    await expect(made).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(made).rejects.toThrow(/turns on the Apps feature in Settings/);
    expect(inner.create).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the feature is read at each create, so the create after the owner turns it on reaches the Apps service with the same owning Agent and input, and its answer comes back unchanged.
  it("lets a create through once the feature is on", async () => {
    const inner = apps();
    let on = false;
    const gated = appsGatedByFeature(inner, async () => on);

    await expect(gated.create("agent-dev", input, BY)).rejects.toThrow();
    on = true;

    expect(await gated.create("agent-dev", input, BY)).toBe(view);
    expect(inner.create).toHaveBeenCalledWith("agent-dev", input, BY);
  });

  // TEST_SCENARIO: with the feature off, the Apps that exist still work: their Agent lists, changes, wakes and deletes them, and the feature is never read for those.
  it("passes everything but a create through with the feature off", async () => {
    const inner = apps();
    const featureOn = vi.fn(async () => false);
    const gated = appsGatedByFeature(inner, featureOn);

    expect(await gated.ofAgent("agent-dev")).toEqual([view]);
    expect(await gated.update("agent-env1", { expiresAt: "never" })).toBe(view);
    await gated.wake("agent-env1");
    await gated.delete("agent-env1", BY);

    expect(inner.update).toHaveBeenCalledWith("agent-env1", {
      expiresAt: "never",
    });
    expect(inner.wake).toHaveBeenCalledWith("agent-env1");
    expect(inner.delete).toHaveBeenCalledWith("agent-env1", BY);
    expect(featureOn).not.toHaveBeenCalled();
  });
});
