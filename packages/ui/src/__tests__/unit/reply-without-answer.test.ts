// TEST_OVERVIEW: The last reply of a turn that ended after a tool step with no text says so; an answered, running, stopped, failed or cut reply does not, and neither does a reply a sent message closed while its turn went on.
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

import { ChatMessage } from "../../modules/sessions/components/chat-message.js";
import { repliesWithoutAnswer } from "../../modules/sessions/lib/replies-without-answer.js";
import type { Message } from "../../types.js";

vi.hoisted(() => vi.stubGlobal("window", new EventTarget()));
vi.mock("../../store.js", () => ({
  useStore: (select: (store: unknown) => unknown) =>
    select({ sessionId: null, pendingPermissions: [] }),
}));
vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
}));

const step = {
  kind: "tool",
  toolCallId: "call-1",
  title: "ls",
  status: "completed",
  toolKind: "execute",
} as const;
const answer = { kind: "text", text: "Done." } as const;
const thought = { kind: "thought", text: "That is all." } as const;

const reply = (message: Partial<Message>): Message => ({
  id: "reply",
  role: "assistant",
  parts: [step],
  streaming: false,
  turnId: "turn-1",
  ...message,
});
const prompt = (id: string): Message => ({
  id,
  role: "user",
  parts: [{ kind: "text", text: "List the files." }],
  streaming: false,
});
const marked = (...messages: Message[]) => [...repliesWithoutAnswer(messages)];

it("marks a finished reply whose last step is a tool call with no answer after it", () => {
  expect(marked(prompt("p"), reply({ parts: [answer, step] }))).toEqual([
    "reply",
  ]);
  expect(marked(reply({ parts: [step, thought] }))).toEqual(["reply"]);
});

it.each<[string, Partial<Message>]>([
  ["answered after the step", { parts: [step, answer] }],
  ["still running", { streaming: true }],
  ["stopped by the user", { stopped: true }],
  ["cut at the output limit", { stoppedAtOutputLimit: true }],
  ["failed", { error: { message: "Model request failed: overloaded" } }],
  ["with no tool step", { parts: [] }],
])("leaves a reply %s unmarked", (_case, message) => {
  expect(marked(reply(message))).toEqual([]);
});

it("marks only the last reply of a turn that a sent message split", () => {
  const above = reply({ id: "above" });
  const steer = prompt("steer");
  expect(marked(above, steer, reply({ id: "below", streaming: true }))).toEqual(
    [],
  );
  expect(marked(above, steer, reply({ id: "below", parts: [answer] }))).toEqual(
    [],
  );
  expect(marked(above, steer, reply({ id: "below" }))).toEqual(["below"]);
});

it("keeps the mark on an earlier turn once the next one starts", () => {
  expect(
    marked(
      reply({ id: "first" }),
      prompt("next"),
      reply({ id: "second", turnId: "turn-2", parts: [answer] }),
    ),
  ).toEqual(["first"]);
});

it("shows the notice under a reply the thread marked", () => {
  const html = (endedWithoutAnswer: boolean) =>
    renderToStaticMarkup(
      createElement(ChatMessage, {
        message: reply({}),
        endedWithoutAnswer,
        isLast: true,
        hasPendingPermission: false,
        onRetry: vi.fn(),
        onFileClick: vi.fn(),
        onDelete: vi.fn(),
      }),
    );
  expect(html(true)).toContain('data-testid="reply-no-answer-notice"');
  expect(html(false)).not.toContain('data-testid="reply-no-answer-notice"');
});
