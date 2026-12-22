import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createReplayLogStore,
  type ReplayLogs,
} from "../../../infrastructure/replay-log-store.js";
import { waitingFromLog } from "../../../domain/queue-records.js";
import { createWorld, frames, promptTextsOf, type World } from "./acp-world.js";

/**
 * TEST_OVERVIEW: the Session Controller owns a Session's waiting prompts
 * and writes each to the Session's log when it accepts it, as a queue
 * record. A prompt waits at the bottom of the chat until its turn starts or
 * it is steered in; only then does its user message enter the conversation,
 * at that place. Every turn writes a start and an end line, so the log says
 * which turn was cut off. After a restart, the prompts the log leaves
 * waiting run, and a prompt that had started never runs twice.
 */

const SID = "s-queue";

const methodsOf = (lines: readonly string[]) =>
  lines.map((line) => (JSON.parse(line) as { method?: string }).method);

const recordsOf = (lines: readonly string[]) =>
  lines
    .map(
      (line) =>
        JSON.parse(line) as {
          method?: string;
          params?: { promptId?: string; state?: string };
        },
    )
    .filter((frame) => frame.method === "platform/queueRecord")
    .map((frame) => [frame.params?.promptId, frame.params?.state]);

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

function openSession(world: World) {
  const client = world.connect();
  client.send(frames.initialize(1));
  world.harness().replyTo("initialize", {
    agentCapabilities: { loadSession: true },
  });
  client.send(frames.newSession(2));
  world.harness().replyTo("session/new", { sessionId: SID });
  return client;
}

