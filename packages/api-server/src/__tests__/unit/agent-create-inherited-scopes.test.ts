// TEST_OVERVIEW: a child an Agent launches (a sub-agent, an Environment) holds the Connections it takes from its launcher with the launcher's scopes. A Connection the launcher holds with a scope of its own is left out of the child's first spec and granted after the child exists, with that scope, so the child never holds the Connection's own, wider credential; a Connection the launcher holds with no scope is granted as before, and the platform Connection is held as the owner only by a child whose launcher holds it so.
import type { GrantScope } from "api-server-api";
import { describe, expect, it, vi } from "vitest";

import { stubAgentsService } from "../helpers/agents-service-stub.js";

const OWN: GrantScope = { kind: "platform", reach: "own" };

function launcherHolding(scopes: Map<string, GrantScope>) {
  const applied = vi.fn(async (_agentId: string, _sel: object) => {});
  const asked = vi.fn(async (_parent: string, ids: readonly string[]) => ({
    scopes: new Map(
      ids.flatMap((id) => {
        const scope = scopes.get(id);
        return scope ? [[id, scope] as const] : [];
      }),
    ),
    asOwner: ids.filter((id) => !scopes.has(id)),
  }));
  const stub = stubAgentsService(() => ({}), {
    grantProvisioner: {
      resolveSpecGrants: async (sel) => ({
        grantedConnectionIds: sel.connectionIds,
      }),
      defaultProviders: async () => ({ ids: [], source: "harness" as const }),
      applyAfterCreate: applied,
      inherited: asked,
      platformConnection: async () => "conn-platform",
      providerHarnesses: async () => new Map(),
    },
  });
  return { ...stub, applied, asked };
}

const child = {
  name: "helper",
  image: "example.com/agent:latest",
  linkFrom: "parent-1",
  inheritance: {
    parentAgentId: "parent-1",
    connectionsFrom: "parent" as const,
    egressFrom: "parent" as const,
  },
  connectionIds: ["conn-platform", "conn-slack"],
};

describe("a child of an Agent with a scoped grant", () => {
  // TEST_SCENARIO: the launcher holds the platform Connection with its own scope. The child's first spec names only the Connection without a scope, and the grants written once the child exists carry the launcher's scope for the platform Connection.
  it("is created without the scoped grant, then holds it with the same scope", async () => {
    const { agents, persist, applied, asked } = launcherHolding(
      new Map([["conn-platform", OWN]]),
    );
    await agents.create(child);

    expect(asked).toHaveBeenCalledWith("parent-1", [
      "conn-platform",
      "conn-slack",
    ]);
    expect(persist.mock.calls[0]![0].grantedConnectionIds).toEqual([
      "conn-slack",
    ]);
    expect(applied).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        connectionIds: ["conn-platform", "conn-slack"],
        scopes: new Map([["conn-platform", OWN]]),
      }),
    );
  });

  // TEST_SCENARIO: a launcher with no scoped grant holds the platform Connection as its owner and passes its Connections on as before: the child's first spec names them all, no scope is written, and the grants name the platform Connection as held with the owner's access, so the child is not narrowed below its launcher.
  it("takes every grant at once, as its launcher holds it, when the launcher has no scope", async () => {
    const { agents, persist, applied } = launcherHolding(new Map());
    await agents.create(child);

    expect(persist.mock.calls[0]![0].grantedConnectionIds).toEqual([
      "conn-platform",
      "conn-slack",
    ]);
    const sel = applied.mock.calls[0]![1] as { asOwner: Set<string> };
    expect(sel).not.toHaveProperty("scopes");
    expect([...sel.asOwner]).toContain("conn-platform");
  });
});
