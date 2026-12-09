// TEST_OVERVIEW: Only the latest message of a thread, once nothing runs and the agent has been quiet a minute, says it ended after a tool step with no answer; the steps of a cycle the agent goes on with, answered, running, stopped, failed or cut replies, and earlier messages do not.
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

import { ChatMessage } from "../../modules/sessions/components/chat-message.js";
import {
  noAnswerDue,
  replyWithoutAnswer,
} from "../../modules/sessions/lib/reply-without-answer.js";
import type { Message } from "../../types.js";

vi.hoisted(() => vi.stubGlobal("window", new EventTarget()));
vi.mock("../../store.js", () => ({
  useStore: (select: (store: unknown) => unknown) =>
    select({ sessionId: null, pendingPermissions: [], lastOutputAt: null }),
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
const running = { ...step, status: "in_progress" } as const;
const lead = { kind: "text", text: "Listing the files." } as const;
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

it("marks the latest reply whose last step is a finished tool call with no answer after it", () => {
  expect(
    replyWithoutAnswer([prompt("p"), reply({ parts: [lead, step] })]),
  ).toBe("reply");
  expect(replyWithoutAnswer([reply({ parts: [step, thought] })])).toBe("reply");
});

it.each<[string, Partial<Message>]>([
  ["answered after the step", { parts: [step, answer] }],
  ["still streaming", { streaming: true }],
  ["queued", { queued: true }],
  ["with its step still running", { parts: [lead, running] }],
  ["stopped by the user", { stopped: true }],
  ["cut at the output limit", { stoppedAtOutputLimit: true }],
  ["failed", { error: { message: "Model request failed: overloaded" } }],
  ["with no tool step", { parts: [] }],
])("leaves a reply %s unmarked", (_case, message) => {
  expect(replyWithoutAnswer([reply(message)])).toBeNull();
});

it("leaves the steps of a cycle unmarked, each its own message, and marks none while one still runs", () => {
  // TEST_SCENARIO: Claude Code woken by a background task: each model call is its own turn and message, with text before its tool step.
  const steps = [1, 2, 3].map((n) =>
    reply({
      id: `step-${String(n)}`,
      turnId: `turn-${String(n)}`,
      parts: [lead, step],
    }),
  );
  expect(replyWithoutAnswer(steps)).toBe("step-3");
  expect(
    replyWithoutAnswer([
      ...steps,
      reply({ id: "step-4", turnId: "turn-4", parts: [lead, running] }),
    ]),
  ).toBeNull();
  expect(
    replyWithoutAnswer([
      ...steps,
      reply({ id: "step-4", turnId: "turn-4", parts: [lead], streaming: true }),
    ]),
  ).toBeNull();
  expect(
    replyWithoutAnswer([
      ...steps,
      reply({ id: "answer", turnId: "turn-4", parts: [answer] }),
    ]),
  ).toBeNull();
});

it("never marks an earlier message once the thread goes on", () => {
  expect(
    replyWithoutAnswer([reply({ id: "first" }), prompt("next")]),
  ).toBeNull();
  expect(
    replyWithoutAnswer([
      reply({ id: "first" }),
      prompt("next"),
      reply({ id: "second", turnId: "turn-2", parts: [answer] }),
    ]),
  ).toBeNull();
  expect(
    replyWithoutAnswer([
      reply({ id: "first" }),
      reply({ id: "notice", parts: [answer], notice: true }),
    ]),
  ).toBe("first");
});

it("waits a quiet minute after the agent's last output before it says so", () => {
  const now = new Date("2026-12-09T10:01:00Z");
  expect(noAnswerDue(["2026-12-09T10:00:30Z"], now)).toBe(false);
  expect(noAnswerDue(["2026-12-09T10:00:00Z"], now)).toBe(true);
  expect(
    noAnswerDue(["2026-12-09T09:00:00Z", "2026-12-09T10:00:30Z"], now),
  ).toBe(false);
  expect(noAnswerDue([null, undefined], now)).toBe(true);
});

it("shows the notice under a reply the thread marked once the agent is quiet", () => {
  const html = (endedWithoutAnswer: boolean, at?: string) =>
    renderToStaticMarkup(
      createElement(ChatMessage, {
        message: reply({ ...(at !== undefined && { at }) }),
        endedWithoutAnswer,
        isLast: true,
        hasPendingPermission: false,
        onRetry: vi.fn(),
        onFileClick: vi.fn(),
        onDelete: vi.fn(),
      }),
    );
  const notice = 'data-testid="reply-no-answer-notice"';
  expect(html(true, "2026-12-09T09:00:00Z")).toContain(notice);
  expect(html(true, new Date().toISOString())).not.toContain(notice);
  expect(html(false)).not.toContain(notice);
});
