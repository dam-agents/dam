// TEST_OVERVIEW: A DM nothing answers yet onboards the person who wrote: they get a "Get started" button bound to them and that DM, not a command; once their assistant is connected it greets them with the web chat's starting ideas and answers what they wrote first; a picked idea reaches the assistant as that request; a person the DM Bridge can prove is paired and answered at once; and a channel with no agent offers the ordinary bind link as a button.
import { assistantIdeas } from "api-server-api";
import { describe, expect, it } from "vitest";
import { createMemoryTtlStore } from "../../core/ttl-store.js";
import { checkChannelBlocks } from "../../modules/channels/domain/channel-blocks.js";
import { assistantDmGreeting } from "../../modules/channels/domain/slack-onboarding.js";
import type { SlackOAuthPending } from "../../modules/channels/infrastructure/slack.js";
import { slackWorkerHarness } from "../helpers/slack-worker.js";
import { configureLogger } from "../../core/logger.js";

const DM = "D0PERSON";
const PERSON = "U0PERSON";

function onboarding(opts: { pairs?: boolean; boundChannelId?: string } = {}) {
  let bound = false;
  const minted: SlackOAuthPending[] = [];
  const flows = createMemoryTtlStore<SlackOAuthPending>(600_000);
  const pairings: unknown[] = [];
  const h = slackWorkerHarness({
    boundChannelId: opts.boundChannelId ?? DM,
    agentNames: { "agent-1": "Dammy" },
    connected: () => bound,
    pendingOAuthFlows: {
      ...flows,
      set: async (key, value) => {
        minted.push(value);
        await flows.set(key, value);
      },
    },
    dmPairing: async (input) => {
      pairings.push(input);
      if (!opts.pairs) return null;
      bound = true;
      return { agentId: "agent-1" };
    },
  });
  const ephemerals = () =>
    h.gw
      .readOutbound()
      .filter((r) => r.kind === "ephemeral")
      .map((r) => r.text);
  return {
    ...h,
    minted,
    pairings,
    ephemerals,
    bind: () => {
      bound = true;
    },
  };
}

const now = (n: number) => `${Math.floor(Date.now() / 1000)}.00000${n}`;

async function quiet(ms = 120): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

describe("a DM nothing answers yet", () => {
  // TEST_SCENARIO: AC-1 — the reply offers "Get started", names no command, and the sign-in link it carries is minted for this person and this DM only; nothing reaches an agent yet.
  it("offers Get started bound to the person and the DM", async () => {
    const h = onboarding();
    await h.worker.connect();
    await h.gw.fireDirectMessage({
      user: PERSON,
      channel: DM,
      ts: "1.1",
      text: "can you summarize my week?",
    });
    await quiet();

    expect(h.ephemerals()).toEqual([expect.stringContaining("Get started")]);
    expect(h.ephemerals()[0]).not.toContain("/dam bind");
    expect(h.minted).toEqual([
      expect.objectContaining({
        intent: "onboard",
        slackUserId: PERSON,
        channelId: DM,
      }),
    ]);
    expect(h.prompts).toEqual([]);
  });

  // TEST_SCENARIO: AC-3/AC-4 — once the sign-in connected the assistant, the welcome posts its greeting and the message written before the sign-in reaches the assistant, once.
  it("greets and answers the message written before the sign-in", async () => {
    const h = onboarding();
    await h.worker.connect();
    await h.gw.fireDirectMessage({
      user: PERSON,
      channel: DM,
      ts: now(1),
      text: "can you summarize my week?",
    });
    await quiet();
    h.bind();

    await h.worker.welcomeDm("agent-1", "", DM);
    await quiet();

    const posted = h.gw
      .readOutbound()
      .flatMap((r) =>
        r.kind === "message" && r.channel === DM ? [r.text] : [],
      );
    expect(posted[0]).toContain("I'm Dammy, your personal DAM agent.");
    expect(h.prompts).toHaveLength(1);
    expect(JSON.stringify(h.prompts[0])).toContain(
      "can you summarize my week?",
    );

    await h.worker.welcomeDm("agent-1", "", DM);
    await quiet();
    expect(h.prompts).toHaveLength(1);
  });

  /**
   * TEST_SCENARIO: the greeting cannot be posted, and the failure the worker
   * keeps for the agent names what Slack said. The operator's line names the
   * greeting and the workspace's DM, never that text.
   */
  it("keeps a failed greeting's own text out of the log", async () => {
    const lines: string[] = [];
    configureLogger({ level: "warn", write: (line) => lines.push(line) });
    const h = onboarding();
    await h.worker.connect();
    h.bind();
    h.gw.postMessage = async () => {
      throw Object.assign(new Error("An API error occurred: provider-marker"), {
        data: { error: "channel_not_found" },
      });
    };

    await h.worker.welcomeDm("agent-1", "", DM);
    await quiet();
    configureLogger({ level: "error", write: () => {} });

    const logged = lines.filter((line) =>
      String(JSON.parse(line).msg).startsWith("slack.welcome.greeting_failed"),
    );
    expect(logged).toHaveLength(1);
    expect(logged.join("")).not.toContain("provider-marker");
  });

  // TEST_SCENARIO: AC-5 — a click on a starting idea of the greeting reaches the assistant as a turn carrying that idea's request.
  it("passes a picked idea to the assistant", async () => {
    const h = onboarding();
    h.bind();
    await h.worker.connect();
    const idea = assistantIdeas("DAM")[0]!;
    await h.gw.fireMessageAction({
      actionId: "agent-button:agent-1:0",
      value: idea.text,
      ephemeral: false,
      userId: PERSON,
      channelId: DM,
      post: {
        ts: "5.5",
        clickedAt: "6.6",
        elementType: "button",
        label: idea.label,
      },
    });
    await quiet();
    expect(h.prompts).toHaveLength(1);
    expect(JSON.stringify(h.prompts[0])).toContain(idea.text);
  });

  // TEST_SCENARIO: AC-6 — a person the DM Bridge pairs is answered at once: no button, and the message reaches the assistant.
  it("answers at once when the Bridge pairs the person", async () => {
    const h = onboarding({ pairs: true });
    await h.worker.connect();
    await h.gw.fireDirectMessage({
      user: PERSON,
      channel: DM,
      ts: "1.1",
      text: "hello",
    });
    await quiet();
    expect(h.pairings).toEqual([
      expect.objectContaining({ dmChannelId: DM, slackUserId: PERSON }),
    ]);
    expect(h.ephemerals()).toEqual([]);
    expect(h.prompts).toHaveLength(1);
  });
});

