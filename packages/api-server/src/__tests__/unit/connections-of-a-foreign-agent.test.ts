import { ROLES } from "api-server-api";
// TEST_OVERVIEW: A Connection's grants belong to the Agent that holds them and to that Agent's owner. A person signed in to the platform who names another owner's Agent reads nothing of it: the request answers that the Agent does not exist, and the Connection service is not asked.
import { describe, expect, it, vi } from "vitest";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";
import {
  callerContext,
  agentKeyCaller,
  signedIn,
} from "../helpers/caller-context.js";

const ownerAmong = (knownAgents: string[]) => (agentId: string) =>
  knownAgents.includes(agentId) ? "owner-1" : "owner-2";

function setup(knownAgents: string[]) {
  const connections = {
    getAgentConnections: vi.fn(async (agentId: string) => ({
      agentId,
      connections: [
        {
          connectionId: "conn-1",
          grantedAt: "2026-01-01T00:00:00.000Z",
          preferred: true,
        },
      ],
    })),
  };
  const agents = {
    isOwned: vi.fn(async (id: string) => knownAgents.includes(id)),
  };
  const ctx = callerContext({ connections, agents }, signedIn(), {
    ownerOf: ownerAmong(knownAgents),
  });
  markTermsProven(ctx);
  return { caller: appRouter.createCaller(ctx), connections };
}

describe("the connections of an agent a person does not own", () => {
  // TEST_SCENARIO: the owner reads the grants of their own Agent, which is what the Agent's page shows, and the grant the service answers reaches the page as it is.
  it("reads the grants of the caller's own agent", async () => {
    const h = setup(["agent-1"]);
    const answer = await h.caller.connections.getAgentConnections({
      agentId: "agent-1",
    });
    expect(answer).toEqual({
      agentId: "agent-1",
      connections: [
        {
          connectionId: "conn-1",
          grantedAt: "2026-01-01T00:00:00.000Z",
          preferred: true,
        },
      ],
    });
    expect(h.connections.getAgentConnections).toHaveBeenCalledWith("agent-1");
  });

  // TEST_SCENARIO: the same holds for the model catalog a pick of a Connection reads, which lists the providers the Agent was granted.
  it("answers not found for another owner's agent's model catalog", async () => {
    const h = setup(["agent-1"]);
    await expect(
      h.caller.connections.agentCatalog({ agentId: "agent-other" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  // TEST_SCENARIO: the ownership answer cannot be read at all, as a store blip does. Neither route reads the Agent's grants or catalog after a failed answer.
  it("reads nothing when the ownership answer cannot be read", async () => {
    for (const call of [
      (caller: ReturnType<typeof appRouter.createCaller>) =>
        caller.connections.getAgentConnections({ agentId: "agent-1" }),
      (caller: ReturnType<typeof appRouter.createCaller>) =>
        caller.connections.agentCatalog({ agentId: "agent-1" }),
    ]) {
      const connections = {
        getAgentConnections: vi.fn(),
        modelCatalog: vi.fn(),
      };
      const ctx = callerContext({ connections }, signedIn(), {
        ownerOf: () => {
          throw new Error("store unavailable");
        },
      });
      markTermsProven(ctx);

      await expect(call(appRouter.createCaller(ctx))).rejects.toThrow();
      expect(connections.getAgentConnections).not.toHaveBeenCalled();
      expect(connections.modelCatalog).not.toHaveBeenCalled();
    }
  });

  // TEST_SCENARIO: a key bound to one Agent proves that Agent, which holds no role on another Agent of the same owner: the request answers that the Agent does not exist, before anything is read.
  it("answers not found to a key bound to another agent", async () => {
    const connections = { getAgentConnections: vi.fn() };
    const ctx = callerContext(
      { connections },
      agentKeyCaller("agent-1", ROLES.agent),
    );
    markTermsProven(ctx);
    await expect(
      appRouter
        .createCaller(ctx)
        .connections.getAgentConnections({ agentId: "agent-other" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(connections.getAgentConnections).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the caller names another owner's Agent. The request answers as it does for an Agent that does not exist, and nothing of that Agent's grants is read.
  it("answers not found for another owner's agent", async () => {
    const h = setup(["agent-1"]);
    await expect(
      h.caller.connections.getAgentConnections({ agentId: "agent-other" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(h.connections.getAgentConnections).not.toHaveBeenCalled();
  });
});
