// TEST_OVERVIEW: The browser's copy of a Session keeps the lines the runtime sent, with their addresses. Its whole part ends at the last line with an address, since every line before such a line is whole and a reply still streaming after it comes again with the catch-up; an older page joins at the front in place of the cut it continues.
import { beforeEach, describe, expect, it } from "vitest";

import type { AcpUpdate, FrameMeta } from "../../modules/acp/types.js";
import {
  type CachedLine,
  sessionCache,
} from "../../modules/sessions/lib/session-cache.js";

const AGENT = "agent";
const SID = "s";

const line = (text: string, position?: number): CachedLine => ({
  update: {
    sessionUpdate: "agent_message_chunk",
    content: { type: "text", text },
  } as AcpUpdate,
  frame: (position === undefined
    ? {}
    : { address: { epoch: "e1", position } }) as FrameMeta,
});

const clipped = (older: string): CachedLine => ({
  update: { sessionUpdate: "platform_clipped_replay", older } as AcpUpdate,
  frame: {},
});

const textsOf = (lines: readonly CachedLine[] | undefined) =>
  (lines ?? []).map((l) =>
    "content" in l.update
      ? (l.update as { content: { text: string } }).content.text
      : "clip",
  );

describe("the browser's copy of a Session", () => {
  beforeEach(() => sessionCache.clear());

  // TEST_SCENARIO: the copy ends in a reply still streaming, whose chunks carry no address; its whole part stops at the last addressed line, and the address is that line's.
  it("keeps the whole part up to the last addressed line", () => {
    sessionCache.replace(AGENT, SID, [line("a", 10), line("b", 40)]);
    sessionCache.append(AGENT, SID, line("still "));
    sessionCache.append(AGENT, SID, line("streaming"));

    const whole = sessionCache.whole(AGENT, SID);
    expect(textsOf(whole?.lines)).toEqual(["a", "b"]);
    expect(whole?.address).toEqual({ epoch: "e1", position: 40 });
    expect(textsOf(sessionCache.read(AGENT, SID) ?? [])).toEqual([
      "a",
      "b",
      "still ",
      "streaming",
    ]);
  });

  // TEST_SCENARIO: a copy whose lines have no address, from a runtime that sends none, has no whole part, so the next load asks for the tail as before.
  it("has no whole part without an address", () => {
    sessionCache.replace(AGENT, SID, [line("a"), line("b")]);
    expect(sessionCache.whole(AGENT, SID)).toBeNull();
  });

  // TEST_SCENARIO: an older page is paged in; it takes the place of the cut it continues, at the front, and the rest stays as it was.
  it("joins an older page in place of its cut", () => {
    sessionCache.replace(AGENT, SID, [clipped("c1"), line("b", 40)]);
    sessionCache.prependPage(AGENT, SID, "c1", [clipped("c0"), line("a", 10)]);
    expect(textsOf(sessionCache.read(AGENT, SID) ?? [])).toEqual([
      "clip",
      "a",
      "b",
    ]);
  });

  // TEST_SCENARIO: the Session was forgotten, as after a delete, while a load was out; the load's write, planned under the old epoch, is refused.
  it("refuses a write planned before a forget", () => {
    const epoch = sessionCache.epoch(AGENT, SID);
    sessionCache.forget(AGENT, SID);
    sessionCache.replace(AGENT, SID, [line("stale", 10)], epoch);
    expect(sessionCache.read(AGENT, SID)).toBeNull();
  });
});
