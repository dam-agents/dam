import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createReplayLogStore,
  type ReplayLogs,
} from "../../../infrastructure/replay-log-store.js";
import { createWorld, frames, type Client, type World } from "./acp-world.js";

/**
 * TEST_OVERVIEW: a client catches up by address. Every line the runtime
 * sends carries its address, the Replay Log's epoch and the line's position,
 * and every load answer names the address of the last whole line it sent.
 * A load that sends that address back as `since` gets exactly the lines that
 * follow it, from memory or, when memory no longer reaches back, from the
 * file; a reply still streaming comes last, whole so far. An address from
 * another epoch gets the newest tail and `epochChanged`.
 */

const SID = "s-since";

const tool = (id: string) => ({
  jsonrpc: "2.0",
  method: "session/update",
  params: {
    sessionId: SID,
    update: { sessionUpdate: "tool_call", toolCallId: id, title: id },
  },
});

interface Address {
  epoch: string;
  position: number;
}

const platformOf = (frame: unknown) =>
  (
    frame as {
      result?: { _meta?: { platform?: Record<string, unknown> } };
    }
  ).result?._meta?.platform ?? {};

const toolIdsOf = (client: Client, replayFor: string) =>
  client
    .saw("session/update")
    .map(
      (frame) =>
        (
          frame as {
            params: {
              update: { toolCallId?: string; content?: { text?: string } };
              _meta?: { platform?: { replayFor?: string } };
            };
          }
        ).params,
    )
    .filter((params) => params._meta?.platform?.replayFor === replayFor)
    .map(
      (params) => params.update.toolCallId ?? params.update.content?.text ?? "",
    );

function loadSince(id: number, token: string, since?: Address) {
  return {
    jsonrpc: "2.0",
    id,
    method: "session/load",
    params: {
      sessionId: SID,
      cwd: ".",
      _meta: {
        platform: { tail: true, loadToken: token, ...(since && { since }) },
      },
    },
  };
}

function openWith(world: World, ids: string[]) {
  const client = world.connect();
  client.send(frames.initialize(1));
  world.harness().replyTo("initialize", {
    agentCapabilities: { loadSession: true },
  });
  client.send(frames.newSession(2));
  world.harness().replyTo("session/new", { sessionId: SID });
  for (const id of ids) world.harness().emit(tool(id));
  return client;
}

function viewer(world: World): Client {
  const client = world.connect();
  client.send(frames.initialize(1));
  return client;
}

