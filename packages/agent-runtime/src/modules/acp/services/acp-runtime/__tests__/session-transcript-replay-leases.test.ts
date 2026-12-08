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
 * example, logs its sessions through a transcript of its own, and all of them
 * write through the one Replay Log store the runtime shares. When one lease
 * shut down, it closed every file of that store, and another lease's live
 * session went on with its file closed: nothing more reached the file, the
 * store said nothing, and the chat showed a silent hole after a restart. A
 * lease must close only the files of its own sessions, and a line the store
 * cannot write must drop the file loudly, never vanish.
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

  const lease = () =>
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

  // TEST_SCENARIO: the pi lease holds no session for a while and shuts down while a Claude Code session goes on; the Claude Code session's later lines still reach its file.
  it("keeps another lease's file writing when a lease tears down", async () => {
    const claude = lease();
    const pi = lease();
    claude.append("s", tool("s", "before"));
    pi.append("p", tool("p", "pi"));
    await files.flush("s");

    pi.clear();
    claude.append("s", tool("s", "after"));
    await files.flush("s", { sync: true });

    expect(onDisk("s")).toEqual(["before", "after"]);
    expect(storeLog).toEqual([]);
  });

  // TEST_SCENARIO: a lease forgets a session it never held, as when a reap or a move reaches the wrong lease; the lease that holds it keeps writing.
  it("keeps the file writing when a lease forgets a session it never held", async () => {
    const claude = lease();
    const other = lease();
    claude.append("s", tool("s", "before"));
    await files.flush("s");

    other.forget("s");
    claude.append("s", tool("s", "after"));
    await files.flush("s", { sync: true });

    expect(onDisk("s")).toEqual(["before", "after"]);
  });

  // TEST_SCENARIO: the session moves to another lease, as when the person picks a model of another provider; the new lease opens it from its file, then the lease it left lets go of it, and the new lease's lines still reach the file.
  it("keeps the file writing when the lease a session left lets go of it", async () => {
    const before = lease();
    const after = lease();
    const history = withReplayLog({
      files,
      pageBytes: 2 * 1024 * 1024,
      unstored: () => false,
      onSource: (sessionId, source, positions, older, epoch) => {
        after.fillSource(sessionId, source, positions, older, epoch);
      },
    });
    before.append("s", tool("s", "first"));
    await files.flush("s");

    const tail = await history.window!("s", { frames: 200 });
    for (const line of tail!.lines) after.appendReplay("s", line);
    after.cacheMetadata("s", { sessionId: "s" }, { synthetic: true });
    await after.settle("s");
    before.forget("s");
    after.append("s", tool("s", "moved"));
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
