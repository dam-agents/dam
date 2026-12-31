// TEST_OVERVIEW: a Restricted Agent that is bound to no Slack conversation may still ask to post into a channel, because its owner approves each such post; an Agent without the mark is refused as before.
import { describe, expect, it, vi } from "vitest";

import { configureLogger } from "../../core/logger.js";
import { artifactLinks } from "../helpers/artifact-links.js";
import {
  SLACK_HARNESS_OWNER as OWNER,
  slackWorkerHarness,
} from "../helpers/slack-worker.js";

configureLogger({ level: "error", write: () => {} });

async function harness(opts: { restricted?: boolean; linked?: boolean } = {}) {
  const { gw, worker } = slackWorkerHarness({
    agentNames: {},
    deps: {
      isRestricted: async () => opts.restricted ?? true,
      listWorkspaces: async () => ["T-OTHER", "T-HOME"],
      identityLinks: {
        resolve: async () => null,
        externalUsersOf: async () => [],
        externalLinksOf: async (_provider: string, sub: string) =>
          sub === OWNER && opts.linked !== false
            ? [{ externalUserId: "U-OWNER", teamId: "T-HOME" }]
            : [],
      } as never,
      channelRegistry: {
        resolveSlackBindings: async () => [],
        resolveSlackChannelsByInstance: async () => [],
      } as never,
      linkArtifacts: artifactLinks([], "http://ui"),
    },
  });
  gw.setChannels(
    [
      { id: "C-GENERAL", name: "general", botIsMember: true },
      { id: "C-STAFF", name: "staff", botIsMember: false },
    ],
    "T-HOME",
  );
  gw.setChannels(
    [{ id: "C-ELSEWHERE", name: "elsewhere", botIsMember: true }],
    "T-OTHER",
  );
  const posts = vi.spyOn(gw, "postMessage");
  await worker.start("agent-1");
  return {
    posts,
    post: (conversationId?: string, extra: object = {}) =>
      worker.postMessage("agent-1", "release is out", {
        byAgent: true,
        ...(conversationId ? { conversationId } : {}),
        ...extra,
      }),
  };
}

describe("a Restricted Agent bound to no Slack conversation", () => {
  // TEST_SCENARIO: the post into a channel the bot is in is not made; it is offered for the owner's approval, in the workspace the owner has an account in.
  it("offers its post into a channel for approval", async () => {
    const h = await harness();
    expect(await h.post("C-GENERAL")).toMatchObject({
      outside: {
        conversationId: "C-GENERAL",
        teamId: "T-HOME",
        label: "#general",
        restricted: true,
      },
    });
    expect(h.posts).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: once approved, the platform makes the post although nothing is bound.
  it("has the approved post made", async () => {
    const h = await harness();
    expect(
      await h.post("C-GENERAL", {
        byAgent: false,
        approvedOutside: { conversationId: "C-GENERAL", teamId: "T-HOME" },
      }),
    ).toMatchObject({ ok: true, conversationId: "C-GENERAL" });
  });

  // TEST_SCENARIO: no approval is offered where a post could never go: a channel the bot is not in, one in a workspace the owner has no account in, blocks, and a post that names no channel, whose refusal says how to connect the DM.
  it("offers none where the post could not be made", async () => {
    const h = await harness();
    const card = { card: { text: "x", blocks: [{ type: "divider" }] } };
    for (const [result, words] of [
      [await h.post("C-STAFF"), "invite it to the channel"],
      [await h.post("C-ELSEWHERE"), "not found"],
      [await h.post("C-GENERAL", card), "plain text"],
      [await h.post(), "not connected to your owner's Slack DM"],
      [await h.post("U0SOMEONE"), "not connected to your owner's Slack DM"],
      [
        await (await harness({ linked: false })).post("C-GENERAL"),
        "has not linked a Slack account",
      ],
    ] as const) {
      expect(result).toMatchObject({ error: expect.stringContaining(words) });
      expect(result).not.toHaveProperty("outside");
    }
  });

  it("stays refused for an Agent without the mark", async () => {
    const h = await harness({ restricted: false });
    expect(await h.post("C-GENERAL")).toEqual({
      error: "no channel connected",
    });
  });
});
