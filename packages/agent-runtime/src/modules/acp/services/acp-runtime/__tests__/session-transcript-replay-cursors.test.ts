import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { ClientChannel } from "../../../infrastructure/client-channel.js";
import {
  createReplayLogStore,
  type ReplayLogs,
} from "../../../infrastructure/replay-log-store.js";
import { withReplayLog } from "../replay-history.js";
import {
  createSessionTranscript,
  type SessionTranscript,
} from "../session-transcript.js";

/**
 * TEST_OVERVIEW: a client keeps the cursor of the oldest part it shows, also
 * across leaving the Session: the browser draws its cached copy on return and
 * pages back from that cursor. The runtime forgets an idle Session's log within
 * seconds and fills it again from the Replay Log, so a cursor into the Replay
 * Log must still page after that refill, and must be refused once the file was
 * started over, since its positions then name other lines.
 */

const SID = "s";
const TAIL = 3;

const chunk = (i: number) =>
  JSON.stringify({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: SID,
      update: {
        sessionUpdate: "agent_message_chunk",
        messageId: `m${String(i)}`,
        content: { type: "text", text: `reply ${String(i)}` },
      },
    },
  });

const LINES = Array.from({ length: 10 }, (_, i) => chunk(i));

const replies = (lines: readonly string[] | undefined) =>
  (lines ?? []).map(
    (l) =>
      (JSON.parse(l) as { params: { update: { messageId: string } } }).params
        .update.messageId,
  );

function channel(): ClientChannel {
  return {
    send: () => {},
    close: () => {},
    isOpen: () => true,
    onMessage: () => {},
    onClose: () => {},
  };
}

describe("Replay Log cursors", () => {
  let dir: string;
  let files: ReplayLogs;
  let transcript: SessionTranscript;
  let history: ReturnType<typeof withReplayLog>;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "replay-cursors-"));
    files = createReplayLogStore({ dir });
    transcript = createSessionTranscript({
      logBytesCap: 2 * 1024 * 1024,
      replayTailEvents: TAIL,
      engagedChannelsFor: () => [],
      files,
    });
    history = withReplayLog({
      files,
      pageBytes: 2 * 1024 * 1024,
      unstored: () => false,
      log: () => {},
      onSource: (sessionId, source, positions, older, epoch) => {
        transcript.fillSource(sessionId, source, positions, older, epoch);
      },
    });
  });
  afterEach(async () => {
    await files.closeAll();
    rmSync(dir, { recursive: true, force: true });
  });

  async function tailCursor(): Promise<string> {
    transcript.cacheMetadata(SID, { sessionId: SID });
    for (const line of LINES) transcript.append(SID, line);
    await files.flush(SID);
    const clip = transcript.catchUp(channel(), SID, { tail: true });
    expect(clip.clipped).toBe(true);
    return clip.older!;
  }

  async function refillFromFile(): Promise<void> {
    const tail = await history.window!(SID, { frames: TAIL });
    for (const line of tail!.lines) transcript.appendReplay(SID, line);
    if (tail!.older !== null) transcript.continuesBefore(SID, tail!.older);
    transcript.cacheMetadata(SID, { sessionId: SID }, { synthetic: true });
  }

  // TEST_SCENARIO: the cursor of a tail served from memory is kept while the Session is forgotten and filled again from its Replay Log, and then pages the lines just before that tail.
  it("pages from a cursor kept across a refill from the same file", async () => {
    const cursor = await tailCursor();
    transcript.forget(SID);
    await files.flush(SID);
    await refillFromFile();

    const before = transcript.historyBefore(SID, cursor);
    expect(before).not.toBeNull();
    const page = await history.window!(SID, { frames: TAIL, before: before! });
    expect(replies(page?.lines)).toEqual(["m4", "m5", "m6"]);
  });

  // TEST_SCENARIO: a history replayed whole is written to a new Replay Log in one burst; once settle resolves, the tail's cursor names a position in that file, so it too pages after the Session is forgotten and filled again.
  it("pages from the cursor of a whole replay once it settled", async () => {
    transcript.fillSource(SID, "whole");
    for (const line of LINES) transcript.appendReplay(SID, line);
    transcript.cacheMetadata(SID, { sessionId: SID }, { synthetic: true });
    await transcript.settle(SID);
    const cursor = transcript.catchUp(channel(), SID, { tail: true }).older!;
    transcript.forget(SID);
    await files.flush(SID);
    await refillFromFile();

    const before = transcript.historyBefore(SID, cursor);
    expect(before).not.toBeNull();
    const page = await history.window!(SID, { frames: TAIL, before: before! });
    expect(replies(page?.lines)).toEqual(["m4", "m5", "m6"]);
  });

  // TEST_SCENARIO: once the Session's history is replayed whole, its Replay Log starts over and renumbers every position, so a cursor from before is refused and the client loads the Session again.
  it("refuses a cursor from before the file started over", async () => {
    const cursor = await tailCursor();
    transcript.discard(SID);
    await files.flush(SID);
    transcript.fillSource(SID, "whole");
    for (const line of LINES) transcript.appendReplay(SID, line);
    transcript.cacheMetadata(SID, { sessionId: SID }, { synthetic: true });

    expect(transcript.historyBefore(SID, cursor)).toBeNull();
    expect(transcript.replayPage(channel(), SID, cursor).ok).toBe(false);
  });
});
