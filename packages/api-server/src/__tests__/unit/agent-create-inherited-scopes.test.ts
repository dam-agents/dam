// TEST_OVERVIEW: the grants a new Agent starts with that name a credential of their own are written, with that credential, before the Agent is, and the Agent's first spec names each of them only together with its credential, so its gateway is built once and never holds a Connection's own, wider credential. That holds for a Connection a child's launcher holds with a scope, for a scope the create itself names, and for every GitHub sign-in or installation, whose own credential no Agent gets. A launcher's scope wins over one the create names; any other Connection is granted as before. The platform Connection is held as the owner only by a child whose launcher holds it so.
import { platformOwnScope } from "api-server-api";
import type { GrantScope } from "api-server-api";
import { describe, expect, it, vi } from "vitest";

import { stubAgentsService } from "../helpers/agents-service-stub.js";

const OWN: GrantScope = platformOwnScope();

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
  const granted = vi.fn(
    async (
      _agentId: string,
      sel: {
        connectionIds: string[];
        scopes?: ReadonlyMap<string, GrantScope>;
      },
    ) => ({
      grantedConnectionIds: [...new Set(sel.connectionIds)],
      derivedCredentials: sel.connectionIds
        .filter((id) => sel.scopes?.has(id) || accounts.includes(id))
        .map((connectionId) => ({
          connectionId,
          key: keyOf({ connectionId }),
        })),
      heldThroughParent: null,
    }),
  );
  const stub = stubAgentsService(() => ({}), {
    grantProvisioner: {
      resolveSpecGrants: async (sel) => ({
        grantedConnectionIds: sel.connectionIds,
      }),
      defaultProviders: async () => ({ ids: [], source: "harness" as const }),
      applyAfterCreate: applied,
      grantBeforeCreate: granted,
      ungrantBeforeCreate: async () => {},
      inherited: asked,
      platformConnection: async () => "conn-platform",
      accounts: async (ids) => ids.filter((id) => accounts.includes(id)),
      providerHarnesses: async () => new Map(),
      heldBy: async () => ({ connectionIds: [], providers: [] }),
    },
  });
  const firstSpec = () => stub.persist.mock.calls[0]![0];
  return { ...stub, applied, asked, granted, firstSpec };
}

const keyOf = (g: { connectionId: string }) => `key-of-${g.connectionId}`;
const derived = (...ids: string[]) =>
  ids.map((connectionId) => ({ connectionId, key: keyOf({ connectionId }) }));

const child = {
  name: "helper",
  image: "example.com/agent:latest",
  parentAgentId: "parent-1",
  connectionIds: ["conn-platform", "conn-slack"],
};

describe("a child of an Agent with a scoped grant", () => {
  // TEST_SCENARIO: the launcher holds the platform Connection with its own scope. The child's grants are written with the launcher's scope before the child is, its first spec names both Connections with that key for the platform one, and the grants written once the child exists carry the same scope.
  it("is created with the scoped grant's own credential, and holds it with the same scope", async () => {
    const { agents, applied, asked, granted, firstSpec } = launcherHolding(
      new Map([["conn-platform", OWN]]),
    );
    await agents.create(child);

    expect(asked).toHaveBeenCalledWith("parent-1", [
      "conn-platform",
      "conn-slack",
    ]);
    expect(granted).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        connectionIds: ["conn-platform", "conn-slack"],
        scopes: new Map([["conn-platform", OWN]]),
      }),
    );
    expect(firstSpec().grantedConnectionIds).toEqual([
      "conn-platform",
      "conn-slack",
    ]);
    expect(firstSpec().derivedCredentials).toEqual(derived("conn-platform"));
    expect(applied).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        connectionIds: ["conn-platform", "conn-slack"],
        scopes: new Map([["conn-platform", OWN]]),
      }),
    );
  });

  // TEST_SCENARIO: the launcher holds the platform Connection as its owner, with no scope, as the assistant's own Agent does, and nothing tells the create a scope for it. Owner access never passes to a child: the child's first spec names the platform Connection only with the child's own key, so its gateway never mounts the owner's key, and the grant written once the child exists carries the child's own scope. No grant is named as held with the owner's access.
  it("acts as itself when its launcher acts as its owner", async () => {
    const { agents, applied, firstSpec } = launcherHolding(new Map());
    await agents.create(child);

    expect(firstSpec().grantedConnectionIds).toEqual([
      "conn-platform",
      "conn-slack",
    ]);
    expect(firstSpec().derivedCredentials).toEqual(derived("conn-platform"));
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

  // TEST_SCENARIO: a create names a GitHub sign-in among the new Agent's Connections, with no scope. Its grant and token are written before the Agent is, and the first spec names the sign-in only with that token, never with the sign-in's own Secret, beside the platform Connection every new Agent gets as itself.
  it("names a GitHub account in the first spec only with its own token", async () => {
    const { agents, applied, granted, firstSpec } = launcherHolding(new Map(), [
      "conn-signin",
    ]);
    await agents.create({
      name: "coder",
      image: "example.com/agent:latest",
      connectionIds: ["conn-signin", "conn-slack"],
    });
    expect(granted).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        connectionIds: ["conn-signin", "conn-slack", "conn-platform"],
      }),
    );
    expect(firstSpec().grantedConnectionIds).toEqual([
      "conn-signin",
      "conn-slack",
      "conn-platform",
    ]);
    expect(firstSpec().derivedCredentials).toEqual(
      derived("conn-signin", "conn-platform"),
    );
    expect(applied).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        connectionIds: ["conn-signin", "conn-slack", "conn-platform"],
      }),
    );
  });

  // TEST_SCENARIO: a create names the scope the new Agent holds a Connection with, as a starter kit's setup does. The grant is written with that scope before the Agent is. For a child, a scope its launcher holds the Connection with wins over the one the create names, so the child gets no more than its launcher.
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
    expect(fresh.granted).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        scopes: new Map<string, GrantScope>([
          ["conn-signin", REPO],
          ["conn-platform", OWN],
        ]),
      }),
    );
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
        "conn-platform": platformOwnScope(),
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
