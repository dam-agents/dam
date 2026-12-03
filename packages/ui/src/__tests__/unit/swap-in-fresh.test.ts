// TEST_OVERVIEW: Opening a Session the chat showed before draws its cached copy at once and then swaps in the freshly read tail. The swap joins the two only at a message both start with the same stable id, keeps the cached history before that message, and otherwise replaces the whole conversation, so a swap never drops, repeats or reorders a message.
import { describe, expect, it } from "vitest";

import { swapInFresh } from "../../modules/sessions/lib/reconcile-ids.js";
import type { Message } from "../../types.js";

let n = 0;
const fresh = () => `r${String(++n)}`;

const you = (prompt: string, text = prompt): Message => ({
  id: prompt,
  role: "user",
  parts: [{ kind: "text", text }],
  streaming: false,
});

const agent = (text: string, messageId?: string): Message => ({
  id: fresh(),
  role: "assistant",
  parts: [{ kind: "text", text, ...(messageId && { messageId }) }],
  streaming: false,
});

const tool = (toolCallId: string): Message => ({
  id: fresh(),
  role: "assistant",
  parts: [{ kind: "tool", toolCallId, title: toolCallId, status: "completed" }],
  streaming: false,
});

const older = (before: string): Message => ({
  id: fresh(),
  role: "assistant",
  parts: [],
  streaming: false,
  notice: true,
  loadOlderBefore: before,
});

const texts = (messages: readonly Message[]) =>
  messages.map((m) =>
    m.loadOlderBefore !== undefined
      ? `older:${m.loadOlderBefore}`
      : m.parts.map((p) => ("text" in p ? p.text : p.kind)).join(""),
  );

describe("swapping the fresh tail in for a cached copy", () => {
  // TEST_SCENARIO: the tail starts at a reply with no id whose text an earlier cached reply also has; the join is the tail's first prompt, so the earlier "Done." is not taken for the later one and no message between them is lost.
  it("joins at a stable id, never at matching text", () => {
    const cached = [
      older("c"),
      you("p1", "run the tests"),
      agent("Done."),
      you("p2", "fix the lint"),
      agent("Done."),
      you("p3", "push it"),
      agent("Pushed."),
    ];
    const tail = [
      older("t"),
      agent("Done."),
      you("p3", "push it"),
      agent("Pushed."),
      you("p4", "thanks"),
    ];
    expect(texts(swapInFresh(cached, tail))).toEqual([
      "older:c",
      "run the tests",
      "Done.",
      "fix the lint",
      "Done.",
      "push it",
      "Pushed.",
      "thanks",
    ]);
  });

  // TEST_SCENARIO: the cached copy reaches further back than the tail, so the history before the join stays on screen with the cached copy's own way to page further back.
  it("keeps the cached history older than the tail", () => {
    const cached = [
      older("c"),
      you("p1"),
      agent("a1", "m1"),
      you("p2"),
      agent("a2", "m2"),
    ];
    const tail = [older("t"), you("p2"), agent("a2 more", "m2"), you("p3")];
    const swapped = swapInFresh(cached, tail);
    expect(texts(swapped)).toEqual([
      "older:c",
      "p1",
      "a1",
      "p2",
      "a2 more",
      "p3",
    ]);
    expect(swapped[1]).toBe(cached[1]);
    expect(swapped[4]!.id).toBe(cached[4]!.id);
  });

  // TEST_SCENARIO: the tail reaches further back than the cached copy, so the tail is taken whole, with its own way to page further back, and the replies both hold keep their cached ids.
  it("takes a tail that reaches further back whole", () => {
    const cached = [older("c"), you("p2"), agent("a2", "m2")];
    const tail = [
      older("t"),
      you("p1"),
      agent("a1", "m1"),
      you("p2"),
      agent("a2", "m2"),
    ];
    const swapped = swapInFresh(cached, tail);
    expect(texts(swapped)).toEqual(["older:t", "p1", "a1", "p2", "a2"]);
    expect(swapped[4]!.id).toBe(cached[2]!.id);
  });

  // TEST_SCENARIO: more arrived while the Session was away than the tail holds, so the tail and the cached copy share nothing and the tail replaces it; the gap is paged in from the tail like any older part.
  it("replaces a cached copy the tail does not reach", () => {
    const cached = [you("p1"), agent("a1", "m1"), you("p2")];
    const tail = [older("t"), you("p6"), agent("a6", "m6"), you("p7")];
    expect(swapInFresh(cached, tail)).toBe(tail);
  });

  // TEST_SCENARIO: a harness that names no reply and no prompt leaves no stable id, so the tail replaces the cached copy instead of joining on text.
  it("replaces when nothing has a stable id", () => {
    const cached = [agent("first"), agent("Done.")];
    const tail = [agent("Done."), agent("next")];
    expect(swapInFresh(cached, tail)).toBe(tail);
  });

  // TEST_SCENARIO: a tail cut inside a reply starts that reply at a later part, a tool call whose id the cached reply holds further in; that is not the reply's start, so the join waits for a message that starts the same on both sides.
  it("does not join inside a reply", () => {
    const whole: Message = {
      id: fresh(),
      role: "assistant",
      parts: [
        { kind: "text", text: "Looking.", messageId: "m1" },
        { kind: "tool", toolCallId: "t1", title: "t1", status: "completed" },
      ],
      streaming: false,
    };
    const cached = [
      older("c"),
      you("p0"),
      agent("a0", "m0"),
      you("p1"),
      whole,
      you("p2"),
    ];
    const tail = [older("t"), tool("t1"), you("p2"), agent("a2", "m2")];
    expect(texts(swapInFresh(cached, tail))).toEqual([
      "older:c",
      "p0",
      "a0",
      "p1",
      "Looking.tool",
      "p2",
      "a2",
    ]);
  });

  // TEST_SCENARIO: a cached reply before the join was still streaming when it was cached, so the kept part would show it cut off; the tail replaces the cached copy instead.
  it("replaces when the kept part was still streaming", () => {
    const cached = [
      older("c"),
      you("p1"),
      { ...agent("half", "m1"), streaming: true },
      you("p2"),
      agent("a2", "m2"),
    ];
    const tail = [older("t"), you("p2"), agent("a2", "m2")];
    expect(swapInFresh(cached, tail)).toBe(tail);
  });

  // TEST_SCENARIO: a prompt id that starts two messages on one side does not say which one the tail means, so the tail replaces the cached copy.
  it("replaces when a stable id is ambiguous", () => {
    const cached = [
      older("c"),
      you("p1"),
      agent("a", "m1"),
      you("p2"),
      you("p2"),
    ];
    const tail = [older("t"), you("p2"), agent("b", "m2")];
    expect(swapInFresh(cached, tail)).toBe(tail);
  });
});
