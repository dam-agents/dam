// TEST_OVERVIEW: the grants a new Agent starts with that name a credential of their own are written after the Agent exists, never in its first spec, so it never holds a Connection's own, wider credential. That holds for a Connection a child's launcher holds with a scope, for a scope the create itself names, and for every GitHub sign-in or installation, whose own credential no Agent gets. A launcher's scope wins over one the create names; any other Connection is granted as before. The platform Connection is held as the owner only by a child whose launcher holds it so.
import type { GrantScope } from "api-server-api";
import { describe, expect, it, vi } from "vitest";

import { stubAgentsService } from "../helpers/agents-service-stub.js";

const OWN: GrantScope = { kind: "platform", reach: "own" };

function launcherHolding(
  scopes: Map<string, GrantScope>,
  accounts: string[] = [],
) {
  const applied = vi.fn(async (_agentId: string, _sel: object) => {});
  const asked = vi.fn(
    async (_parent: string, ids: readonly string[]) =>
      new Map(
        ids.flatMap((id) => {
          const scope = scopes.get(id);
          return scope ? [[id, scope] as const] : [];
        }),
      ),
  );
  const stub = stubAgentsService(() => ({}), {
    grantProvisioner: {
      resolveSpecGrants: async (sel) => ({
        grantedConnectionIds: sel.connectionIds,
      }),
      defaultProviders: async () => ({ ids: [], source: "harness" as const }),
      applyAfterCreate: applied,
      inherited: asked,
      platformConnection: async () => "conn-platform",
      accounts: async (ids) => ids.filter((id) => accounts.includes(id)),
      providerHarnesses: async () => new Map(),
      heldBy: async () => ({ connectionIds: [], providers: [] }),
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

  // TEST_SCENARIO: the launcher holds the platform Connection as its owner, with no scope, as the assistant's own Agent does, and nothing tells the create a scope for it. Owner access never passes to a child: the child's first spec leaves the platform Connection out, so its gateway never mounts the owner's key, and the grant written once the child exists carries the child's own scope. No grant is named as held with the owner's access.
  it("acts as itself when its launcher acts as its owner", async () => {
    const { agents, persist, applied } = launcherHolding(new Map());
    await agents.create(child);

    expect(persist.mock.calls[0]![0].grantedConnectionIds).toEqual([
      "conn-slack",
    ]);
    const sel = applied.mock.calls[0]![1] as {
      scopes: Map<string, GrantScope>;
    };
    expect(sel.scopes).toEqual(new Map([["conn-platform", OWN]]));
    expect(sel).not.toHaveProperty("asOwner");
  });

  // TEST_SCENARIO: a create that carries the assistant's own mark for owner access also names a launcher. Only an Agent with no launcher is the assistant's, so the mark is ignored and the child acts as itself.
  it("ignores a request for owner access on a child", async () => {
    const { agents, applied } = launcherHolding(new Map());
    await agents.create({ ...child, platformAsOwner: true });

    const sel = applied.mock.calls[0]![1] as {
      scopes: Map<string, GrantScope>;
    };
    expect(sel.scopes).toEqual(new Map([["conn-platform", OWN]]));
    expect(sel).not.toHaveProperty("asOwner");
  });

  // TEST_SCENARIO: a create names a GitHub sign-in among the new Agent's Connections, with no scope. The sign-in is left out of the first spec, where the gateway would mount the sign-in's own Secret, and is granted once the Agent exists, when its grant names a token of its own, with the platform Connection every new Agent gets as itself.
  it("leaves a GitHub account out of the first spec of any new agent", async () => {
    const { agents, persist, applied } = launcherHolding(new Map(), [
      "conn-signin",
    ]);
    await agents.create({
      name: "coder",
      image: "example.com/agent:latest",
      connectionIds: ["conn-signin", "conn-slack"],
    });
    expect(persist.mock.calls[0]![0].grantedConnectionIds).toEqual([
      "conn-slack",
    ]);
    expect(applied).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        connectionIds: ["conn-signin", "conn-slack", "conn-platform"],
      }),
    );
  });

  // TEST_SCENARIO: a create names the scope the new Agent holds a Connection with, as a starter kit's setup does. The grant is written after the Agent exists, with that scope. For a child, a scope its launcher holds the Connection with wins over the one the create names, so the child gets no more than its launcher.
  it("grants a connection with the scope a create names, unless the launcher's says less", async () => {
    const REPO: GrantScope = {
      kind: "github-sign-in",
      scope: { targetId: 42, repositoryIds: [7] },
    };
    const fresh = launcherHolding(new Map());
    await fresh.agents.create({
      name: "coder",
      image: "example.com/agent:latest",
      connectionIds: ["conn-signin"],
      connectionScopes: { "conn-signin": REPO, "conn-other": OWN },
    });
    expect(
      fresh.persist.mock.calls[0]![0].grantedConnectionIds,
    ).toBeUndefined();
    expect(fresh.applied.mock.calls[0]![1]).toMatchObject({
      scopes: new Map<string, GrantScope>([
        ["conn-signin", REPO],
        ["conn-platform", OWN],
      ]),
    });

    const under = launcherHolding(new Map([["conn-platform", OWN]]));
    await under.agents.create({
      ...child,
      connectionScopes: {
        "conn-platform": { kind: "platform", reach: "own" },
        "conn-slack": REPO,
      },
    });
    expect(under.applied.mock.calls[0]![1]).toMatchObject({
      scopes: new Map<string, GrantScope>([
        ["conn-slack", REPO],
        ["conn-platform", OWN],
      ]),
    });
  });
});
