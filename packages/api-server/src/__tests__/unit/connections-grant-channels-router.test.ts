// TEST_OVERVIEW: who may limit an Agent's grant of a Slack Account to some channels. Only a person signed in as the account's owner: an API key, and so an Agent that holds the platform connection's key, is refused before the service runs, so no Agent can move its own limit, and none can read the channel list to pick from.
import { TRPCError } from "@trpc/server";
import { describe, expect, it, vi } from "vitest";
import {
  PLATFORM_AGENT_KEY_SCOPES,
  KEY_PERMISSIONS,
  type Authenticated,
} from "api-server-api";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";
import {
  callerContext,
  userKeyCaller,
  agentKeyCaller,
  signedIn,
} from "../helpers/caller-context.js";

const INPUT = {
  agentId: "agent-1",
  connectionId: "conn-slack",
  channels: ["C0123456789"],
};

const LIST_INPUT = { connectionId: "conn-slack" };

function setup(user: Authenticated) {
  const connections = {
    setGrantChannels: vi.fn(async () => {}),
    listSlackChannels: vi.fn(async () => ({ channels: [] })),
    refuseKeyDeletingLimitHolder: vi.fn(async (id: string) => {
      if (id === "agent-limited")
        throw new TRPCError({ code: "FORBIDDEN", message: "limited" });
    }),
  };
  const agents = {
    delete: vi.fn(async () => true),
    isOwned: async () => true,
    get: async (id: string) =>
      ({
        id,
        spec: id === "agent-env" ? { environmentOf: "agent-owning" } : {},
      }) as never,
  };
  const ctx = callerContext({ connections, agents }, user);
  markTermsProven(ctx);
  return { caller: appRouter.createCaller(ctx), connections, agents };
}

describe("setting the channels of a grant", () => {
  // TEST_SCENARIO: the owner, signed in, sets the channels, and reads the list to pick from. The input reaches the service as given.
  it("lets the signed-in owner set and read them", async () => {
    const { caller, connections } = setup(signedIn());
    await caller.connections.setGrantChannels(INPUT);
    expect(connections.setGrantChannels).toHaveBeenCalledWith(INPUT);
    await caller.connections.listSlackChannels(LIST_INPUT);
    expect(connections.listSlackChannels).toHaveBeenCalledWith(LIST_INPUT);
  });

  // TEST_SCENARIO: the platform connection's own key holds every permission a person's key has, and an agent's key holds what that agent may do. Both are API keys, which the signed-in-only permission refuses, so no Agent ever limits its own reading or lists its owner's channels.
  it.each<[string, Authenticated]>([
    ["the platform connection's owner key", userKeyCaller(KEY_PERMISSIONS)],
    [
      "an agent's own key",
      agentKeyCaller("agent-1", PLATFORM_AGENT_KEY_SCOPES.itself),
    ],
  ])("refuses %s", async (_name, user) => {
    const { caller, connections } = setup(user);
    await expect(
      caller.connections.setGrantChannels(INPUT),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller.connections.listSlackChannels(LIST_INPUT),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(connections.setGrantChannels).not.toHaveBeenCalled();
    expect(connections.listSlackChannels).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: an Environment holds no connections, so it cannot be limited either: the owner's session is refused before the service is reached, and an ordinary Agent still goes through.
  it("refuses an Environment", async () => {
    const { caller, connections } = setup(signedIn());
    await expect(
      caller.connections.setGrantChannels({ ...INPUT, agentId: "agent-env" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(connections.setGrantChannels).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the shape is checked before the service runs: an argument that is no Slack channel id, an unknown field and an empty list are refused, so a limit that names nothing is never written.
  it("refuses channels of an unknown shape", async () => {
    const { caller, connections } = setup(signedIn());
    for (const channels of [["general"], ["c0123456789"], [], "#general"]) {
      await expect(
        caller.connections.setGrantChannels({ ...INPUT, channels } as never),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    await expect(
      caller.connections.setGrantChannels({
        ...INPUT,
        extra: true,
      } as never),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(connections.setGrantChannels).not.toHaveBeenCalled();
  });
});

describe("deleting an Agent that holds a limit", () => {
  // TEST_SCENARIO: the delete asks the connections service first, so a key that may delete Agents is stopped before an Agent with a limited grant is gone, and an Agent with none is deleted as before.
  it("asks before the delete and stops on a refusal", async () => {
    const { caller, connections, agents } = setup(
      userKeyCaller(KEY_PERMISSIONS),
    );
    await expect(
      caller.agents.delete({ id: "agent-limited" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(agents.delete).not.toHaveBeenCalled();
    await caller.agents.delete({ id: "agent-plain" });
    expect(connections.refuseKeyDeletingLimitHolder).toHaveBeenCalledWith(
      "agent-plain",
    );
    expect(agents.delete).toHaveBeenCalledWith("agent-plain");
  });
});
