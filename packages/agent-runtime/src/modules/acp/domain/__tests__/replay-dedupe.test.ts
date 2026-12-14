import { describe, expect, it } from "vitest";

import { framesNotIn } from "../replay-dedupe.js";

/**
 * TEST_OVERVIEW: a repair of a Replay Log that fell behind its harness adds
 * only what the log does not hold. A message or a tool call the log holds is
 * not repeated; a message the log holds only the start of, as a crash leaves
 * it, gets the rest of its text, and nothing twice.
 */

const chunk = (messageId: string, text: string) =>
  JSON.stringify({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: "s",
      update: {
        sessionUpdate: "agent_message_chunk",
        messageId,
        content: { type: "text", text },
      },
    },
  });

const textOf = (line: string) =>
  (JSON.parse(line) as { params: { update: { content: { text: string } } } })
    .params.update.content.text;

describe("the frames a repair adds", () => {
  // TEST_SCENARIO: the log holds a whole message and the harness answers it again; nothing is added.
  it("does not repeat a message the log holds", () => {
    expect(
      framesNotIn([chunk("m1", "all of it")], [chunk("m1", "all of it")]),
    ).toEqual([]);
  });

  // TEST_SCENARIO: a crash cut a reply after its first line reached the log; the harness holds the whole reply, so the repair adds only the part that follows.
  it("adds the rest of a message the log holds the start of", () => {
    const added = framesNotIn(
      [chunk("m1", "The first half. ")],
      [chunk("m1", "The first half. The second half.")],
    );
    expect(added.map(textOf)).toEqual(["The second half."]);
  });

  // TEST_SCENARIO: the log's text and the harness's text for one message differ from the start; the repair adds nothing rather than repeat or garble it.
  it("adds nothing when the texts do not agree", () => {
    expect(
      framesNotIn([chunk("m1", "one thing")], [chunk("m1", "another")]),
    ).toEqual([]);
  });

  // TEST_SCENARIO: a message the log never saw is added whole.
  it("adds a message the log never saw", () => {
    expect(framesNotIn([chunk("m1", "a")], [chunk("m2", "b")])).toEqual([
      chunk("m2", "b"),
    ]);
  });
});
