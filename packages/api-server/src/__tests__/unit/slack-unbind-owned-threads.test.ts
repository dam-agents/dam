// TEST_OVERVIEW: Unbinding a Slack channel from an Agent takes the threads it owned in that channel with it. A thread record left behind keeps a destination the Agent no longer has, and a later reply there would still reach the Session it belonged to; nothing else ever removes that record.
import { describe, expect, it } from "vitest";
import { stubAgentsService } from "../helpers/agents-service-stub.js";

const AGENT = "agent-1";
const CHANNEL = "C-OTHER";
const TEAM = "T-1";

describe("unbinding a Slack channel", () => {
  // TEST_SCENARIO: the channel's binding was removed, so the threads the Agent owned there are forgotten, in that channel of that workspace.
  it("forgets the threads owned in the channel it leaves", async () => {
    const forgotten: [string, string, string][] = [];
    const { agents } = stubAgentsService(undefined, {
      findSlackBindings: async () => [
        {
          agentId: "another-agent",
          owner: "owner-2",
          teamId: "T-2",
          ambient: false,
          history: false,
          isDefault: false,
          postOnly: false,
        },
        {
          agentId: AGENT,
          owner: "owner-1",
          teamId: TEAM,
          ambient: false,
          history: false,
          isDefault: false,
          postOnly: false,
        },
      ],
      deleteSlackChannelByAgent: async (agentId, channelId) =>
        agentId === AGENT && channelId === CHANNEL,
      forgetSlackThreads: async (agentId, channelId, teamId) => {
        forgotten.push([agentId, channelId, teamId]);
        return 2;
      },
    });

    await agents.disconnectSlack(AGENT, CHANNEL);

    expect(forgotten).toEqual([[AGENT, CHANNEL, TEAM]]);
  });

  // TEST_SCENARIO: there was no binding to remove, so nothing is forgotten: a thread another owner's record holds stays where it is.
  it("forgets nothing when no binding was released", async () => {
    const forgotten: [string, string, string][] = [];
    const { agents } = stubAgentsService(undefined, {
      findSlackBindings: async () => [],
      deleteSlackChannelByAgent: async () => false,
      forgetSlackThreads: async (agentId, channelId, teamId) => {
        forgotten.push([agentId, channelId, teamId]);
        return 0;
      },
    });

    await agents.disconnectSlack(AGENT, CHANNEL);

    expect(forgotten).toEqual([]);
  });
});
