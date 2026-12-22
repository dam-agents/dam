import { describe, expect, test } from "vitest";

import {
  applyUpdate,
  conversationEmpty,
  isQueuedSend,
  sendWaits,
  withoutQueuedSends,
  withSentPrompt,
} from "../../modules/acp/session-projection.js";
import type { AcpUpdate } from "../../modules/acp/types.js";
import type { Message } from "../../types.js";

/**
 * TEST_OVERVIEW: What happens to a message the user sends.
 *
 * Two steps: a message is queued, then sent when the runtime can take it.
 * When the chat is sure the session is idle — no reply streaming, nothing in
 * the runtime's queue, no earlier send still waiting — the message shows as
 * sent at once. Otherwise it joins the queue below the conversation at once,
 * and moves into the conversation only when the runtime starts it or steers
 * it into the running turn. While it waits, the running reply stays the last
 * message and keeps the working indicator.
 */

const PROMPT = "p2";

function sentWhileBusy(): Message[] {
  return [
    {
      id: "a1",
      role: "assistant",
      parts: [{ kind: "text", text: "a long answer…" }],
      streaming: true,
      promptId: "p1",
    },
    {
      id: PROMPT,
      role: "user",
      parts: [{ kind: "text", text: "and one more thing" }],
      streaming: false,
      queued: true,
    },
    {
      id: "a2",
      role: "assistant",
      parts: [],
      streaming: true,
      promptId: PROMPT,
      queued: true,
    },
  ];
}

function accepted(fields: { queued: boolean; steered?: boolean }): AcpUpdate {
  return {
    sessionUpdate: "platform_prompt_accepted",
    promptId: PROMPT,
    ...fields,
  } as AcpUpdate;
}

function user(messages: Message[]): Message | undefined {
  return messages.find((m) => m.id === PROMPT);
}

