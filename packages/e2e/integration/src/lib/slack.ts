import { expect } from "@playwright/test";

import type { ApiClient } from "./api-client.js";
import { mockDefaultReply } from "./fixtures.js";

const ownerSlackUserId = "U-E2E-OWNER";

export async function connectSlackAsMember(
  api: ApiClient,
  input: {
    id: string;
    slackChannelId: string;
    ambient?: boolean;
    teamId?: string;
  },
) {
  const { teamId, ...connect } = input;
  await api.e2e.slackAddMember.mutate({
    slackUserId: ownerSlackUserId,
    channelId: input.slackChannelId,
    ...(teamId !== undefined ? { teamId } : {}),
  });
  return api.agents.connectSlack.mutate(connect);
}

export async function expectSlackReply(
  api: ApiClient,
  channel: string,
  teamId: string,
  message = `no reply landed in ${channel}`,
) {
  const findReply = async () => {
    const { records } = await api.e2e.slackReadOutbound.query();
    return records.find(
      (r) =>
        r.kind === "message" &&
        r.channel === channel &&
        r.text.includes(mockDefaultReply),
    );
  };
  await expect
    .poll(() => findReply().then(Boolean), {
      timeout: 180_000,
      intervals: [5_000],
      message,
    })
    .toBe(true);
  expect(await findReply()).toMatchObject({ teamId });
}
