// @vitest-environment happy-dom
// TEST_OVERVIEW: a person's message never gets wider than the chat column, whatever text it holds. Its bubble is capped at the column's width, and its text may break anywhere, so a pasted log with long lines and long tokens without spaces (paths, stack traces) wraps inside the bubble instead of widening it past the column, over the panel beside the chat. A queued prompt renders through the same bubble.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";

import { withDataModels } from "../../modules/a2ui/lib/prompts.js";
import { ChatMessage } from "../../modules/sessions/components/chat-message.js";
import type { Message } from "../../types.js";

vi.mock("../../modules/sessions/hooks/use-spend-refusal-viewer.js", () => ({
  useSpendRefusalViewer: () => ({ role: "owner" }),
}));

vi.mock("../../store.js", () => ({
  useStore: (select: (store: unknown) => unknown) =>
    select({ sessionId: null, pendingPermissions: [] }),
}));

const longToken = `/home/<user>/work/<repo>/node_modules/.pnpm/${"segment-".repeat(40)}index.js`;
const pastedLog = [
  "FAIL src/__tests__/unit/example.test.ts",
  `Error: Cannot find module ${longToken}`,
  `    at Object.<anonymous> (${longToken}:12:34)`,
].join("\n");

function message(overrides: Partial<Message> = {}): Message {
  return {
    id: "u1",
    role: "user",
    parts: [{ kind: "text", text: pastedLog }],
    streaming: false,
    ...overrides,
  };
}

function render(m: Message): Document {
  const html = renderToStaticMarkup(
    createElement(ChatMessage, {
      message: m,
      isLast: false,
      hasPendingPermission: false,
      onRetry: vi.fn(),
      onFileClick: vi.fn(),
      onDelete: vi.fn(),
    }),
  );
  return new DOMParser().parseFromString(html, "text/html");
}

function bubbleOf(doc: Document): Element {
  const bubble = doc.querySelector('[data-testid="chat-message"] > div');
  if (!bubble) throw new Error("no message bubble");
  return bubble;
}

function classesOf(el: Element): string[] {
  return (el.getAttribute("class") ?? "").split(/\s+/);
}

function textElementOf(doc: Document, text: string): Element {
  const el = [...doc.querySelectorAll("span")].find(
    (span) => span.textContent === text,
  );
  if (!el) throw new Error(`no element holds ${text.slice(0, 20)}…`);
  return el;
}

describe("a person's message with wide text", () => {
  // TEST_SCENARIO: a pasted log whose lines hold a path of several hundred letters without a space. The bubble may be no wider than the column, and may shrink below its content's widest token; the text breaks inside that token, which overflow-wrap: break-word alone does not allow when the width is measured.
  test("the bubble is capped at the column and its text breaks anywhere", () => {
    const doc = render(message());
    expect(classesOf(bubbleOf(doc))).toEqual(
      expect.arrayContaining(["max-w-full", "min-w-0"]),
    );
    const text = classesOf(textElementOf(doc, pastedLog));
    expect(text).toEqual(
      expect.arrayContaining(["whitespace-pre-wrap", "wrap-anywhere"]),
    );
    expect(text).not.toContain("break-words");
  });

  // TEST_SCENARIO: the same log waiting in the queue: a queued prompt renders through the same bubble, so it is capped the same way.
  test("a queued prompt wraps the same way", () => {
    const doc = render(message({ queued: true }));
    expect(classesOf(bubbleOf(doc))).toContain("max-w-full");
    expect(classesOf(textElementOf(doc, pastedLog))).toContain("wrap-anywhere");
  });

  // TEST_SCENARIO: a message the person answered a form with keeps its own words beside the form's reply; those words wrap the same way.
  test("the words of a form reply wrap the same way", () => {
    const words = `See ${longToken}`;
    const reply = withDataModels(words, { s1: { answer: "yes" } });
    const doc = render(message({ parts: [{ kind: "text", text: reply }] }));
    expect(classesOf(textElementOf(doc, words))).toContain("wrap-anywhere");
  });

  // TEST_SCENARIO: an attached file whose name is one long token: the chip stays inside the bubble and the name wraps.
  test("a long file name wraps inside its chip", () => {
    const name = `${"very-long-name-".repeat(20)}.log`;
    const doc = render(
      message({ parts: [{ kind: "file", name, mimeType: "text/plain" }] }),
    );
    expect(classesOf(textElementOf(doc, name))).toContain("wrap-anywhere");
    expect(classesOf(textElementOf(doc, name).parentElement!)).toContain(
      "max-w-full",
    );
  });
});