describe("the Session Controller's prompt queue", () => {
  let dir: string;
  let files: ReplayLogs;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "controller-queue-"));
    files = createReplayLogStore({ dir });
  });
  afterEach(async () => {
    await files.closeAll();
    rmSync(dir, { recursive: true, force: true });
  });

  // TEST_SCENARIO: a prompt sent while a turn runs is logged as queued at once, and its user message enters the log only when its turn starts, after the turn ahead of it; each turn writes its start and end lines.
  it("logs a prompt when it is accepted and its message where it enters", () => {
    const world = createWorld();
    const client = openSession(world);
    client.send(prompt(3, "first", "p-1"));
    client.send(prompt(4, "second", "p-2"));

    const frames1 = world.runtime.sessionFrames(SID).frames;
    expect(recordsOf(frames1)).toEqual([
      ["p-1", "queued"],
      ["p-2", "queued"],
    ]);
    expect(promptTextsOf(world.harness())).toEqual(["first"]);

    world.harness().replyToSession("session/prompt", SID, {
      stopReason: "end_turn",
    });
    expect(promptTextsOf(world.harness())).toEqual(["first", "second"]);
    const methods = methodsOf(world.runtime.sessionFrames(SID).frames);
    const started = methods.filter((m) => m === "platform/turnStarted");
    expect(started).toHaveLength(2);
    expect(methods.filter((m) => m === "platform/turnEnded")).toHaveLength(1);
    const lines = world.runtime.sessionFrames(SID).frames;
    const secondRecord = lines.findIndex((l) => l.includes('"p-2"'));
    const secondMessage = lines.findIndex(
      (l) => l.includes("user_message_chunk") && l.includes('"p-2"'),
    );
    const firstEnd = lines.findIndex((l) => l.includes("platform/turnEnded"));
    expect(secondRecord).toBeLessThan(firstEnd);
    expect(secondMessage).toBeGreaterThan(firstEnd);
  });

  // TEST_SCENARIO: a removed prompt and an edited one leave their records in the log, so the log says what waits.
  it("records an edit and a removal", () => {
    const world = createWorld();
    const client = openSession(world);
    client.send(prompt(3, "first", "p-1"));
    client.send(prompt(4, "second", "p-2"));
    client.send(prompt(5, "third", "p-3"));
    client.send({
      jsonrpc: "2.0",
      id: 6,
      method: "platform/updateQueued",
      params: {
        sessionId: SID,
        promptId: "p-2",
        prompt: [{ type: "text", text: "second, edited" }],
      },
    });
    client.send({
      jsonrpc: "2.0",
      id: 7,
      method: "platform/removeQueued",
      params: { sessionId: SID, promptId: "p-3" },
    });

    expect(recordsOf(world.runtime.sessionFrames(SID).frames)).toEqual([
      ["p-1", "queued"],
      ["p-2", "queued"],
      ["p-3", "queued"],
      ["p-2", "edited"],
      ["p-3", "removed"],
    ]);
  });

  // TEST_SCENARIO: the runtime restarts while one prompt runs and another waits; when the Session is loaded again from its Replay Log, the waiting prompt runs, and the one that had started does not run again.
  it("runs a waiting prompt again after a restart", async () => {
    const before = createWorld({ replayLogs: files });
    const client = openSession(before);
    client.send(prompt(3, "running", "p-1"));
    client.send(prompt(4, "waiting", "p-2"));
    await files.flush(SID, { sync: true });

    const restartedFiles = createReplayLogStore({ dir });
    const after = createWorld({ replayLogs: restartedFiles });
    const viewer = after.connect();
    viewer.send(frames.initialize(1));
    after.harness().replyTo("initialize", {
      agentCapabilities: { loadSession: true },
    });
    viewer.send(frames.loadSession(2, SID));
    await vi.waitFor(() =>
      expect(after.harness().received("session/load")).toHaveLength(1),
    );
    after.harness().replyToSession("session/load", SID, {});

    await vi.waitFor(() =>
      expect(promptTextsOf(after.harness())).toEqual(["waiting"]),
    );
    await restartedFiles.closeAll();
  });

  // TEST_SCENARIO: a prompt that never reached the runtime is sent again behind a running turn and a prompt sent after it. The client says how long ago it first sent it, so it runs ahead of the later one, and still does when the runtime restarts before either has run.
  it("runs a prompt sent again ahead of those sent after it, also after a restart", async () => {
    const before = createWorld({ replayLogs: files });
    const client = openSession(before);
    client.send(prompt(3, "running", "p-1"));
    client.send(prompt(4, "later", "p-2"));
    const retried = prompt(5, "retried", "p-3");
    client.send({
      ...retried,
      params: {
        ...retried.params,
        _meta: {
          platform: {
            promptId: "p-3",
            surface: "ui",
            retryOf: "p-0",
            firstSentMsAgo: 60_000,
          },
        },
      },
    });
    await files.flush(SID, { sync: true });

    const restartedFiles = createReplayLogStore({ dir });
    const read = await restartedFiles.readAfter(SID, 0, {
      maxLines: 1000,
      maxBytes: 1_000_000,
    });
    expect(
      waitingFromLog(read!.lines.map((entry) => entry.line)).map(
        (p) => p.promptId,
      ),
    ).toEqual(["p-3", "p-2"]);
    await restartedFiles.closeAll();

    before.harness().replyTo("session/prompt", { stopReason: "end_turn" });
    expect(promptTextsOf(before.harness())).toEqual([
      "running",
      "retriedlater",
    ]);
  });

  // TEST_SCENARIO: the running turn wrote more after the waiting prompt than a fill brings into memory, so the prompt's record lies before the loaded window; after a restart the whole log is read for records, and the prompt still runs.
  it("restores a prompt whose record lies before the loaded window", async () => {
    const before = createWorld({ replayLogs: files, logBytesCap: 4096 });
    const client = openSession(before);
    client.send(prompt(3, "running", "p-1"));
    client.send(prompt(4, "waiting", "p-2"));
    for (let i = 0; i < 20; i++)
      before
        .harness()
        .emit(frames.agentMessage(SID, "x".repeat(500), `m-${String(i)}`));
    await files.flush(SID, { sync: true });

    const restartedFiles = createReplayLogStore({ dir });
    const after = createWorld({
      replayLogs: restartedFiles,
      logBytesCap: 4096,
    });
    const viewer = after.connect();
    viewer.send(frames.initialize(1));
    after.harness().replyTo("initialize", {
      agentCapabilities: { loadSession: true },
    });
    viewer.send(frames.loadSession(2, SID));
    await vi.waitFor(() =>
      expect(after.harness().received("session/load")).toHaveLength(1),
    );
    expect(
      recordsOf(after.runtime.sessionFrames(SID).frames).map(([id]) => id),
    ).not.toContain("p-2");
    after.harness().replyToSession("session/load", SID, {});

    await vi.waitFor(() =>
      expect(promptTextsOf(after.harness())).toEqual(["waiting"]),
    );
    await restartedFiles.closeAll();
  });

  // TEST_SCENARIO: the chat reloads before it saw the runtime confirm a prompt and sends it again with the same prompt id; the runtime answers the resend as a duplicate, and the prompt runs once.
  it("runs a prompt sent again with the same id once", () => {
    const world = createWorld();
    const client = openSession(world);
    client.send(prompt(3, "first", "p-1"));
    client.send(prompt(4, "second", "p-2"));
    const again = world.connect();
    again.send(frames.initialize(1));
    again.send(prompt(5, "second", "p-2"));
    again.send(prompt(6, "first", "p-1"));

    expect(again.reply(5)).toMatchObject({
      result: { _meta: { platform: { duplicate: true } } },
    });
    expect(again.reply(6)).toMatchObject({
      result: { _meta: { platform: { duplicate: true } } },
    });
    world.harness().replyToSession("session/prompt", SID, {
      stopReason: "end_turn",
    });
    expect(promptTextsOf(world.harness())).toEqual(["first", "second"]);
  });

  // TEST_SCENARIO: a prompt was removed from the queue, and the chat later sends it again under the same id, as a reload does with a send it had no answer for; the log says it is gone, so the resend is a new prompt and runs.
  it("runs a prompt sent again after it was removed", () => {
    const world = createWorld();
    const client = openSession(world);
    client.send(prompt(3, "first", "p-1"));
    client.send(prompt(4, "second", "p-2"));
    client.send({
      jsonrpc: "2.0",
      id: 5,
      method: "platform/removeQueued",
      params: { sessionId: SID, promptId: "p-2" },
    });
    client.send(prompt(6, "second", "p-2"));

    expect(client.reply(6)).toBeUndefined();
    world.harness().replyToSession("session/prompt", SID, {
      stopReason: "end_turn",
    });
    expect(promptTextsOf(world.harness())).toEqual(["first", "second"]);
  });
});
