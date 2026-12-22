import { ChannelType, type SlackConversationLabel } from "api-server-api";
import { describe, expect, it } from "vitest";

import {
  keepSlackChannelNames,
  SLACK_NAME_RETRY_MS,
  SLACK_NAME_WAIT_MS,
  slackNameRetryMs,
  slackNamesMissingSince,
} from "../../modules/agents/lib/slack-channel-names.js";

/**
 * TEST_OVERVIEW: An agent card names its Slack channels from the labels the
 * agent list carries. The api-server sends a channel without a label when
 * Slack is slow to answer, and learns the name a moment later. So the list
 * keeps a name it already held, and reads itself again every few seconds,
 * for a bounded time, while a channel still has no name.
 */

const channel = (slackChannelId: string, label?: SlackConversationLabel) => ({
  type: ChannelType.Slack as const,
  slackChannelId,
  teamId: "T1",
  ...(label ? { label } : {}),
});

const named = (name: string): SlackConversationLabel => ({
  kind: "channel",
  name,
});

const agent = (id: string, channels: ReturnType<typeof channel>[]) => ({
  id,
  channels,
});

describe("keepSlackChannelNames", () => {
  // TEST_SCENARIO: a refetch that came back before Slack answered keeps the channel's name from the list before, instead of showing its ID.
  it("keeps the earlier name of a channel that came back without one", () => {
    const before = [agent("a", [channel("C1", named("dam-docs"))])];
    const next = [agent("a", [channel("C1")])];
    expect(keepSlackChannelNames(before, next)).toEqual([
      agent("a", [channel("C1", named("dam-docs"))]),
    ]);
  });

  // TEST_SCENARIO: a label the refetch carries wins, so a renamed or deleted channel shows what Slack says now.
  it("takes the label the refetch sends over the earlier one", () => {
    const before = [agent("a", [channel("C1", named("old"))])];
    const next = [
      agent("a", [channel("C1", { kind: "gone" })]),
      agent("b", [channel("C2", named("new"))]),
    ];
    expect(keepSlackChannelNames(before, next)).toEqual(next);
  });

  // TEST_SCENARIO: a name belongs to one agent's binding, so another agent bound to the same channel ID does not borrow it, and a first load has nothing to keep.
  it("keeps names per agent and leaves a first load as it came", () => {
    const next = [agent("b", [channel("C1")])];
    expect(
      keepSlackChannelNames([agent("a", [channel("C1", named("x"))])], next),
    ).toEqual(next);
    expect(keepSlackChannelNames(undefined, next)).toBe(next);
  });
});

describe("slackNamesMissingSince", () => {
  // TEST_SCENARIO: the wait starts at the first read that missed a name, holds across reads that still miss one, and ends when every channel is named.
  it("starts the wait once and ends it when every channel is named", () => {
    const missing = [agent("a", [channel("C1")])];
    const complete = [agent("a", [channel("C1", named("x"))])];
    expect(slackNamesMissingSince(undefined, missing, 1_000)).toBe(1_000);
    expect(slackNamesMissingSince(1_000, missing, 5_000)).toBe(1_000);
    expect(slackNamesMissingSince(1_000, complete, 5_000)).toBeUndefined();
  });
});

describe("slackNameRetryMs", () => {
  // TEST_SCENARIO: the list is read again every few seconds while a name is missing, and stops after the wait, so a channel Slack never names does not poll the api-server forever.
  it("retries within the wait and stops after it", () => {
    expect(slackNameRetryMs(undefined, 0)).toBe(false);
    expect(slackNameRetryMs(0, SLACK_NAME_WAIT_MS - 1)).toBe(
      SLACK_NAME_RETRY_MS,
    );
    expect(slackNameRetryMs(0, SLACK_NAME_WAIT_MS)).toBe(false);
  });
});
