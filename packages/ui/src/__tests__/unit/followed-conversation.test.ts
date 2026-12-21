// TEST_OVERVIEW: A follower projects its Session's lines again after every load, which gives every reply a new random id. A reply keeps the id it had when it sits in the same place after the same user message, so a page that reads messages by id never gets a reply twice, also when a platform notice comes or goes between two loads. The follower's own echo of a prompt it started at once has the runtime's shape: one user message chunk per prompt block under the prompt id.
import { describe, expect, it } from "vitest";

import {
  keepReplyIds,
  ownEchoLines,
} from "../../modules/sessions/lib/followed-conversation.js";
import type { Message } from "../../types.js";

const user = (id: string): Message => ({
  id,
  role: "user",
  parts: [{ kind: "text", text: id }],
  streaming: false,
});
const reply = (id: string, text: string): Message => ({
  id,
  role: "assistant",
  parts: [{ kind: "text", text }],
  streaming: false,
});
const notice = (id: string): Message => ({
  id,
  role: "assistant",
  parts: [{ kind: "text", text: "interrupted" }],
  streaming: false,
  notice: true,
});

describe("reply ids across loads", () => {
  // TEST_SCENARIO: the same conversation projected again with new ids keeps the ids it had, reply by reply.
  it("keeps each reply's id in the same place", () => {
    const before = [
      user("u1"),
      reply("a1", "one"),
      user("u2"),
      reply("a2", "two"),
    ];
    const again = [
      user("u1"),
      reply("x1", "one"),
      user("u2"),
      reply("x2", "two, more"),
    ];
    expect(keepReplyIds(before, again).map((m) => m.id)).toEqual([
      "u1",
      "a1",
      "u2",
      "a2",
    ]);
  });

  // TEST_SCENARIO: a notice of a turn cut off by a restart shows after one load and not after the next, or the other way round; the replies around it keep their own ids, and no reply takes the notice's.
  it("lets a notice neither take a reply's place nor count", () => {
    const withNotice = [
      user("u1"),
      reply("a1", "one"),
      notice("n1"),
      reply("a2", "two"),
    ];
    const without = [user("u1"), reply("x1", "one"), reply("x2", "two")];
    expect(keepReplyIds(withNotice, without).map((m) => m.id)).toEqual([
      "u1",
      "a1",
      "a2",
    ]);
    const back = [
      user("u1"),
      reply("y1", "one"),
      notice("n2"),
      reply("y2", "two"),
    ];
    expect(keepReplyIds(without, back).map((m) => m.id)).toEqual([
      "u1",
      "x1",
      "n2",
      "x2",
    ]);
  });

  // TEST_SCENARIO: a reply that is new after a load keeps its own new id.
  it("leaves a new reply its own id", () => {
    const before = [user("u1"), reply("a1", "one")];
    const again = [
      user("u1"),
      reply("x1", "one"),
      user("u2"),
      reply("x2", "new"),
    ];
    expect(keepReplyIds(before, again).map((m) => m.id)).toEqual([
      "u1",
      "a1",
      "u2",
      "x2",
    ]);
  });
});

describe("the follower's own echo", () => {
  // TEST_SCENARIO: the echo has one user message chunk per block under the prompt id, as the runtime logs a prompt, so a load's replay of the runtime's copy is the same message.
  it("has the runtime's shape", () => {
    expect(
      ownEchoLines(
        "p1",
        [{ type: "text", text: "hi" }],
        "2026-12-17T10:00:00.000Z",
      ),
    ).toEqual([
      {
        update: {
          sessionUpdate: "user_message_chunk",
          content: { type: "text", text: "hi" },
          messageId: "p1",
        },
        frame: { at: "2026-12-17T10:00:00.000Z" },
      },
    ]);
  });
});
