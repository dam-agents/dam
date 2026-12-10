import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createWorld, frames, type Client, type Frame } from "./acp-world.js";
import {
  createReplayLogStore,
  type ReplayLogs,
} from "../../../infrastructure/replay-log-store.js";

/**
 * TEST_OVERVIEW: an image the Session Transcript dropped from memory over its
 * cap is read back from the Session's Replay Log.
 *
 * The Replay Log gets every line, its image bytes included, before the
 * in-memory log drops them. A load or a page that replays such an entry from
 * memory reads the entry's line at its position in the file, so a busy
 * Session the runtime still holds shows the image after a reload. No harness
 * or provider is asked. An entry the file no longer holds keeps the
 * `[image not kept in history]` placeholder.
 */

const SESSION = "sess-media";
const LARGE_IMAGE = "A".repeat(12 * 1024 * 1024);
const PLACEHOLDER = "[image not kept in history]";

const opened: { files: ReplayLogs; dir: string }[] = [];

function replayLogs(): { files: ReplayLogs; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), "replay-media-"));
  const store = { files: createReplayLogStore({ dir }), dir };
  opened.push(store);
  return store;
}

afterEach(async () => {
  for (const { files, dir } of opened.splice(0)) {
    await files.closeAll();
    rmSync(dir, { recursive: true, force: true });
  }
});

interface Shown {
  text?: string;
  image?: string;
}

function shown(client: Client): Shown[] {
  return client.saw("session/update").map((frame) => {
    const params = frame.params as {
      update?: { content?: { type?: string; text?: string; data?: string } };
    };
    const content = params.update?.content ?? {};
    return content.type === "image"
      ? { image: content.data }
      : { text: content.text };
  });
}

function textsOf(client: Client): (string | undefined)[] {
  return shown(client).map((s) => s.text);
}

function imageUpdate(data: string): Frame {
  return {
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: SESSION,
      update: {
        sessionUpdate: "user_message_chunk",
        content: { type: "image", data, mimeType: "image/png" },
      },
    },
  };
}

function load(id: number, meta: Record<string, unknown> = {}): Frame {
  return {
    jsonrpc: "2.0",
    id,
    method: "session/load",
    params: {
      sessionId: SESSION,
      cwd: ".",
      mcpServers: [],
      _meta: { platform: meta },
    },
  };
}

function olderOf(client: Client, id: number): string | undefined {
  const reply = client.reply(id) as {
    result?: { _meta?: { platform?: { clipped?: { older?: string } } } };
  };
  return reply.result?._meta?.platform?.clipped?.older;
}

function pasteBetweenPrompts(
  world: ReturnType<typeof createWorld>,
  image: string,
): void {
  const alice = world.connect();
  alice.send(frames.newSession(1));
  world.harness().replyTo("session/new", { sessionId: SESSION });
  const prompts: unknown[][] = [
    [{ type: "text", text: "before" }],
    [
      { type: "image", data: image, mimeType: "image/png" },
      { type: "text", text: "look" },
    ],
    [{ type: "text", text: "after" }],
  ];
  prompts.forEach((prompt, i) => {
    alice.send({
      jsonrpc: "2.0",
      id: 10 + i,
      method: "session/prompt",
      params: { sessionId: SESSION, prompt },
    });
    world.harness().replyTo("session/prompt", { stopReason: "end_turn" });
  });
}

async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++)
    await new Promise((resolve) => setTimeout(resolve, 5));
}