describe("catch-up by address", () => {
  let dir: string;
  let files: ReplayLogs;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "catch-up-"));
    files = createReplayLogStore({ dir });
  });
  afterEach(async () => {
    await files.closeAll();
    rmSync(dir, { recursive: true, force: true });
  });

  // TEST_SCENARIO: a client holds the session up to t3 and returns after t4 and t5; its load with since names t3, and it gets exactly t4 and t5, then the address of t5.
  it("replays exactly what follows the address, from memory", async () => {
    const world = createWorld({ replayLogs: files });
    openWith(world, ["t1", "t2", "t3"]);
    await files.flush(SID);
    const first = viewer(world);
    first.send(loadSince(3, "a"));
    const held = platformOf(first.reply(3)).address as Address;
    expect(held.position).toBeGreaterThan(0);

    world.harness().emit(tool("t4"));
    world.harness().emit(tool("t5"));
    const back = viewer(world);
    back.send(loadSince(4, "b", held));

    expect(toolIdsOf(back, "b")).toEqual(["t4", "t5"]);
    const next = platformOf(back.reply(4)).address as Address;
    expect(next.epoch).toBe(held.epoch);
    expect(next.position).toBeGreaterThan(held.position);
    expect(platformOf(back.reply(4)).epochChanged).toBeUndefined();
  });

  // TEST_SCENARIO: the address is older than what memory holds after a restart, whose fill reads only the newest part of the file; the lines between the address and memory come from the file, then memory, with nothing twice and nothing missing.
  it("reads what memory no longer holds from the file", async () => {
    const before = createWorld({ replayLogs: files });
    openWith(before, ["t1", "t2"]);
    await files.flush(SID);
    const first = viewer(before);
    first.send(loadSince(3, "a"));
    const held = platformOf(first.reply(3)).address as Address;
    const later = Array.from({ length: 40 }, (_, i) => `n${String(i)}`);
    for (const id of later) before.harness().emit(tool(id));
    await files.flush(SID, { sync: true });

    const restarted = createReplayLogStore({ dir });
    const after = createWorld({ replayLogs: restarted, logBytesCap: 2048 });
    const back = viewer(after);
    after.harness().replyTo("initialize", {
      agentCapabilities: { loadSession: true },
    });
    back.send(loadSince(2, "b", held));
    await vi.waitFor(() => expect(back.reply(2)).toBeDefined());

    expect(toolIdsOf(back, "b")).toEqual(later);
    expect(platformOf(back.reply(2)).gap).toBeUndefined();
    await restarted.closeAll();
  });

  // TEST_SCENARIO: the address names an epoch the Session's log no longer has, as after a rewind; the load answers with the newest tail and says the epoch changed.
  it("answers another epoch with the tail and epochChanged", async () => {
    const world = createWorld({ replayLogs: files });
    openWith(world, ["t1", "t2"]);
    await files.flush(SID);
    const back = viewer(world);
    back.send(loadSince(3, "b", { epoch: "an-old-epoch", position: 120 }));

    expect(toolIdsOf(back, "b")).toEqual(["t1", "t2"]);
    expect(platformOf(back.reply(3)).epochChanged).toBe(true);
  });

  // TEST_SCENARIO: a reply is streaming when the client returns; it gets the lines after its address, then the reply so far, whose chunks carry no address, and the answer's address is the last whole line.
  it("sends a reply still streaming last, with no address", async () => {
    const world = createWorld({ replayLogs: files });
    openWith(world, ["t1"]);
    await files.flush(SID);
    const first = viewer(world);
    first.send(loadSince(3, "a"));
    const held = platformOf(first.reply(3)).address as Address;
    world.harness().emit(tool("t2"));
    world.harness().emit(frames.agentMessage(SID, "half a", "m-1"));
    world.harness().emit(frames.agentMessage(SID, " reply", "m-1"));

    const back = viewer(world);
    back.send(loadSince(4, "b", held));

    expect(toolIdsOf(back, "b")).toEqual(["t2", "half a", " reply"]);
    const chunks = back
      .saw("session/update")
      .filter((frame) => JSON.stringify(frame).includes("agent_message_chunk"));
    for (const chunk of chunks)
      expect(JSON.stringify(chunk)).not.toContain('"address"');
    const answered = platformOf(back.reply(4)).address as Address;
    expect(answered.position).toBeGreaterThan(held.position);
  });

  // TEST_SCENARIO: a chat that asked for its own echoes gets the echo of the prompt it sent, marked ownEcho and addressed, so it keeps the line its log holds without drawing the prompt twice; one that did not ask gets none.
  it("sends a chat that asks the echo of its own prompt", async () => {
    const world = createWorld({ replayLogs: files });
    openWith(world, []);
    await files.flush(SID);
    const asking = viewer(world);
    asking.send({
      jsonrpc: "2.0",
      id: 3,
      method: "session/load",
      params: {
        sessionId: SID,
        cwd: ".",
        _meta: { platform: { tail: true, loadToken: "a", ownEchoes: true } },
      },
    });
    const silent = viewer(world);
    silent.send(loadSince(3, "b"));

    for (const [client, id] of [
      [asking, 4],
      [silent, 5],
    ] as const)
      client.send({
        jsonrpc: "2.0",
        id,
        method: "session/prompt",
        params: {
          sessionId: SID,
          prompt: [{ type: "text", text: `from ${String(id)}` }],
          _meta: { platform: { promptId: `p-${String(id)}`, surface: "ui" } },
        },
      });

    const echoes = (client: Client) =>
      client
        .saw("session/update")
        .filter((frame) => JSON.stringify(frame).includes("user_message_chunk"))
        .map((frame) => JSON.stringify(frame));
    const own = echoes(asking).filter((f) => f.includes('"from 4"'));
    expect(own).toHaveLength(1);
    expect(own[0]).toContain('"ownEcho":true');
    expect(own[0]).toContain('"address"');
    expect(echoes(silent).filter((f) => f.includes('"from 5"'))).toEqual([]);
    expect(echoes(silent).filter((f) => f.includes('"from 4"'))).toHaveLength(
      1,
    );
  });

  // TEST_SCENARIO: a prompt is queued while a reply streams, so its queue record gets an address before the reply's chunks do; a client returning from before the reply still gets the reply's first chunks, not only what follows the record.
  it("keeps the start of a streaming reply when a prompt is queued during it", async () => {
    const world = createWorld({ replayLogs: files });
    const client = openWith(world, ["t1"]);
    client.send({
      jsonrpc: "2.0",
      id: 3,
      method: "session/prompt",
      params: {
        sessionId: SID,
        prompt: [{ type: "text", text: "first" }],
        _meta: { platform: { promptId: "p-1", surface: "ui" } },
      },
    });
    await files.flush(SID);
    const first = viewer(world);
    first.send(loadSince(4, "a"));
    const held = platformOf(first.reply(4)).address as Address;

    world.harness().emit(frames.agentMessage(SID, "half a", "m-1"));
    client.send({
      jsonrpc: "2.0",
      id: 5,
      method: "session/prompt",
      params: {
        sessionId: SID,
        prompt: [{ type: "text", text: "second" }],
        _meta: { platform: { promptId: "p-2", surface: "ui" } },
      },
    });
    world.harness().emit(frames.agentMessage(SID, " reply", "m-1"));

    const back = viewer(world);
    back.send(loadSince(6, "b", held));

    expect(toolIdsOf(back, "b")).toEqual(["half a", " reply"]);
  });
});
