import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createReplayLogStore } from "../replay-log-store.js";

/**
 * TEST_OVERVIEW: what a page of a session's replay log costs to read must
 * not grow with the file, the property "a session opens as fast at any length"
 * rests on. A page from the end and a page before a position read a bounded
 * number of bytes on a small and on a 100 MB file, and the pages, joined back
 * to the start, are the whole file in order. A half-written last line is never
 * served, and a file with an unknown header reads as absent. A line larger
 * than the write-queue limit is still written, and a line is read back at the
 * position its write reported, only from the file epoch the reader names.
 */

const PAGE = { maxLines: 200, maxBytes: 2 * 1024 * 1024 };

function updateLine(i: number, text: string): string {
  return JSON.stringify({
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId: "s",
      update: { sessionUpdate: "tool_call_update", toolCallId: `t${i}`, text },
    },
  });
}

describe("replay log store", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "replay-logs-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  async function fill(sessionId: string, lines: number, blobEvery: number) {
    const store = createReplayLogStore({ dir });
    store.start(sessionId, `epoch-${sessionId}`);
    await store.flush(sessionId);
    const blob = "A".repeat(1024 * 1024);
    let batch = "";
    for (let i = 0; i < lines; i++) {
      const text = blobEvery > 0 && i % blobEvery === 0 ? blob : `line ${i}`;
      batch += `${updateLine(i, text)}\n`;
      if (batch.length > 8 * 1024 * 1024) {
        appendFileSync(join(dir, `${sessionId}.jsonl`), batch);
        batch = "";
      }
    }
    appendFileSync(join(dir, `${sessionId}.jsonl`), batch);
    await store.close(sessionId);
    return store;
  }

  it("reads a tail page with the same bounded cost from a small and a 100 MB file", async () => {
    const small = await fill("small", 5_000, 0);
    const large = await fill("large", 600_000, 6_000);
    expect(readFileSync(join(dir, "large.jsonl")).length).toBeGreaterThan(
      100 * 1024 * 1024,
    );

    const smallTail = await small.readTail("small", PAGE);
    const largeTail = await large.readTail("large", PAGE);

    expect(smallTail?.lines).toHaveLength(200);
    expect(largeTail?.lines).toHaveLength(200);
    expect(largeTail?.epoch).toBe("epoch-large");
    const bound = 200 * 200 + 2 * 64 * 1024 + 4 * 1024;
    expect(smallTail!.bytesRead).toBeLessThan(bound);
    expect(largeTail!.bytesRead).toBeLessThan(bound);

    const before = await large.readBefore(
      "large",
      largeTail!.firstPosition,
      PAGE,
    );
    expect(before?.lines).toHaveLength(200);
    expect(before!.bytesRead).toBeLessThan(bound);
  }, 60_000);

  it("pages back to the first line, in order, through lines larger than a read chunk", async () => {
    const store = await fill("paged", 3_000, 500);
    const seen: string[] = [];
    let page = await store.readTail("paged", {
      maxLines: 64,
      maxBytes: 1 << 20,
    });
    while (page) {
      seen.unshift(...page.lines.map((l) => l.line));
      if (page.atStart) break;
      page = await store.readBefore("paged", page.firstPosition, {
        maxLines: 64,
        maxBytes: 1 << 20,
      });
    }
    const whole = readFileSync(join(dir, "paged.jsonl"), "utf8")
      .split("\n")
      .slice(1, -1);
    expect(seen).toEqual(whole);
  });

  it("never serves a half-written last line, and reads an unknown header as absent", async () => {
    const store = await fill("cut", 10, 0);
    appendFileSync(join(dir, "cut.jsonl"), '{"jsonrpc":"2.0","meth');
    const tail = await store.readTail("cut", PAGE);
    expect(tail?.lines).toHaveLength(10);
    expect(tail?.lines.at(-1)?.line).toBe(updateLine(9, "line 9"));

    appendFileSync(join(dir, "odd.jsonl"), '{"v":99,"epoch":"x"}\n');
    expect(await store.readTail("odd", PAGE)).toBeNull();
  });

  // TEST_SCENARIO: a file the first version of the store wrote may have missed lines without saying so; it reads as absent, so its session's next open rebuilds the history whole.
  it("reads a file of the first format as absent", async () => {
    const store = createReplayLogStore({ dir });
    appendFileSync(
      join(dir, "v1.jsonl"),
      `{"v":1,"epoch":"e1","sessionId":"v1"}\n${updateLine(0, "kept")}\n`,
    );
    expect(await store.readTail("v1", PAGE)).toBeNull();
  });

  // TEST_SCENARIO: a session read from its file under one epoch resumes appending only to that file; one started over meanwhile is dropped, so live lines never extend a file that lacks the history before them.
  it("drops a file that started over since the session was read from it", async () => {
    const store = createReplayLogStore({ dir });
    store.start("r", "e1");
    store.append("r", updateLine(0, "first"));
    await store.close("r");
    store.start("r", "e2");
    await store.close("r");

    store.resume("r", "e1");
    store.append("r", updateLine(1, "live"));
    await store.flush("r");
    expect(store.isWritable("r")).toBe(false);
    expect(await store.readTail("r", PAGE)).toBeNull();
  });

  it("merges a message's streamed chunks into one line and deletes the file on remove", async () => {
    const store = createReplayLogStore({ dir });
    store.start("m", "e1");
    const chunk = (text: string) =>
      JSON.stringify({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: "m",
          update: {
            sessionUpdate: "agent_message_chunk",
            messageId: "msg-1",
            content: { type: "text", text },
          },
        },
      });
    for (const t of ["Hel", "lo ", "world"]) store.append("m", chunk(t));
    store.append("m", updateLine(1, "after"));
    await store.flush("m", { sync: true });

    const tail = await store.readTail("m", PAGE);
    expect(tail?.lines.map((l) => l.line)).toEqual([
      chunk("Hello world"),
      updateLine(1, "after"),
    ]);

    await store.remove("m");
    expect(await store.readTail("m", PAGE)).toBeNull();
    store.append("m", updateLine(2, "dropped"));
    expect(await store.readTail("m", PAGE)).toBeNull();
  });

  it("keeps a single line larger than the queue limit, and reads it back at its position", async () => {
    const store = createReplayLogStore({ dir, maxQueuedBytes: 1024 });
    store.start("big", "e1");
    const positions: number[] = [];
    const big = updateLine(0, "B".repeat(64 * 1024));
    store.append("big", updateLine(1, "before"));
    store.append("big", big, (position) => positions.push(position));
    store.append("big", updateLine(2, "after"));
    await store.flush("big");

    expect(store.isWritable("big")).toBe(true);
    expect(store.readLineSync("big", "e1", positions[0]!)).toBe(big);
    expect(store.readLineSync("big", "e2", positions[0]!)).toBeNull();
    await store.close("big");
  });
});
