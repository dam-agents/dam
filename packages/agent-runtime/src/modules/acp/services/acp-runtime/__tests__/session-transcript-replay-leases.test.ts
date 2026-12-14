import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createReplayLogStore,
  type ReplayLogs,
} from "../../../infrastructure/replay-log-store.js";
import { withReplayLog } from "../replay-history.js";
import { createSessionTranscript } from "../session-transcript.js";

/**
 * TEST_OVERVIEW: every harness lease of an agent, Claude Code and pi for
 * example, logs its sessions through the agent's one Session Transcript, over
 * the one Replay Log store. When each lease had a transcript of its own, one
 * lease shutting down closed every file of that store, and another lease's
 * live session went on with its file closed: nothing more reached the file,
 * the store said nothing, and the chat showed a silent hole after a restart.
 * A lease that goes away, or a session that leaves memory, must leave every
 * other session's file writing, and a line the store cannot write must drop
 * the file loudly, never vanish.
 */

const tool = (sessionId: string, id: string) =>
  JSON.stringify({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId,
      update: { sessionUpdate: "tool_call", toolCallId: id, title: id },
    },
  });

describe("the Replay Log store shared by every lease", () => {
  let dir: string;
  let files: ReplayLogs;
  let storeLog: string[];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "replay-leases-"));
    storeLog = [];
    files = createReplayLogStore({ dir, log: (m) => storeLog.push(m) });
  });
  afterEach(async () => {
    await files.closeAll();
    rmSync(dir, { recursive: true, force: true });
  });

  const agentTranscript = () =>
    createSessionTranscript({
      logBytesCap: 2 * 1024 * 1024,
      replayTailEvents: 200,
      engagedChannelsFor: () => [],
      files,
    });
  const onDisk = (sessionId: string) =>
    readFileSync(join(dir, `${sessionId}.jsonl`), "utf8")
      .split("\n")
      .filter(Boolean)
      .slice(1)
      .map(
        (l) =>
          (JSON.parse(l) as { params: { update: { toolCallId: string } } })
            .params.update.toolCallId,
      );

  // TEST_SCENARIO: the pi lease shuts down while a Claude Code session goes on; the lease lets go only of its own channels, and the Claude Code session's later lines still reach its file.
  it("keeps another lease's file writing when a lease tears down", async () => {
    const transcript = agentTranscript();
    const piChannel = {
      send: () => {},
      close: () => {},
      isOpen: () => true,
      onMessage: () => {},
      onClose: () => {},
    };
    transcript.cacheMetadata("s", { sessionId: "s" });
    transcript.cacheMetadata("p", { sessionId: "p" });
    transcript.append("s", tool("s", "before"));
    transcript.append("p", tool("p", "pi"));
    await files.flush("s");

    transcript.dropChannel(piChannel);
    transcript.append("s", tool("s", "after"));
    await files.flush("s", { sync: true });

    expect(onDisk("s")).toEqual(["before", "after"]);
    expect(storeLog).toEqual([]);
  });

  // TEST_SCENARIO: another session leaves memory, as an evicted one does; the session still held keeps writing its own file.
  it("keeps the file writing when another session leaves memory", async () => {
    const transcript = agentTranscript();
    transcript.cacheMetadata("s", { sessionId: "s" });
    transcript.cacheMetadata("p", { sessionId: "p" });
    transcript.append("s", tool("s", "before"));
    transcript.append("p", tool("p", "other"));
    await files.flush("s");

    transcript.forget("p");
    transcript.append("s", tool("s", "after"));
    await files.flush("s", { sync: true });

    expect(onDisk("s")).toEqual(["before", "after"]);
  });

  // TEST_SCENARIO: the session left memory and is opened again from its file, as when the person returns to it on another lease; the lines logged after go on from the file's end.
  it("keeps the file writing when a session is opened again from its file", async () => {
    const transcript = agentTranscript();
    const history = withReplayLog({
      files,
      pageBytes: 2 * 1024 * 1024,
      unstored: () => false,
      log: () => {},
      onSource: (sessionId, source, positions, older, epoch) => {
        transcript.fillSource(sessionId, source, positions, older, epoch);
      },
    });
    transcript.cacheMetadata("s", { sessionId: "s" });
    transcript.append("s", tool("s", "first"));
    transcript.forget("s");
    await files.flush("s");

    const tail = await history.window!("s", { frames: 200 });
    for (const line of tail!.lines) transcript.appendReplay("s", line);
    transcript.cacheMetadata("s", { sessionId: "s" }, { synthetic: true });
    await transcript.settle("s");
    transcript.append("s", tool("s", "moved"));
    await files.flush("s", { sync: true });

    expect(onDisk("s")).toEqual(["first", "moved"]);
    expect(storeLog).toEqual([]);
  });

  // TEST_SCENARIO: a line reaches a file that was closed and not reopened; the store drops the file and says so, so the next open rebuilds the history instead of serving a file that stopped short.
  it("drops a file loudly when a line reaches it after it was closed", async () => {
    files.start("s", "e1");
    files.append("s", tool("s", "before"));
    await files.close("s");

    files.append("s", tool("s", "after"));
    await files.flush("s");

    expect(existsSync(join(dir, "s.jsonl"))).toBe(false);
    expect(files.isWritable("s")).toBe(false);
    expect(storeLog.join("\n")).toContain("dropped after a failed write");
  });
});
