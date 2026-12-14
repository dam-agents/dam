import { expect, test } from "@playwright/test";

import { ensureAgentRunning } from "../../lib/agents.js";
import { createApiClient } from "../../lib/api-client.js";
import { acceptTerms, getAccessToken } from "../../lib/auth.js";
import { connectSlackAsMember, expectSlackReply } from "../../lib/slack.js";

const agentName = "e2e-slack-workspaces";

const secondTeamId = "T-E2E-SECOND";
const channelInSecond = "C-E2E-WS-SECOND";
const channelInOriginal = "C-E2E-WS-ORIGINAL";
const unseenChannel = "C-E2E-WS-UNSEEN";
const strangerSlackUserId = "U-E2E-WS-STRANGER";

const firstTs = "1700000950.000100";
const reauthorizedTs = "1700000951.000100";
const originalTs = "1700000952.000100";

test("an agent in a second Slack workspace is answered with that workspace's credential (#3516)", async () => {
  test.setTimeout(360_000);

  const token = await getAccessToken();
  const api = createApiClient(token);
  await acceptTerms(api);
  const agentId = await ensureAgentRunning(api, agentName);

  await test.step("a conversation is bound before any second workspace exists", async () => {
    await api.agents.disconnectSlack.mutate({ id: agentId });
    await connectSlackAsMember(api, {
      id: agentId,
      slackChannelId: channelInOriginal,
    });
  });

  let firstSecretPath = "";

  await test.step("a second workspace completes its install", async () => {
    const result = await api.e2e.slackConnectWorkspace.mutate({
      teamId: secondTeamId,
      teamName: "Second Workspace",
      botToken: "xoxb-e2e-second-workspace",
      channels: [
        { id: channelInSecond, name: "second-home", botIsMember: true },
      ],
    });
    firstSecretPath = result.secretPath;
    expect(firstSecretPath).not.toEqual("");
  });

  await test.step("binding finds the workspace from the conversation id alone", async () => {
    await connectSlackAsMember(api, {
      id: agentId,
      slackChannelId: channelInSecond,
      teamId: secondTeamId,
    });

    const agent = await api.agents.get.query({ id: agentId });
    const bound = agent.channels
      .filter((c) => c.type === "slack")
      .map((c) => c.slackChannelId)
      .sort();
    expect(bound).toEqual([channelInOriginal, channelInSecond].sort());
  });

  await test.step("the reply goes out under the second workspace, not the operator's", async () => {
    await api.e2e.slackResetOutbound.mutate();
    await api.e2e.slackFireMention.mutate({
      user: strangerSlackUserId,
      channel: channelInSecond,
      ts: firstTs,
      text: "hello from the second workspace",
      teamId: secondTeamId,
    });

    await expectSlackReply(api, channelInSecond, secondTeamId);
  });

  await test.step("re-authorizing rewrites the same secret and serves the new token", async () => {
    const again = await api.e2e.slackConnectWorkspace.mutate({
      teamId: secondTeamId,
      teamName: "Second Workspace",
      botToken: "xoxb-e2e-second-workspace-rotated",
      channels: [
        { id: channelInSecond, name: "second-home", botIsMember: true },
      ],
    });
    expect(again.secretPath).toEqual(firstSecretPath);

    await api.e2e.slackResetOutbound.mutate();
    await api.e2e.slackFireMention.mutate({
      user: strangerSlackUserId,
      channel: channelInSecond,
      ts: reauthorizedTs,
      text: "hello after re-authorizing",
      teamId: secondTeamId,
    });
    await expectSlackReply(
      api,
      channelInSecond,
      secondTeamId,
      "no reply landed after re-authorizing",
    );
  });

  await test.step("the binding made before it still answers under the operator's token", async () => {
    await api.e2e.slackResetOutbound.mutate();
    await api.e2e.slackFireMention.mutate({
      user: strangerSlackUserId,
      channel: channelInOriginal,
      ts: originalTs,
      text: "hello from the original workspace",
    });

    await expectSlackReply(api, channelInOriginal, "");
  });

  await test.step("changing a binding no workspace can see does not ask Slack again (#4292)", async () => {
    await expect(
      api.agents.connectSlack.mutate({
        id: agentId,
        slackChannelId: unseenChannel,
      }),
    ).rejects.toThrow(/No connected Slack workspace can see/);

    await connectSlackAsMember(api, {
      id: agentId,
      slackChannelId: channelInOriginal,
      ambient: true,
    });
  });
});
