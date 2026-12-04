// TEST_OVERVIEW: An Agent answers in the chat of its last turn when it names no chat of its own. That chat is a destination only while the chat is connected to the Agent: a chat that was unbound, that is connected to another Agent, or whose connection cannot be read leaves the reply with nowhere to go.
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

const CHAT = `telegram:${JANE.id}`;

let stop: () => Promise<void> = async () => {};

afterEach(async () => {
  await stop();
  vi.unstubAllGlobals();
});

/**
 * UNIT_BOUNDARY_DESCRIPTION: the Agent answers once, in the chat the arriving
 * direct message came from. `connection` answers for that chat, and every
 * other chat belongs to agent-1, so a look-up of the wrong chat lets a
 * refused reply through.
 */
async function answered(connection: () => string | null | never) {
  const looked: string[] = [];
  const results: ChannelSendResult[] = [];
  const h = telegramWorkerHarness({
    boundAgent: (conversationId) => {
      looked.push(conversationId);
      return conversationId === CHAT ? connection() : "agent-1";
    },
    turn: async () => {
      results.push(await h.worker.postMessage("agent-1", "on it"));
    },
  });
  vi.stubGlobal("fetch", h.botApi);
  await h.worker.start();
  stop = () => h.worker.stopAll();
  h.sendDirect(JANE, "count to three in one message");
  await vi.waitFor(() => expect(results).toHaveLength(1));
  return { ...h, looked, result: results[0]! };
}

const REFUSED = { error: expect.stringContaining("no active Telegram chat") };

describe("an agent answers without naming a chat", () => {
  // TEST_SCENARIO: the reply names no chat, so it goes to the chat of the turn the Agent is answering, after that very chat is read to be the Agent's.
  it("posts into the chat of the last turn", async () => {
    const h = await answered(() => "agent-1");

    expect(h.result).toEqual({ ok: true });
    expect(h.posts).toEqual(["on it"]);
    expect(h.looked).not.toEqual([]);
    expect(new Set(h.looked)).toEqual(new Set([CHAT]));
  });

  // TEST_SCENARIO: the chat is unbound after the turn, so the reply has no destination and reaches nobody.
  it("posts nowhere once the chat is unbound", async () => {
    const binding: { agent: string | null } = { agent: "agent-1" };
    const h = await answered(() => binding.agent);

    binding.agent = null;
    const reply = await h.worker.postMessage("agent-1", "still there?");

    expect(reply).toMatchObject(REFUSED);
    expect(h.posts).toEqual(["on it"]);
  });

  // TEST_SCENARIO: the chat is connected to another Agent after the turn, so the first Agent's reply reaches nobody.
  it("posts nowhere once the chat belongs to another agent", async () => {
    const binding: { agent: string | null } = { agent: "agent-1" };
    const h = await answered(() => binding.agent);

    binding.agent = "agent-2";
    const reply = await h.worker.postMessage("agent-1", "still there?");

    expect(reply).toMatchObject(REFUSED);
    expect(h.posts).toEqual(["on it"]);
  });

  // TEST_SCENARIO: the chat's connection cannot be read, so the reply is refused rather than posted on an assumption.
  it("posts nowhere when the chat's connection cannot be read", async () => {
    let readable = false;
    const h = await answered(() => {
      if (!readable) return "agent-1";
      throw new Error("the store did not answer");
    });

    readable = true;
    const reply = await h.worker.postMessage("agent-1", "still there?");

    expect(reply).toMatchObject(REFUSED);
    expect(h.posts).toEqual(["on it"]);
  });
});
