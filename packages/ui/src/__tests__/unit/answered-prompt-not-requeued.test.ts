// @vitest-environment happy-dom
// TEST_OVERVIEW: A prompt that started or was answered never shows in the queue area again. The runtime tells the sender that it queued a prompt only once the prompt's queue record is on disk, so that notice can arrive after the prompt was already steered into the running turn, or started as the next one, and its message is in the conversation. A late notice like that leaves the prompt where it is in the conversation, and the queue area stays empty.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { QueuedPrompt } from "api-server-api";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TooltipProvider } from "../../components/ui/tooltip.js";
import {
  applyUpdate,
  isQueuedSend,
  withoutQueuedSends,
} from "../../modules/acp/session-projection.js";
import type { AcpUpdate } from "../../modules/acp/types.js";
import { QueuedPrompts } from "../../modules/sessions/components/queued-prompts.js";
import { useStore } from "../../store.js";
import type { Message } from "../../types.js";

const PROMPT = "p-2";
const TEXT = "ANSWERED-PROMPT";

/** The chat while the agent answers p-1, right after the person sent p-2. */
function sentWhileBusy(): Message[] {
  return [
    {
      id: "p-1",
      role: "user",
      parts: [{ kind: "text", text: "first" }],
      streaming: false,
    },
    {
      id: "a-1",
      role: "assistant",
      parts: [{ kind: "text", text: "working on it" }],
      streaming: true,
      promptId: "p-1",
    },
    {
      id: PROMPT,
      role: "user",
      parts: [{ kind: "text", text: TEXT }],
      streaming: false,
      sentHere: true,
      queued: true,
    },
    {
      id: "a-2",
      role: "assistant",
      parts: [],
      streaming: true,
      promptId: PROMPT,
      queued: true,
    },
  ];
}

const queueChanged = (items: QueuedPrompt[]): AcpUpdate =>
  ({ sessionUpdate: "platform_queue_changed", items }) as AcpUpdate;

const waiting = (extra: Partial<QueuedPrompt> = {}): QueuedPrompt => ({
  promptId: PROMPT,
  blocks: [{ type: "text", text: TEXT }],
  queuedAt: "2026-12-11T10:00:00.000Z",
  editable: true,
  ...extra,
});

const accepted = (fields: { queued: boolean; steered?: boolean }): AcpUpdate =>
  ({
    sessionUpdate: "platform_prompt_accepted",
    promptId: PROMPT,
    ...fields,
  }) as AcpUpdate;

const echo = (steered = false): AcpUpdate =>
  ({
    sessionUpdate: "user_message_chunk",
    messageId: PROMPT,
    content: { type: "text", text: TEXT },
    ...(steered && { _meta: { steered: true } }),
  }) as AcpUpdate;

const reply = (text: string): AcpUpdate =>
  ({
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text },
  }) as AcpUpdate;

/** What the chat's update handler does with each live update, in order. */
function live(updates: AcpUpdate[]): void {
  for (const update of updates) {
    if (update.sessionUpdate === "platform_queue_changed") {
      useStore.getState().setQueuedPrompts(update.items);
      useStore
        .getState()
        .setMessages((prev) => withoutQueuedSends(prev, update.items));
    } else {
      useStore.getState().setMessages((prev) => applyUpdate(prev, update));
    }
  }
}

const list = () =>
  createElement(
    QueryClientProvider,
    { client: new QueryClient() },
    createElement(
      TooltipProvider,
      null,
      createElement(QueuedPrompts, { onFileClick: () => {} }),
    ),
  );

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  useStore.setState({
    selectedAgent: "agent-1",
    sessionId: "session-1",
    messages: sentWhileBusy(),
    queuedPrompts: [],
  });
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function expectAnsweredOnce(): void {
  const messages = useStore.getState().messages;
  const copies = messages.filter((m) => m.role === "user" && m.id === PROMPT);
  expect(copies).toHaveLength(1);
  expect(copies[0]!.queued).not.toBe(true);
  expect(messages.filter((m) => !isQueuedSend(m)).map((m) => m.id)).toContain(
    PROMPT,
  );
  act(() => root.render(list()));
  expect(host.textContent ?? "").not.toContain(TEXT);
}

describe("a prompt the runtime said it queued after it had started", () => {
  // TEST_SCENARIO: the runtime steers p-2 into the running turn as it arrives; its steer, its echo and the queue update reach the chat before the notice that it was queued, which waited for the disk. p-2 stays in the conversation, once, and the queue area does not show it.
  it("stays in the conversation when it was steered in", () => {
    live([
      queueChanged([waiting({ editable: false, steering: true })]),
      accepted({ queued: false, steered: true }),
      echo(true),
      queueChanged([]),
      reply("and about your second message"),
      accepted({ queued: true }),
    ]);

    expectAnsweredOnce();
  });

  // TEST_SCENARIO: p-2 waits for the next turn; the turn ahead ends, p-2 starts and is answered, and the person sends p-3 while that turn runs, all while p-2's queued notice still waits for the disk. The late notice does not take p-2 out of the conversation or put it back in the queue area.
  it("stays in the conversation when it started as the next turn", () => {
    live([
      queueChanged([waiting()]),
      { sessionUpdate: "platform_turn_ended" } as AcpUpdate,
      queueChanged([]),
      echo(),
      {
        sessionUpdate: "platform_prompt_started",
        promptId: PROMPT,
      } as AcpUpdate,
      reply("the answer to your second message"),
    ]);
    act(() =>
      useStore.getState().setMessages((prev) => [
        ...prev,
        {
          id: "p-3",
          role: "user",
          parts: [{ kind: "text", text: "third" }],
          streaming: false,
          sentHere: true,
          queued: true,
        },
        {
          id: "a-3",
          role: "assistant",
          parts: [],
          streaming: true,
          promptId: "p-3",
          queued: true,
        },
      ]),
    );
    live([accepted({ queued: true })]);

    expectAnsweredOnce();
  });
});
