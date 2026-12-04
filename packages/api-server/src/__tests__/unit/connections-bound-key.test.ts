// TEST_OVERVIEW: An API key bound to some Agents holds no owner-wide reach over Connections. With every credential scope a person's key has, it cannot list, create, delete or rotate the owner's Connections, and it cannot rotate the Connection that drives the install. Reading the grants of an Agent it is bound to still works, and an unrestricted key behaves as before.
import { describe, expect, it, vi } from "vitest";
import type { ApiContext } from "api-server-api";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";
import { callerContext } from "../helpers/caller-context.js";

type User = ApiContext["user"];

const BOUND: User = {
  sub: "owner-1",
  preferredUsername: "owner-1",
  scopes: ["credentials:read", "credentials:manage", "agents:read"],
  agentIds: ["agent-1"],
  keyId: "key-1",
} as unknown as User;

const UNRESTRICTED: User = {
  sub: "owner-1",
  preferredUsername: "owner-1",
  scopes: ["credentials:read", "credentials:manage", "agents:read"],
  agentIds: "*",
  keyId: "key-2",
} as unknown as User;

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

describe("a key bound to some agents and the owner's connections", () => {
  // TEST_SCENARIO: a bound key holds every credential scope, yet rotating the Connection that drives the install is refused before the service runs.
  it("refuses to rotate the platform connection", async () => {
    const h = setup(BOUND);
    await expect(
      h.caller.connections.rotateDam({ id: "conn-dam" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.connections.rotateDamConnection).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the same key cannot list, read, create, change, delete or rotate any of the owner's Connections, and each refusal names the binding as the reason and runs ahead of the service.
  it("refuses every owner-wide connection operation", async () => {
    const h = setup(BOUND);
    const calls = [
      () => h.caller.connections.list(),
      () => h.caller.connections.get({ id: "conn-gh" }),
      () => h.caller.connections.createDam(),
      () => h.caller.connections.delete({ id: "conn-gh" }),
      () => h.caller.connections.rotateDam({ id: "conn-dam" }),
    ];
    for (const call of calls)
      await expect(call()).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(h.caller.connections.list()).rejects.toThrow(
      /unrestricted|bound/i,
    );
    expect(h.connections.listAndReconcileConnections).not.toHaveBeenCalled();
    expect(h.connections.getConnection).not.toHaveBeenCalled();
    expect(h.connections.ensureDamConnection).not.toHaveBeenCalled();
    expect(h.connections.deleteConnection).not.toHaveBeenCalled();
    expect(h.connections.rotateDamConnection).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the grants of the Agent the key is bound to stay readable, which is what an Agent's own page and its key need.
  it("still reads the grants of the agent it is bound to", async () => {
    const h = setup(BOUND);
    const answer = await h.caller.connections.getAgentConnections({
      agentId: "agent-1",
    });
    expect(answer.agentId).toBe("agent-1");
    expect(answer.connections.map((c) => c.connectionId)).toEqual(["conn-gh"]);
    expect(h.connections.getAgentConnections).toHaveBeenCalledWith("agent-1");
  });

  // TEST_SCENARIO: an unrestricted key of the same owner keeps the reach it had, for a read and for a rotation alike.
  it("lets an unrestricted key list and rotate", async () => {
    const h = setup(UNRESTRICTED);
    await h.caller.connections.list();
    await h.caller.connections.rotateDam({ id: "conn-dam" });
    expect(h.connections.listAndReconcileConnections).toHaveBeenCalled();
    expect(h.connections.rotateDamConnection).toHaveBeenCalledWith("conn-dam");
  });

  // TEST_SCENARIO: a person signed in to the platform is not a key and keeps the owner's reach.
  it("lets a signed-in person rotate the platform connection", async () => {
    const h = setup({ ...UNRESTRICTED, keyId: undefined });
    await h.caller.connections.rotateDam({ id: "conn-dam" });
    expect(h.connections.rotateDamConnection).toHaveBeenCalledWith("conn-dam");
  });
});