async function answered(client: Client, id: number): Promise<void> {
  for (let i = 0; i < 400 && client.reply(id) === undefined; i++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  expect(client.reply(id)).toBeDefined();
}

describe("acp-runtime: dropped media from the Replay Log", () => {
  /**
   * TEST_SCENARIO: A busy Session the runtime still holds in memory, where a
   * user pasted an image larger than the whole log cap between two prompts.
   * The in-memory log dropped the bytes, but the Replay Log has them, so a
   * reload must show the image with every prompt around it.
   */
  it("should show a pasted image larger than the log cap after a reload of a warm Session", async () => {
    const { files } = replayLogs();
    const world = createWorld({ replayLogs: files });
    pasteBetweenPrompts(world, LARGE_IMAGE);

    const bob = world.connect();
    bob.send(load(1));
    await answered(bob, 1);

    expect(shown(bob)).toEqual([
      { text: "before" },
      { image: LARGE_IMAGE },
      { text: "look" },
      { text: "after" },
    ]);
  });

  /**
   * TEST_SCENARIO: The same warm Session opened the way the chat opens it,
   * with only the newest tail. The tail holds the dropped image, so it must
   * carry the bytes too.
   */
  it("should show the dropped image in the tail of a warm Session", async () => {
    const { files } = replayLogs();
    const world = createWorld({ replayLogs: files, replayTailEvents: 100 });
    pasteBetweenPrompts(world, LARGE_IMAGE);

    const bob = world.connect();
    bob.send(load(1, { tail: true }));
    await answered(bob, 1);

    expect(shown(bob)).toContainEqual({ image: LARGE_IMAGE });
    expect(textsOf(bob)).not.toContain(PLACEHOLDER);
  });

  /**
   * TEST_SCENARIO: A cold load where the harness replays an image larger
   * than the log cap. The fill writes the Replay Log before the log drops
   * the bytes, so the waiting viewer and a later viewer both get the image.
   */
  it("should show an oversized image from a cold harness replay, and on the next load", async () => {
    const { files } = replayLogs();
    const world = createWorld({ replayLogs: files });
    const bob = world.connect();
    bob.send(frames.loadSession(1, SESSION));
    await settle();

    world.harness().emit(frames.agentMessage(SESSION, "m1", "m1"));
    world.harness().emit(imageUpdate(LARGE_IMAGE));
    world.harness().emit(frames.agentMessage(SESSION, "m2", "m2"));
    world
      .harness()
      .replyTo("session/load", { sessionId: SESSION, modes: null });
    await answered(bob, 1);

    const expected = [{ text: "m1" }, { image: LARGE_IMAGE }, { text: "m2" }];
    expect(shown(bob)).toEqual(expected);

    const carol = world.connect();
    carol.send(frames.loadSession(1, SESSION));
    await answered(carol, 1);
    expect(shown(carol)).toEqual(expected);
  });

  /**
   * TEST_SCENARIO: The dropped image sits above the replayed tail, so the
   * viewer reaches it by paging older history. The page must carry the
   * bytes.
   */
  it("should show the dropped image on a page of older history", async () => {
    const { files } = replayLogs();
    const world = createWorld({ replayLogs: files, replayTailEvents: 3 });
    pasteBetweenPrompts(world, LARGE_IMAGE);

    const bob = world.connect();
    bob.send(load(1, { tail: true }));
    await answered(bob, 1);
    let older = olderOf(bob, 1);
    expect(older).toBeDefined();

    const paged: Shown[] = [];
    for (let id = 2; older !== undefined && id < 20; id++) {
      const pager = world.connect();
      pager.send(load(id, { replayBefore: older }));
      await answered(pager, id);
      paged.push(...shown(pager));
      older = olderOf(pager, id);
    }
    expect(paged).toContainEqual({ image: LARGE_IMAGE });
    expect(paged.map((s) => s.text)).not.toContain(PLACEHOLDER);
  });

  /**
   * TEST_SCENARIO: The Replay Log no longer holds the entry — here its folder
   * is gone, as after a dropped file. Only then does the reload show the
   * placeholder, and the text around it stays.
   */
  it("should keep the placeholder when the Replay Log no longer holds the entry", async () => {
    const { files, dir } = replayLogs();
    const world = createWorld({ replayLogs: files });
    pasteBetweenPrompts(world, LARGE_IMAGE);
    await settle();
    rmSync(dir, { recursive: true, force: true });

    const bob = world.connect();
    bob.send(load(1));
    await answered(bob, 1);

    expect(textsOf(bob)).toEqual(["before", PLACEHOLDER, "look", "after"]);
  });
});
