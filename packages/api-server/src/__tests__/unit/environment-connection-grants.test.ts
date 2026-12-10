// TEST_OVERVIEW: An Environment is a sub-agent, and its connections are managed as any sub-agent's: a grant or removal on one reaches the connections service, whose grant check holds it to what its parent holds, for an API key and the owner's session alike. No caller is refused at the router for it being an Environment.
import { describe, expect, it, vi } from "vitest";
import { KEY_PERMISSIONS, type Authenticated } from "api-server-api";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";
import {
  callerContext,
  userKeyCaller,
  signedIn,
} from "../helpers/caller-context.js";

const owner = (keyId?: string): Authenticated =>
  keyId ? userKeyCaller(KEY_PERMISSIONS) : signedIn();

function setup(user: Authenticated) {
  const connections = {
    setAgentConnections: vi.fn(async () => {}),
    updateAgentConnections: vi.fn(async () => {}),
  };
  const agents = {
    get: async (id: string) =>
      ({
        id,
        spec: id === "agent-env" ? { environmentOf: "agent-owning" } : {},
      }) as never,
  };
  const ctx = callerContext({ connections, agents }, user);
  markTermsProven(ctx);
  return { caller: appRouter.createCaller(ctx), connections };
}

describe("connection grants on an Environment", () => {
  // TEST_SCENARIO: an API key and the owner's session both reach the connections service for an Environment, the same as for its parent, so the one grant check decides.
  it.each([
    ["an API key", "key-1"],
    ["the owner's session", undefined],
  ])("passes %s on to the service", async (_who, keyId) => {
    const { caller, connections } = setup(owner(keyId));

    await caller.connections.setAgentConnections({
      agentId: "agent-env",
      connectionIds: ["conn-1"],
    });
    await caller.connections.updateAgentConnections({
      agentId: "agent-env",
      grant: ["conn-1"],
      revoke: [],
    });
    expect(connections.setAgentConnections).toHaveBeenCalledWith("agent-env", [
      "conn-1",
    ]);
    expect(connections.updateAgentConnections).toHaveBeenCalledWith(
      "agent-env",
      { grant: ["conn-1"], revoke: [] },
    );
  });
});
