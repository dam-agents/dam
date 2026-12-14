import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { HistoryProvider } from "../../../infrastructure/history-provider.js";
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
 * TEST_OVERVIEW: a Session's Replay Log can be behind the harness's own
 * history when a fault kept lines from it. A cold open must then serve what
 * the file missed, and write it to the file, without a whole read: it asks
 * the harness's reader only for what is newer than the file's last write. A
 * line that arrives while a session is being reopened is written to the file
 * once, and a line for a session no load brought into memory is dropped:
 * it never starts its file over, and the next reopen repairs it.
 */

const SID = "s";
const tool = (id: string) =>
  JSON.stringify({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: SID,
      update: { sessionUpdate: "tool_call", toolCallId: id, title: id },
    },
  });

describe("a Replay Log behind its harness", () => {
  let dir: string;
  let files: ReplayLogs;
  let transcript: SessionTranscript;
  let missing: string[];
  let asked: string[];
  let logged: string[];
  let history: ReturnType<typeof withReplayLog>;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "replay-repair-"));
    files = createReplayLogStore({ dir });
    transcript = createSessionTranscript({
      logBytesCap: 2 * 1024 * 1024,
      replayTailEvents: 200,
      engagedChannelsFor: () => [],
      files,
    });
    missing = [];
    asked = [];
    logged = [];
    const inner: HistoryProvider = {
      fetch: () => Promise.resolve(null),
      missingAfter: (_sessionId, after) => {
        asked.push(after);
        return Promise.resolve(missing);
      },
    };
    history = withReplayLog({
      files,
      inner,
      pageBytes: 2 * 1024 * 1024,
      unstored: () => false,
      log: (m) => logged.push(m),
      onSource: (sessionId, source, positions, older, epoch) => {
        transcript.fillSource(sessionId, source, positions, older, epoch);
      },
    });
  });
  afterEach(async () => {
    await files.closeAll();
    rmSync(dir, { recursive: true, force: true });
  });

  const onDisk = () =>
    readFileSync(join(dir, `${SID}.jsonl`), "utf8")
      .split("\n")
      .filter(Boolean)
      .slice(1)
      .map(
        (l) =>
          (JSON.parse(l) as { params: { update: { toolCallId: string } } })
            .params.update.toolCallId,
      );

  async function written(ids: string[]) {
    transcript.cacheMetadata(SID, { sessionId: SID });
    for (const id of ids) transcript.append(SID, tool(id));
    await files.flush(SID, { sync: true });
    transcript.forget(SID);
    await files.flush(SID);
  }

  async function reopen(during?: () => void) {
    const tail = await history.window!(SID, { frames: 200 });
    during?.();
    for (const line of tail!.lines) transcript.appendReplay(SID, line);
    transcript.cacheMetadata(SID, { sessionId: SID }, { synthetic: true });
    await transcript.settle(SID);
    return tail!.lines;
  }

  // TEST_SCENARIO: the file stopped at "b" while the harness went on to "c" and "d"; the reopen serves and writes them after the file's own lines, asks the reader only for what is newer than the file's last write, and logs the repair.
  it("serves and writes what the file missed", async () => {
    await written(["a", "b"]);
    missing = [tool("b"), tool("c"), tool("d")];

    const served = await reopen();

    expect(served.map((l) => JSON.parse(l).params.update.toolCallId)).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
    expect(onDisk()).toEqual(["a", "b", "c", "d"]);
    expect(asked).toHaveLength(1);
    expect(logged.join("\n")).toContain("appending 2 lines");
  });

  // TEST_SCENARIO: a file in sync: the reader answers nothing, the file is served as it is, and nothing is logged.
  it("serves a file in sync as it is", async () => {
    await written(["a", "b"]);

    await reopen();

    expect(onDisk()).toEqual(["a", "b"]);
    expect(logged).toEqual([]);
  });

  // TEST_SCENARIO: the harness sends a line while the reopen is served from the file; it reaches the file once, and the file's own lines are not written again.
  it("writes a line that arrives during the reopen once", async () => {
    await written(["a", "b"]);

    await reopen(() => transcript.appendReplay(SID, tool("live")));
    transcript.append(SID, tool("later"));
    await files.flush(SID, { sync: true });

    expect(onDisk()).toEqual(["a", "b", "live", "later"]);
  });

  // TEST_SCENARIO: a line arrives for a session no load brought into memory and is dropped; the session is then opened from its file, the repair brings the line back from the harness's history, and later lines are written after it.
  it("reopens from the file after a line with no log", async () => {
    await written(["a", "b"]);

    transcript.append(SID, tool("stray"));
    missing = [tool("stray")];
    await reopen();
    transcript.append(SID, tool("later"));
    await files.flush(SID, { sync: true });

    expect(onDisk()).toEqual(["a", "b", "stray", "later"]);
  });

  // TEST_SCENARIO: a session left memory while its harness still sent, so a line arrives for a session with no log and is dropped; the file keeps its lines, and the next reopen serves them and repairs the rest.
  it("never starts a file over for a line with no log", async () => {
    await written(["a", "b"]);

    transcript.append(SID, tool("stray"));
    await files.flush(SID, { sync: true });
    expect(onDisk()).toEqual(["a", "b"]);

    transcript.forget(SID);
    missing = [tool("stray")];
    await reopen();
    expect(onDisk()).toEqual(["a", "b", "stray"]);
  });
});
