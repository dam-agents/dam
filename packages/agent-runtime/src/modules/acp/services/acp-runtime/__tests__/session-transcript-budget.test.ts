import { describe, expect, it } from "vitest";

import { createSessionTranscript } from "../session-transcript.js";

/**
 * TEST_OVERVIEW: the agent's one Session Transcript keeps every Session in
 * memory after its harness closes it, under one memory budget for all of
 * them. Past the budget it drops whole Sessions, the least recently used
 * first, and never one that a lease still holds or that is still loading, so
 * a Session someone looks at is always served from memory.
 */

const line = (sessionId: string, size: number) =>
  JSON.stringify({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId,
      update: {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "x".repeat(size) },
      },
    },
  });

function transcriptOf(
  budgetBytes: number,
  pinned: Set<string> = new Set(),
  clock = { at: 0 },
) {
  const transcript = createSessionTranscript({
    logBytesCap: 1024 * 1024,
    replayTailEvents: 200,
    engagedChannelsFor: () => [],
    budgetBytes,
    idleMs: 1000,
    now: () => clock.at,
    pinned: (sessionId) => pinned.has(sessionId),
  });
  const fill = (sessionId: string) => {
    transcript.cacheMetadata(sessionId, { sessionId });
    transcript.append(sessionId, line(sessionId, 400));
  };
  const held = (sessionId: string) => transcript.metadataOf(sessionId).cached;
  return { transcript, fill, held };
}

describe("the Session Transcript's memory budget", () => {
  // TEST_SCENARIO: three Sessions fit the budget and a fourth passes it; the one used longest ago goes, and one read since it was filled stays.
  it("drops the least recently used Session first", () => {
    const { transcript, fill, held } = transcriptOf(2000);
    fill("a");
    fill("b");
    fill("c");
    transcript.catchUp(
      {
        send: () => {},
        close: () => {},
        isOpen: () => true,
        onMessage: () => {},
        onClose: () => {},
      },
      "a",
    );
    fill("d");

    expect(["a", "b", "c", "d"].filter(held)).toEqual(["a", "c", "d"]);
  });

  // TEST_SCENARIO: the oldest Session is held by a lease and another is still loading; the budget passes over both and drops the next one.
  it("keeps a held Session and one still loading", () => {
    const { transcript, fill, held } = transcriptOf(2000, new Set(["a"]));
    fill("a");
    transcript.fillSource("loading", "whole");
    transcript.appendReplay("loading", line("loading", 400));
    fill("c");
    fill("d");

    expect(["a", "c", "d"].filter(held)).toEqual(["a", "d"]);
    expect(transcript.lines("loading").frames).toHaveLength(1);
  });

  // TEST_SCENARIO: well under the budget, one Session was last used longer ago than the idle limit and another since; only the unused one goes, and a held one stays however old.
  it("drops a Session nobody used for the idle limit", () => {
    const clock = { at: 0 };
    const { transcript, fill, held } = transcriptOf(
      1024 * 1024,
      new Set(["kept"]),
      clock,
    );
    fill("kept");
    fill("old");
    clock.at = 600;
    fill("recent");
    clock.at = 1200;
    transcript.evictIdle();

    expect(["kept", "old", "recent"].filter(held)).toEqual(["kept", "recent"]);
  });
});
