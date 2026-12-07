// TEST_OVERVIEW: a call made with an Agent key gives an Agent only the Connections the key's own Agent holds. A parent that holds a Connection gives it to its sub-agent; one it does not hold is refused and nothing is written, by a set and by a change, for a sub-agent and for the Agent itself. The same holds one level down: what the sub-agent's own sub-agent takes from it through the mirror is checked against the key's Agent too. A revoke and a Connection the Agent already holds are not limited, and a person or an owner key gives any Connection the owner has.
import { describe, expect, it, vi } from "vitest";
import type { Connection } from "api-server-api";
import { buildCatalog } from "../../modules/connections/domain/catalog.js";
import { createConnectionsService } from "../../modules/connections/services/connections-service.js";
import {
  fakeMcpToolLister,
  noConnectionsParent,
} from "../helpers/connections-service.js";

type ConnectionsDeps = Parameters<typeof createConnectionsService>[0];

const OWNER = "owner-1";
const NOT_HELD =
  "An agent's key gives an agent only the connections its own agent holds.";

function unused<T extends object>(fields: Partial<T> = {}): T {
  return new Proxy(fields, {
    get(target, key) {
      if (key in target) return Reflect.get(target, key);
      throw new Error(`Unexpected dependency: ${String(key)}`);
    },
  }) as T;
}

function connection(id: string, templateId: string): Connection {
  const template = buildCatalog().find((t) => t.id === templateId);
  if (!template) throw new Error(`${templateId} missing from catalog`);
  return {
    id,
    ownerId: OWNER,
    templateId,
    name: id,
    inputs: {},
    auth: { kind: "none" },
    contributions: [...template.contributions],
  };
}

const ROWS = [connection("slack", "slack"), connection("linear", "slack")];

/* UNIT_BOUNDARY_DESCRIPTION: one owner's Connections and grants, and two ways to call the service over them: as the owner, and with the key of the Agent `parent`. The Agent `its-sub-agent` mirrors the Connections of `sub-agent`. */
function setup() {
  const byId = new Map(ROWS.map((c) => [c.id, c]));
  const grants = new Map<string, Set<string>>();
  const held = (agentId: string) => {
    let set = grants.get(agentId);
    if (!set) grants.set(agentId, (set = new Set()));
    return set;
  };
  const service = (actingAgent?: string) =>
    createConnectionsService({
      parentOf: noConnectionsParent,
      mirroredChildren: async (agentId) =>
        agentId === "sub-agent" ? ["its-sub-agent"] : [],
      ...(actingAgent !== undefined ? { actingAgent } : {}),
      mcpToolLister: fakeMcpToolLister(),
      harnesses: { default: "claude-code", harnesses: [] },
      isOwnedAgent: async () => true,
      ownerId: OWNER,
      repo: unused<ConnectionsDeps["repo"]>({
        listByOwner: async () => ROWS,
        get: async (id) => byId.get(id) ?? null,
        listAgentGrants: async (agentId) =>
          [...held(agentId)].map((connectionId) => ({
            connectionId,
            grantedAt: new Date(0),
            preferred: false,
            toolAccess: null,
            scope: null,
            derivedKey: null,
          })),
        grant: async (connectionId, agentId) => {
          held(agentId).add(connectionId);
        },
        revoke: async (connectionId, agentId) => {
          held(agentId).delete(connectionId);
        },
      }),
      templates: unused(),
      secretStore: unused(),
      fanOut: {
        apply: vi.fn(async () => {}),
        project: vi.fn(async () => {}),
        publish: vi.fn(async () => {}),
      },
      oauthFlow: unused(),
      oauthEngine: unused(),
      githubAppEngine: unused(),
      s3CredentialProbe: unused(),
      providerBalance: unused(),
      providerModelCatalog: unused(),
      credentialProbe: unused(),
      providerKeyProbe: unused(),
      oauthCallbackUrl: "https://example.com/callback",
      brandName: "Test",
      connectionLock: (_key, fn) => fn(),
      resolveKbShare: async () => null,
    });
  return { asOwner: service(), asParent: service("parent"), held };
}

