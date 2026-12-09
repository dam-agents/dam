import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { HistoryProvider } from "../../../infrastructure/history-provider.js";
import {
  createReplayLogStore,
  type ReplayLogs,
} from "../../../infrastructure/replay-log-store.js";
import { createWorld, frames, promptTextsOf, type World } from "./acp-world.js";

/**
 * TEST_OVERVIEW: the cold-open check. The runtime writes a start and an end
 * line for every turn, so a Replay Log whose last turn has no end was cut off
 * while that turn ran, by a crash. Its next cold open checks it: where the
 * image reads the harness's own history, what the file missed is appended;
 * with no reader, the file is not served and the Session is rebuilt once
 * from the harness, keeping the prompts that waited. A log that ended between
 * turns is served as it is and never rebuilt. Each repair is logged.
 */

const SID = "s-cold";

const tool = (id: string) => ({
  jsonrpc: "2.0",
  method: "session/update",
  params: {
    sessionId: SID,
    update: { sessionUpdate: "tool_call", toolCallId: id, title: id },
  },
});

const prompt = (id: number, text: string, promptId: string) => ({
  jsonrpc: "2.0",
  id,
  method: "session/prompt",
  params: {
    sessionId: SID,
    prompt: [{ type: "text", text }],
    _meta: { platform: { promptId, surface: "ui" } },
  },
});

const toolIds = (lines: readonly string[]) =>
  lines.flatMap((line) => {
    const id = (
      JSON.parse(line) as { params?: { update?: { toolCallId?: string } } }
    ).params?.update?.toolCallId;
    return id === undefined ? [] : [id];
  });

function started(world: World) {
  const client = world.connect();
  client.send(frames.initialize(1));
  world.harness().replyTo("initialize", {
    agentCapabilities: { loadSession: true },
  });
  client.send(frames.newSession(2));
  world.harness().replyTo("session/new", { sessionId: SID });
  return client;
}

describe("the cold-open check", () => {
  let dir: string;
  let files: ReplayLogs;
  let restarted: ReplayLogs;
  let logs: string[];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "cold-open-"));
    files = createReplayLogStore({ dir });
    restarted = createReplayLogStore({ dir });
    logs = [];
  });
  afterEach(async () => {
    await files.closeAll();
    await restarted.closeAll();
    rmSync(dir, { recursive: true, force: true });
  });

  async function crashMidTurn(
    extra?: (client: ReturnType<typeof started>) => void,
  ) {
    const before = createWorld({ replayLogs: files });
    const client = started(before);
    client.send(prompt(3, "go", "p-1"));
    before.harness().emit(tool("t1"));
    extra?.(client);
    await files.flush(SID, { sync: true });
  }

  function reopen(historyProvider?: HistoryProvider) {
    const after = createWorld({
      replayLogs: restarted,
      log: (msg) => logs.push(msg),
      ...(historyProvider && { historyProvider }),
    });
    const viewer = after.connect();
    viewer.send(frames.initialize(1));
    after.harness().replyTo("initialize", {
      agentCapabilities: { loadSession: true },
    });
    viewer.send(frames.loadSession(2, SID));
    return { after, viewer };
  }

  // TEST_SCENARIO: the crash cut a turn after t1 and the harness's history holds t2 too; the image's reader is asked for what the file missed, t2 is appended, the file is served, and no harness load runs.
  it("repairs a cut-off turn from the harness's history", async () => {
    await crashMidTurn();
    const { after, viewer } = reopen({
      fetch: () => Promise.resolve(null),
      missingAfter: () => Promise.resolve([JSON.stringify(tool("t2"))]),
    });

    await vi.waitFor(() => expect(viewer.reply(2)).toBeDefined());
    expect(toolIds(after.runtime.sessionFrames(SID).frames)).toEqual([
      "t1",
      "t2",
    ]);
    expect(after.harness().received("session/load")).toEqual([]);
    expect(logs.join("\n")).toContain("ends in a turn with no end");
    expect(logs.join("\n")).toContain("appending 1 lines");
  });

  // TEST_SCENARIO: the crash cut a turn and no reader can check the file; the file is not served, the harness loads the Session, and its replay becomes the log under a new epoch.
  it("rebuilds a cut-off turn once from the harness when nothing can check it", async () => {
    await crashMidTurn();
    const { after, viewer } = reopen();

    await vi.waitFor(() =>
      expect(after.harness().received("session/load")).toHaveLength(1),
    );
    after.harness().emit(tool("t1"));
    after.harness().emit(tool("t2"));
    after.harness().replyToSession("session/load", SID, {});

    await vi.waitFor(() => expect(viewer.reply(2)).toBeDefined());
    expect(toolIds(after.runtime.sessionFrames(SID).frames)).toEqual([
      "t1",
      "t2",
    ]);
    expect(logs.join("\n")).toContain("rebuilding it once from the harness");
  });

  // TEST_SCENARIO: the crash cut a turn and the image's reader fails to answer; the file is not served as if it were whole, and the Session is rebuilt once from the harness.
  it("rebuilds a cut-off turn when the reader fails", async () => {
    await crashMidTurn();
    const { after } = reopen({
      fetch: () => Promise.resolve(null),
      missingAfter: () => Promise.resolve(null),
    });

    await vi.waitFor(() =>
      expect(after.harness().received("session/load")).toHaveLength(1),
    );
    expect(logs.join("\n")).toContain("the harness history could not be read");
  });

  // TEST_SCENARIO: the crash cut a turn; the reader is asked with no time slack, since a crash stops the file and the harness history within seconds of each other.
  it("asks the reader without slack for a cut-off log", async () => {
    await crashMidTurn();
    const asked: unknown[] = [];
    reopen({
      fetch: () => Promise.resolve(null),
      missingAfter: (_sessionId, _after, opts) => {
        asked.push(opts);
        return Promise.resolve([]);
      },
    });

    await vi.waitFor(() => expect(asked).toEqual([{ cutOff: true }]));
  });

  // TEST_SCENARIO: the Session was idle when the runtime stopped, its last turn ended; the file is served as it is, with no harness load and no rebuild.
  it("serves a log that ended between turns as it is", async () => {
    const before = createWorld({ replayLogs: files });
    const client = started(before);
    client.send(prompt(3, "go", "p-1"));
    before.harness().emit(tool("t1"));
    before.harness().replyToSession("session/prompt", SID, {
      stopReason: "end_turn",
    });
    await files.flush(SID, { sync: true });

    const { after, viewer } = reopen();

    await vi.waitFor(() => expect(viewer.reply(2)).toBeDefined());
    expect(after.harness().received("session/load")).toEqual([]);
    expect(logs.join("\n")).not.toContain("rebuilding");
  });

  // TEST_SCENARIO: a prompt waited behind the cut-off turn; the rebuild starts the file over, yet the prompt is queued again, its record written to the new log, and it runs once the harness has the Session.
  it("keeps a waiting prompt across the rebuild", async () => {
    await crashMidTurn((client) => client.send(prompt(4, "next", "p-2")));
    const { after } = reopen();

    await vi.waitFor(() =>
      expect(after.harness().received("session/load")).toHaveLength(1),
    );
    after.harness().replyToSession("session/load", SID, {});

    await vi.waitFor(() =>
      expect(promptTextsOf(after.harness())).toEqual(["next"]),
    );
    const records = after.runtime
      .sessionFrames(SID)
      .frames.filter((line) => line.includes("platform/queueRecord"));
    expect(records.some((line) => line.includes('"p-2"'))).toBe(true);
  });
});
