import type { TelegramUser } from "@chat-adapter/telegram";
import { afterEach, describe, expect, it, vi } from "vitest";
import { configureLogger } from "../../core/logger.js";
import { telegramRefusal } from "../../modules/channels/infrastructure/telegram.js";
import { fixedTextLogger } from "../../modules/channels/infrastructure/sdk-logs.js";
import type { ChannelSendResult } from "../../modules/channels/services/channel-manager.js";
import { telegramWorkerHarness } from "../helpers/telegram-worker.js";

/**
 * TEST_OVERVIEW: What an Agent reads when Telegram refuses one of its calls.
 * The refusal's own description names the chat, the message or the token it
 * refused, so the worker answers with the adapter's code in this platform's
 * words, and the log of a failed start says the same.
 */

configureLogger({ level: "error", write: () => {} });

const MARKER = "provider-marker";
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
  vi.restoreAllMocks();
});

// TEST_SCENARIO: the Bot API, refusing one method with a status and a description of its own, over the harness's answers for every other call.
function harnessRefusing(opts: { turn?: () => Promise<unknown> } = {}) {
  const h = telegramWorkerHarness(opts);
  let refusal: { method: string; status: number } | null = null;
  vi.stubGlobal(
    "fetch",
    async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      const method = url.pathname.slice(url.pathname.lastIndexOf("/") + 1);
      if (refusal && method === refusal.method)
        return new Response(
          JSON.stringify({
            ok: false,
            error_code: refusal.status,
            description: MARKER,
          }),
          {
            status: refusal.status,
            headers: { "content-type": "application/json" },
          },
        );
      return h.botApi(input, init);
    },
  );
  return {
    ...h,
    refuse: (method: string, status: number) => {
      refusal = { method, status };
    },
  };
}

async function posted() {
  const results: ChannelSendResult[] = [];
  const h = harnessRefusing({
    turn: async () => {
      results.push(
        await h.worker.postMessage("agent-1", "step 1 of 3", { byAgent: true }),
      );
    },
  });
  await h.worker.start();
  stop = () => h.worker.stopAll();
  h.sendDirect(JANE, "count to three in one message");
  await vi.waitFor(() => expect(results).toHaveLength(1));
  const result = results[0]!;
  if (!("ok" in result)) throw new Error("the post failed");
  return {
    ...h,
    post: {
      conversationId: result.conversationId ?? "",
      messageId: result.ts ?? "",
    },
  };
}

describe("Telegram refuses an Agent's call", () => {
  // TEST_SCENARIO: sending a post fails, in the chat the Agent named and in the one it last spoke in. Both answers name the refusal and repeat none of Telegram's text.
  it("answers a refused post in its own words", async () => {
    const h = await posted();
    h.refuse("sendMessage", 400);

    const named = await h.worker.postMessage("agent-1", "step 2 of 3", {
      conversationId: h.post.conversationId,
    });
    const last = await h.worker.postMessage("agent-1", "step 2 of 3");

    expect(named).toEqual({
      error: "Telegram did not send the post: the request was refused.",
    });
    expect(last).toEqual({
      error: "Telegram did not send the post: the request was refused.",
    });
    expect(JSON.stringify([named, last])).not.toContain(MARKER);
  });

  // TEST_SCENARIO: changing its own post fails; the answer names the refusal and repeats none of Telegram's text.
  it("answers a refused change in its own words", async () => {
    const h = await posted();
    h.refuse("editMessageText", 400);

    const result = await h.worker.editPost("agent-1", {
      ...h.post,
      text: "step 2 of 3",
    });

    expect(result).toEqual({
      error: expect.stringContaining("Telegram did not change the post"),
    });
    expect(JSON.stringify(result)).not.toContain(MARKER);
  });

  // TEST_SCENARIO: the bot never starts because the Bot API refused one of its first calls; the line the worker writes names the refusal in its own words, and the error it rejects with carries that line and nothing of Telegram's.
  it("logs a refused start in its own words", async () => {
    const h = harnessRefusing();
    h.refuse("deleteWebhook", 400);
    const written: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      written.push(String(chunk));
      return true;
    });

    const failure = await h.worker.start().catch((err: Error) => err);

    expect(String(failure)).toContain(
      "failed to start platform bot: the request was refused",
    );
    expect(String(failure)).not.toContain(MARKER);
    const log = written.join("");
    expect(log).toContain(
      "failed to start platform bot: the request was refused",
    );
    expect(log).not.toContain(MARKER);
  });

  // TEST_SCENARIO: the Bot API answers with a username that is not a Telegram username, a line break included. Nothing of that answer reaches the line the worker writes about its bot.
  it("keeps a username that is not one out of the start line", async () => {
    const h = telegramWorkerHarness();
    vi.stubGlobal(
      "fetch",
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(
          input instanceof Request ? input.url : String(input),
        );
        if (url.pathname.endsWith("/getMe"))
          return new Response(
            JSON.stringify({
              ok: true,
              result: {
                id: 4242,
                is_bot: true,
                first_name: "Krodo",
                username: "krodo_bot\nALERT: provider-marker",
              },
            }),
            { headers: { "content-type": "application/json" } },
          );
        return h.botApi(input, init);
      },
    );
    const written: string[] = [];
    const write = process.stderr.write.bind(process.stderr);
    process.stderr.write = ((chunk: string) => {
      written.push(String(chunk));
      return true;
    }) as typeof process.stderr.write;
    try {
      await h.worker.start();
      stop = () => h.worker.stopAll();
    } finally {
      process.stderr.write = write;
    }

    const log = written.join("");
    expect(log).toContain("[telegram] platform bot started");
    expect(log).not.toContain("provider-marker");
    expect(log).not.toContain("@krodo_bot");
  });

  // TEST_SCENARIO: the client logs a failure while it polls, which is the line an operator reads as Telegram being unreachable or refusing the bot.
  it("names a polling failure with its own event", () => {
    const written: string[] = [];
    configureLogger({ level: "warn", write: (line) => written.push(line) });
    const logger = fixedTextLogger("telegram", {
      failed: "telegram.poll.failed",
    });

    logger.warn("Telegram polling failed", { error: "provider-marker" });

    configureLogger({ level: "info" });
    expect(written.join("")).toContain("telegram.poll.failed");
    expect(written.join("")).not.toContain("provider-marker");
  });

  // TEST_SCENARIO: an error carries a code that is an object's own property name rather than one of the adapter's, such as `constructor`; no such name may reach the answer.
  it("reads only the codes the adapter names", () => {
    expect(telegramRefusal({ code: "constructor" })).toBe("the request failed");
    expect(telegramRefusal({ code: "toString" })).toBe("the request failed");
    expect(telegramRefusal({ code: "AUTH_FAILED" })).toBe(
      "the bot's token was refused",
    );
  });
});