describe("a sent message: queued, then sent", () => {
  /**
   * TEST_SCENARIO: A message sent while the agent answers stays queued while
   * the runtime queues it — out of the conversation, so the running reply
   * stays last — and moves in once the runtime starts it. A message the
   * runtime marks starting, waiting only for its session, stays in the
   * conversation as sent: nothing runs ahead of it — even one sent while an
   * earlier message still waited, which was hidden both here and from the
   * queue. Its echo then replaces the local copy rather than doubling it.
   */
  test("moves into the conversation only when it starts", () => {
    const queued = applyUpdate(sentWhileBusy(), accepted({ queued: true }));
    expect(user(queued)?.queued).toBe(true);
    expect(queued.filter((m) => !isQueuedSend(m)).map((m) => m.id)).toEqual([
      "a1",
    ]);

    const started = applyUpdate(sentWhileBusy(), accepted({ queued: false }));
    expect(user(started)?.queued).toBe(false);

    const starting = withoutQueuedSends(sentWhileBusy(), [
      {
        promptId: PROMPT,
        blocks: [],
        queuedAt: "",
        editable: true,
        starting: true,
      },
    ]);
    expect(starting.map((m) => [m.id, m.queued])).toEqual([
      ["a1", undefined],
      [PROMPT, false],
      ["a2", false],
    ]);

    const echoed = applyUpdate([{ ...user(starting)!, sentHere: true }], {
      sessionUpdate: "user_message_chunk",
      messageId: PROMPT,
      content: { type: "text", text: "and one more thing" },
    } as AcpUpdate);
    expect(echoed[0]!.parts).toEqual([
      { kind: "text", text: "and one more thing" },
    ]);
  });

  /**
   * TEST_SCENARIO: The runtime steered the message into the running turn. It
   * is part of that turn now, so it must read as sent and steered, its reply
   * placeholder gone.
   */
  test("drops the queued mark when the runtime steers it", () => {
    const next = applyUpdate(
      sentWhileBusy(),
      accepted({ queued: false, steered: true }),
    );

    expect(user(next)).toMatchObject({ queued: false, steered: true });
    expect(next.some((m) => m.id === "a2")).toBe(false);
  });

  /**
   * TEST_SCENARIO: Only when nothing streams, nothing is queued and no
   * earlier send waits is a message sent at once; any of them means it
   * queues behind.
   */
  test("waits unless the session is surely idle", () => {
    const idle: Message[] = [
      {
        id: "a0",
        role: "assistant",
        parts: [{ kind: "text", text: "done" }],
        streaming: false,
      },
    ];
    const queue = [
      { promptId: "p0", blocks: [], queuedAt: "", editable: true },
    ];

    expect(sendWaits(idle, [])).toBe(false);
    expect(sendWaits(sentWhileBusy().slice(0, 1), [])).toBe(true);
    expect(sendWaits(idle, queue)).toBe(true);
    expect(sendWaits(sentWhileBusy().slice(1), [])).toBe(true);
  });

  /**
   * TEST_SCENARIO: A new session's first message waits in the runtime's
   * queue while the session's harness settings apply, so the queue update
   * takes it out of the conversation before it starts. The session is not
   * empty then, so the new-session hero must not come back.
   */
  test("a first message waiting in the queue keeps the session non-empty", () => {
    const sent = sentWhileBusy()
      .slice(1)
      .map((m) => ({ ...m, queued: false }));
    const queue = [
      { promptId: PROMPT, blocks: [], queuedAt: "", editable: true },
    ];
    const waiting = withoutQueuedSends(sent, queue);

    expect(waiting).toEqual([]);
    expect(conversationEmpty(waiting, queue)).toBe(false);
    expect(conversationEmpty(sent, [])).toBe(false);
    expect(conversationEmpty([], [])).toBe(true);
  });

  /**
   * TEST_SCENARIO: Three messages were not delivered, one of them before the
   * running turn, and another is queued. Sent again, a message keeps its place
   * ahead of the undelivered and queued ones after it, but never goes above
   * what the agent already took. The running reply still fills its own bubble
   * above the undelivered messages.
   */
  test("a retried message keeps its place among those not yet taken", () => {
    const undelivered = (id: string): Message => ({
      id,
      role: "user",
      parts: [{ kind: "text", text: id }],
      streaming: false,
      error: { message: "Not delivered", retryWith: { text: id } },
    });
    const [reply, ...queued] = sentWhileBusy();
    const chat = [
      undelivered("u0"),
      reply!,
      undelivered("u1"),
      undelivered("u2"),
      ...queued,
    ];
    const retry = (id: string) =>
      withSentPrompt(chat, [{ ...undelivered("new"), error: undefined }], id)
        .map((m) => m.id)
        .join(" ");

    expect(retry("u2")).toBe("u0 a1 u1 new p2 a2");
    expect(retry("u0")).toBe("a1 new u1 u2 p2 a2");

    const next = applyUpdate(chat, {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: " goes on" },
    } as AcpUpdate);
    expect(next.map((m) => m.id)).toEqual(chat.map((m) => m.id));
  });

  /**
   * TEST_SCENARIO: A retried message waited in the queue, so the chat holds no
   * copy of it, and a later message is still undelivered. When the retry
   * starts, it and its reply enter the conversation above the undelivered one.
   */
  test("a waiting message starts above the messages still undelivered", () => {
    const chat: Message[] = [
      { id: "a0", role: "assistant", parts: [], streaming: false },
      {
        id: "u2",
        role: "user",
        parts: [],
        streaming: false,
        error: { message: "Not delivered", retryWith: { text: "u2" } },
      },
    ];
    const started = [
      {
        sessionUpdate: "user_message_chunk",
        content: { type: "text", text: "u1" },
        messageId: "u1",
      },
      { sessionUpdate: "platform_prompt_started", promptId: "u1" },
    ].reduce((acc, update) => applyUpdate(acc, update as AcpUpdate), chat);

    expect(started.map((m) => m.promptId ?? m.id)).toEqual([
      "a0",
      "u1",
      "u1",
      "u2",
    ]);
  });
});
