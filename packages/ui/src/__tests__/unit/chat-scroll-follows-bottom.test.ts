// @vitest-environment happy-dom
// TEST_OVERVIEW: While the chat follows the bottom of a conversation, the view ends at the bottom after every change of its messages. Safari cuts the scroll position when messages are rebuilt in place, and reports no change of size afterwards, so the scroll engine puts the view back itself. A reader who scrolled away is left where they are.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { useChatScroll } from "../../modules/sessions/hooks/use-chat-scroll.js";
import type { Message } from "../../types.js";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

const reply = (id: string): Message => ({
  id,
  role: "assistant",
  parts: [{ kind: "text", text: id }],
  streaming: false,
});

function Thread({ messages }: { messages: Message[] }) {
  const scroll = useChatScroll({
    messages,
    sessionId: "s-1",
    loadingSession: false,
    loadOlderMessages: async () => "noop",
  });
  return createElement(
    "div",
    { ref: scroll.messagesRef, "data-testid": "thread" },
    createElement("div"),
  );
}

let root: Root | null = null;

function open(messages: Message[]): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(Thread, { messages })));
  const thread = host.querySelector<HTMLElement>('[data-testid="thread"]')!;
  Object.defineProperty(thread, "scrollHeight", { value: 1000 });
  Object.defineProperty(thread, "clientHeight", { value: 200 });
  return thread;
}

const show = (messages: Message[]) =>
  act(() => root!.render(createElement(Thread, { messages })));

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

// TEST_SCENARIO: the chat follows the bottom and the browser cuts the scroll position during a change of the messages, with no scroll by the reader; the view is back at the bottom when the change is done.
it("ends at the bottom after the messages change while it follows", () => {
  const thread = open([reply("a")]);
  show([reply("a"), reply("b")]);
  expect(thread.scrollTop).toBe(1000);

  thread.scrollTop = 500;
  show([reply("a"), reply("b")]);
  expect(thread.scrollTop).toBe(1000);
});

// TEST_SCENARIO: the reader scrolled up, far from the bottom; a change of the messages leaves the view where they put it.
it("leaves a reader who scrolled away where they are", () => {
  const thread = open([reply("a")]);
  thread.scrollTop = 100;
  act(() => {
    thread.dispatchEvent(new Event("scroll"));
  });
  show([reply("a"), reply("b")]);
  expect(thread.scrollTop).toBe(100);
});
