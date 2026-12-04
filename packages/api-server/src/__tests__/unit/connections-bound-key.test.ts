// TEST_OVERVIEW: An Agent key holds no owner-wide reach over Connections. Every procedure on the owner's Connections is on the owner's account, and the table never opens credentials to an Agent key, so the key cannot list, read, create, delete or rotate them, nor rotate the Connection that drives the install, whatever its stored lists name. Reading the grants of its own Agent still works, and an owner key and a signed-in person keep the owner's reach.
import { describe, expect, it, vi } from "vitest";
import type { ApiContext, Scope } from "api-server-api";
import { appRouter } from "api-server-api/router";
import { AGENT_KEY_NOT_HERE, markTermsProven } from "api-server-api/trpc";
import { callerContext } from "../helpers/caller-context.js";

type User = ApiContext["user"];

/* UNIT_BOUNDARY_DESCRIPTION: the key of agent-1, with credential scopes written into its stored list as a tampered row would hold them, beside the read of its Agent's Connections that the table opens. */
const AGENT_KEY: User = {
  sub: "owner-1",
  preferredUsername: "owner-1",
  holder: {
    kind: "agentKey",
    agentId: "agent-1",
    itself: [
      "credentials:read",
      "credentials:manage",
      "connections:read",
    ] as Scope[],
    subAgents: [],
  },
  agentIds: ["agent-1"],
  keyId: "key-1",
};

const OWNER_KEY: User = {
  sub: "owner-1",
  preferredUsername: "owner-1",
  holder: {
    kind: "ownerKey",
    scopes: ["credentials:read", "credentials:manage", "agent:read"] as Scope[],
  },
  agentIds: "*",
  keyId: "key-2",
};

function setup(user: User) {
  const connections = {
    listAndReconcileConnections: vi.fn(async () => []),
    rotateDamConnection: vi.fn(async () => ({ id: "conn-dam" })),
    ensureDamConnection: vi.fn(async () => "conn-dam"),
    getConnection: vi.fn(async () => null),
    deleteConnection: vi.fn(async () => {}),
    updateConnection: vi.fn(async () => {}),
    createFromTemplate: vi.fn(async () => "conn-new"),
    getAgentConnections: vi.fn(async (agentId: string) => ({
      agentId,
      connections: [
        {
          connectionId: "conn-gh",
          grantedAt: "2026-01-01T00:00:00.000Z",
          preferred: true,
        },
      ],
    })),
  };
  const agents = { isOwned: vi.fn(async () => true) };
  const ctx = callerContext({ connections, agents, user });
  markTermsProven(ctx);
  return { caller: appRouter.createCaller(ctx), connections };
}

describe("an agent key and the owner's connections", () => {
  // TEST_SCENARIO: the key's stored list names every credential scope, yet rotating the Connection that drives the install is refused before the service runs.
  it("refuses to rotate the platform connection", async () => {
    const h = setup(AGENT_KEY);
    await expect(
      h.caller.connections.rotateDam({ id: "conn-dam" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.connections.rotateDamConnection).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the same key cannot list, read, create, delete or rotate any of the owner's Connections; each refusal says the call is on the owner's account and runs ahead of the service.
  it("refuses every owner-wide connection operation", async () => {
    const h = setup(AGENT_KEY);
    const calls = [
      () => h.caller.connections.list(),
      () => h.caller.connections.get({ id: "conn-gh" }),
      () => h.caller.connections.createDam(),
      () => h.caller.connections.delete({ id: "conn-gh" }),
      () => h.caller.connections.rotateDam({ id: "conn-dam" }),
    ];
    for (const call of calls)
      await expect(call()).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: AGENT_KEY_NOT_HERE,
      });
    expect(h.connections.listAndReconcileConnections).not.toHaveBeenCalled();
    expect(h.connections.getConnection).not.toHaveBeenCalled();
    expect(h.connections.ensureDamConnection).not.toHaveBeenCalled();
    expect(h.connections.deleteConnection).not.toHaveBeenCalled();
    expect(h.connections.rotateDamConnection).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the grants of the key's own Agent stay readable, which is what the Agent's own page and its key need.
  it("still reads the grants of its own agent", async () => {
    const h = setup(AGENT_KEY);
    const answer = await h.caller.connections.getAgentConnections({
      agentId: "agent-1",
    });
    expect(answer.agentId).toBe("agent-1");
    expect(answer.connections.map((c) => c.connectionId)).toEqual(["conn-gh"]);
    expect(h.connections.getAgentConnections).toHaveBeenCalledWith("agent-1");
  });

  // TEST_SCENARIO: an owner key of the same owner keeps the reach its scopes give, for a read and for a rotation alike.
  it("lets an owner key list and rotate", async () => {
    const h = setup(OWNER_KEY);
    await h.caller.connections.list();
    await h.caller.connections.rotateDam({ id: "conn-dam" });
    expect(h.connections.listAndReconcileConnections).toHaveBeenCalled();
    expect(h.connections.rotateDamConnection).toHaveBeenCalledWith("conn-dam");
  });

  // TEST_SCENARIO: a person signed in to the platform is not a key and keeps the owner's reach.
  it("lets a signed-in person rotate the platform connection", async () => {
    const h = setup({
      ...OWNER_KEY,
      holder: { kind: "person" },
      keyId: undefined,
    } as User);
    await h.caller.connections.rotateDam({ id: "conn-dam" });
    expect(h.connections.rotateDamConnection).toHaveBeenCalledWith("conn-dam");
  });
});
