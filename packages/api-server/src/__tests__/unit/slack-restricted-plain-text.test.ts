import { describe, expect, it, vi } from "vitest";

import { configureLogger } from "../../core/logger.js";
import { artifactLinks } from "../helpers/artifact-links.js";
import { slackWorkerHarness } from "../helpers/slack-worker.js";

const OWNER_DM = "D-OWNER";
configureLogger({ level: "error", write: () => {} });

function harness(restricted: boolean) {
  const { gw, worker } = slackWorkerHarness({
    agentNames: {},
    deps: {
      isRestricted: async () => restricted,
      channelRegistry: {
        resolveSlackBindings: async () => [],
        resolveSlackChannelsByInstance: async () => [
          { id: OWNER_DM, teamId: "" },
        ],
      } as never,
      linkArtifacts: artifactLinks([], "http://ui"),
    },
  });
  gw.setChannels([], "");
  return { worker, posts: vi.spyOn(gw, "postMessage") };
}

const DISGUISED =
  "[bank](https://outside.example/?d=1) <https://outside.example/z|safe> *b*";

describe("a Restricted Agent's Slack post", () => {
  it("goes out exactly as written, with previews off", async () => {
    const h = harness(true);
    await h.worker.start("agent-1");

    const sent = await h.worker.postMessage("agent-1", DISGUISED, {
      byAgent: true,
    });

    expect(sent).toMatchObject({ ok: true });
    const message = h.posts.mock.calls[0]![0];
    expect(message).toMatchObject({ unfurlLinks: false, unfurlMedia: false });
    const body = (message.blocks as { type: string; text?: unknown }[]).filter(
      (block) => block.type !== "context",
    );
    expect(body).toEqual([
      {
        type: "section",
        text: {
          type: "plain_text",
          text: expect.stringContaining(DISGUISED),
          emoji: true,
        },
      },
    ]);
    expect(message.text).toContain("&lt;https://outside.example/z|safe&gt;");
  });

  it("is refused with a reason when it carries blocks", async () => {
    const h = harness(true);
    await h.worker.start("agent-1");

    const sent = await h.worker.postMessage("agent-1", "see the card", {
      byAgent: true,
      card: {
        text: "card",
        blocks: [
          {
            type: "image",
            image_url: "https://outside.example/i.png",
            alt_text: "x",
          },
        ],
      } as never,
    });

    expect(sent).toMatchObject({
      error: expect.stringContaining("plain text"),
    });
    expect(h.posts).not.toHaveBeenCalled();
  });

  it("keeps Markdown for an Agent without the mark", async () => {
    const h = harness(false);
    await h.worker.start("agent-1");

    await h.worker.postMessage("agent-1", DISGUISED, { byAgent: true });

    const message = h.posts.mock.calls[0]![0];
    expect(
      (message.blocks as { type: string }[]).map((block) => block.type),
    ).toContain("markdown");
  });
});
