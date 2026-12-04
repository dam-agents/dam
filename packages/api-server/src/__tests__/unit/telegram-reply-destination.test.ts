// TEST_OVERVIEW: An Agent answers in the chat of its last turn when it names no chat of its own. That chat is a destination only while the chat is connected to the Agent: a chat that was unbound, or that is connected to another Agent, leaves the reply with nowhere to go.
import type { TelegramUser } from "@chat-adapter/telegram";
import { afterEach, describe, expect, it, vi } from "vitest";
import { configureLogger } from "../../core/logger.js";
import type { ChannelSendResult } from "../../modules/channels/services/channel-manager.js";
import { telegramWorkerHarness } from "../helpers/telegram-worker.js";

configureLogger({ level: "error", write: () => {} });

const JANE: TelegramUser = {
  id: 7,
  is_bot: false,
  first_name: "Jane",
  username: "jane",
};

let stop: () => Promise<void> = async () => {};

afterEach(async () => {
  await stop();
  vi.unstubAllGlobals();
});

async function answered(bound: { agent: string | null }) {
  const results: ChannelSendResult[] = [];
  const h = telegramWorkerHarness({
    boundAgent: () => bound.agent,
    turn: async () => {
      results.push(await h.worker.postMessage("agent-1", "on it"));
    },
  });
  vi.stubGlobal("fetch", h.botApi);
  await h.worker.start();
  stop = () => h.worker.stopAll();
  h.sendDirect(JANE, "count to three in one message");
  await vi.waitFor(() => expect(results).toHaveLength(1));
  return { ...h, result: results[0]! };
}

describe("an agent answers without naming a chat", () => {
  // TEST_SCENARIO: the reply names no chat, so it goes to the chat of the turn the Agent is answering.
  it("posts into the chat of the last turn", async () => {
    const h = await answered({ agent: "agent-1" });

    expect(h.result).toEqual({ ok: true });
    expect(h.posts).toEqual(["on it"]);
  });

  // TEST_SCENARIO: the chat is unbound after the turn, so the reply has no destination and reaches nobody.
  it("posts nowhere once the chat is unbound", async () => {
    const bound: { agent: string | null } = { agent: "agent-1" };
    const h = await answered(bound);

    bound.agent = null;
    const reply = await h.worker.postMessage("agent-1", "still there?");

    expect(reply).toMatchObject({
      error: expect.stringContaining("no active Telegram thread"),
    });
    expect(h.posts).toEqual(["on it"]);
  });

  // TEST_SCENARIO: the chat is connected to another Agent after the turn, so the first Agent's reply reaches nobody.
  it("posts nowhere once the chat belongs to another agent", async () => {
    const bound: { agent: string | null } = { agent: "agent-1" };
    const h = await answered(bound);

    bound.agent = "agent-2";
    const reply = await h.worker.postMessage("agent-1", "still there?");

    expect(reply).toMatchObject({
      error: expect.stringContaining("no active Telegram thread"),
    });
    expect(h.posts).toEqual(["on it"]);
  });
});