describe("a channel without an agent", () => {
  // TEST_SCENARIO: AC-8 — a mention there offers a button to connect one of the person's agents, through the ordinary bind link minted for that person and channel.
  it("offers the bind link as a button", async () => {
    const h = onboarding({ boundChannelId: "C0TEAM" });
    await h.worker.connect();
    await h.gw.fireMention({
      user: PERSON,
      channel: "C0TEAM",
      ts: "1.1",
      text: "<@UBOT> hi",
    });
    await quiet();
    expect(h.ephemerals()).toEqual([
      expect.stringContaining("Connect one of your agents"),
    ]);
    expect(h.minted).toEqual([
      expect.objectContaining({
        intent: "bind",
        slackUserId: PERSON,
        channelId: "C0TEAM",
      }),
    ]);
    expect(h.pairings).toEqual([]);
  });
});

describe("the greeting card", () => {
  // TEST_SCENARIO: AC-3/AC-5 — the greeting offers every idea the web chat offers, each a button the card check marks as the assistant's own, carrying the idea's request.
  it("carries the web chat's ideas as the assistant's buttons", () => {
    const greeting = assistantDmGreeting({
      firstName: "Ada",
      assistantName: "Dammy",
      brandName: "DAM",
    });
    expect(greeting.text).toContain("Hi Ada! I'm Dammy");
    const checked = checkChannelBlocks(greeting.blocks, { agentId: "agent-1" });
    if ("issues" in checked) throw new Error(checked.issues.join("; "));
    const buttons = JSON.stringify(checked.blocks);
    assistantIdeas("DAM").forEach((idea, i) => {
      expect(buttons).toContain(`"action_id":"agent-button:agent-1:${i}"`);
      expect(buttons).toContain(JSON.stringify(idea.text));
    });
  });
});

describe("what waits for the assistant", () => {
  // TEST_SCENARIO: AC-4 — two messages sent at once are both kept and both reach the assistant after the sign-in; neither overwrites the other.
  it("keeps every quick message", async () => {
    const h = onboarding();
    await h.worker.connect();
    await Promise.all([
      h.gw.fireDirectMessage({
        user: PERSON,
        channel: DM,
        ts: now(1),
        text: "first",
      }),
      h.gw.fireDirectMessage({
        user: PERSON,
        channel: DM,
        ts: now(2),
        text: "second",
      }),
    ]);
    await quiet();
    h.bind();
    await h.worker.welcomeDm("agent-1", "", DM);
    await quiet(300);
    const asked = JSON.stringify(h.prompts);
    expect(asked).toContain("first");
    expect(asked).toContain("second");
  });

  // TEST_SCENARIO: a message older than the sign-in link's lifetime is not answered, however recently the person wrote after it.
  it("drops a message older than ten minutes", async () => {
    const h = onboarding();
    await h.worker.connect();
    await h.gw.fireDirectMessage({
      user: PERSON,
      channel: DM,
      ts: `${Math.floor(Date.now() / 1000) - 11 * 60}.000001`,
      text: "long ago",
    });
    await quiet();
    h.bind();
    await h.worker.welcomeDm("agent-1", "", DM);
    await quiet();
    expect(h.prompts).toEqual([]);
  });
});