describe("what an agent's key gives another agent", () => {
  // TEST_SCENARIO: the parent holds slack. Its key gives slack to its sub-agent, by a set and by a change.
  it("gives a connection its own agent holds", async () => {
    const { asOwner, asParent, held } = setup();
    await asOwner.setAgentConnections("parent", ["slack"]);

    await asParent.setAgentConnections("sub-agent", ["slack"]);
    await asParent.updateAgentConnections("other-sub-agent", {
      grant: ["slack"],
      revoke: [],
    });

    expect([...held("sub-agent")]).toEqual(["slack"]);
    expect([...held("other-sub-agent")]).toEqual(["slack"]);
  });

  // TEST_SCENARIO: the owner has linear, and the parent does not hold it. The parent's key is refused giving it to its sub-agent, by a set and by a change, also beside a Connection it does hold, and the sub-agent's Connections stay as they were.
  it("refuses a connection its own agent does not hold", async () => {
    const { asOwner, asParent, held } = setup();
    await asOwner.setAgentConnections("parent", ["slack"]);

    await expect(
      asParent.setAgentConnections("sub-agent", ["slack", "linear"]),
    ).rejects.toMatchObject({ code: "FORBIDDEN", message: NOT_HELD });
    await expect(
      asParent.updateAgentConnections("sub-agent", {
        grant: ["linear"],
        revoke: [],
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", message: NOT_HELD });

    expect([...held("sub-agent")]).toEqual([]);
  });

  // TEST_SCENARIO: an Agent's key with the scope on its own Agent cannot add a Connection to that Agent either: it holds only what it was given.
  it("refuses to give its own agent a connection it does not hold", async () => {
    const { asOwner, asParent, held } = setup();
    await asOwner.setAgentConnections("parent", ["slack"]);

    await expect(
      asParent.updateAgentConnections("parent", {
        grant: ["linear"],
        revoke: [],
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN", message: NOT_HELD });

    expect([...held("parent")]).toEqual(["slack"]);
  });

  // TEST_SCENARIO: the owner gave the sub-agent linear, which the parent does not hold. The parent's key keeps it in a set and takes it away with a revoke: what an Agent already holds is not something the key gives.
  it("leaves alone, and revokes, a connection the agent already holds", async () => {
    const { asOwner, asParent, held } = setup();
    await asOwner.setAgentConnections("parent", ["slack"]);
    await asOwner.setAgentConnections("sub-agent", ["linear"]);

    await asParent.setAgentConnections("sub-agent", ["linear", "slack"]);
    expect([...held("sub-agent")].sort()).toEqual(["linear", "slack"]);

    await asParent.updateAgentConnections("sub-agent", {
      grant: [],
      revoke: ["linear"],
    });
    expect([...held("sub-agent")]).toEqual(["slack"]);
  });

  // TEST_SCENARIO: the parent holds slack and gives it to its sub-agent, whose own sub-agent mirrors it. The mirror passes slack on, because the parent holds it.
  it("lets the mirror pass on what its own agent holds", async () => {
    const { asOwner, asParent, held } = setup();
    await asOwner.setAgentConnections("parent", ["slack"]);

    await asParent.setAgentConnections("sub-agent", ["slack"]);

    expect([...held("its-sub-agent")]).toEqual(["slack"]);
  });

  // TEST_SCENARIO: the sub-agent holds linear, which the parent does not, and its own sub-agent has not taken it yet. The parent's key gives the sub-agent slack. The mirror would now write linear one level down during the parent's call; it is refused there, so the call gives nobody a Connection the parent does not hold.
  it("stops the mirror from passing on what its own agent does not hold", async () => {
    const { asOwner, asParent, held } = setup();
    await asOwner.setAgentConnections("parent", ["slack"]);
    held("sub-agent").add("linear");

    await asParent.updateAgentConnections("sub-agent", {
      grant: ["slack"],
      revoke: [],
    });

    expect([...held("sub-agent")].sort()).toEqual(["linear", "slack"]);
    expect([...held("its-sub-agent")]).toEqual([]);
  });

  // TEST_SCENARIO: the owner, signed in or with an owner key, gives an Agent any Connection the owner has.
  it("does not limit the owner", async () => {
    const { asOwner, held } = setup();
    await asOwner.setAgentConnections("sub-agent", ["linear"]);
    expect([...held("sub-agent")]).toEqual(["linear"]);
  });
});
