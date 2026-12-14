import { closeSync, existsSync, fstatSync, openSync, readSync } from "node:fs";
import { mkdir, open, rm, stat, type FileHandle } from "node:fs/promises";
import { join } from "node:path";

import {
  createReplayMerger,
  type MergedLine,
  type ReplayMerger,
} from "../domain/replay-merge.js";

type OnWritten = (position: number) => void;

/* UNIT_BOUNDARY_DESCRIPTION: the Replay Log's format version. Files of an earlier version read as absent, so each such session's next open rebuilds its log whole from the harness's own history, once. Version 1 files could have missed lines a harness lease closed the file under; version 2 is written by the agent's one Session Transcript. */
const FORMAT_VERSION = 2;
const READ_CHUNK_BYTES = 64 * 1024;
const HEADER_MAX_BYTES = 4 * 1024;
const DEFAULT_MAX_QUEUED_BYTES = 4 * 1024 * 1024;
const LINE_WEIGHT_SHARE = 8;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;

export interface ReplayLine {
  position: number;
  line: string;
}

export interface ReplayRead {
  epoch: string;
  lines: ReplayLine[];
  firstPosition: number;
  atStart: boolean;
  bytesRead: number;
}

export interface ReplayReadLimits {
  maxLines: number;
  maxBytes: number;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The Session Transcript's durable copy: one JSONL file
 * per session under the runtime's `.platform/replay/`, a header line naming
 * the format version and the epoch, then every logged line in order, a message's
 * streamed text chunks merged into one line. Writes are queued per session and
 * never throw into the caller: a failed write deletes the file and logs, since a
 * partial file must never be served. A session whose writes queue up past
 * 4 MB, a disk that has stalled or cannot keep up, stops writing and drops its
 * file the same way (a replayed history is written in one burst and is not
 * counted, since it was already held in memory as the fill), so the live chat never waits on the disk and the runtime's
 * memory never grows with the backlog. One line counts for at most an eighth of
 * that limit, so a pasted image larger than it, or a few in a row, are still
 * written, while a disk that has stopped still trips the limit. A line can
 * also be read back at once at a position its write reported, as the Session
 * Transcript reads the image bytes it dropped from memory; the read names the
 * epoch it expects, so a file started over since answers nothing. Reads go backwards from the end, or from a
 * position, in fixed-size chunks and stop at the limit, so what a page costs
 * does not grow with the file. A position is a line's byte offset, and a page's
 * oldest position is the cursor for the page before it. Only bytes that end in a
 * newline count as a line, so a write still in progress at the end is never
 * served, and a file reopened to append is first cut back to its last whole
 * line, so a write a crash cut off is never glued to the next one. A file whose
 * header does not parse, or whose version is unknown, reads as absent. A remove, or a failed write, stops all writes to the file
 * until the session's file is started again. A line written to a file that was
 * closed and not reopened counts as a failed write, never as a skipped one, so
 * the file is dropped and logged rather than silently left behind its session.
 * One Session Transcript per agent writes every file, so a file has one writer.
 * A line's position is planned when its write is queued, not when the write
 * lands: the caller learns it at once, and a write that would land elsewhere
 * fails the file. A file resumed after the session was read from it must
 * still be that file, with the epoch the read saw and, when the caller names
 * it, the end the read saw: one gone, started over or grown meanwhile is
 * dropped, since appending to it would leave a file that holds only part of
 * the history.
 */
export interface ReplayLogs {
  start(sessionId: string, epoch: string): void;
  resume(sessionId: string, epoch?: string, end?: number): void;
  append(
    sessionId: string,
    line: string,
    onWritten?: OnWritten,
    replayed?: boolean,
  ): void;
  flush(sessionId: string, opts?: { sync?: boolean }): Promise<void>;
  written(sessionId: string): Promise<void>;
  close(sessionId: string): Promise<void>;
  closeAll(): Promise<void>;
  isWritable(sessionId: string): boolean;
  hasFile(sessionId: string): boolean;
  lastWrittenAt(sessionId: string): Promise<string | null>;
  remove(sessionId: string): Promise<void>;
  readTail(
    sessionId: string,
    limits: ReplayReadLimits,
  ): Promise<ReplayRead | null>;
  readAll(sessionId: string): Promise<ReplayRead | null>;
  readLineSync(
    sessionId: string,
    epoch: string,
    position: number,
  ): string | null;
  readBefore(
    sessionId: string,
    position: number,
    limits: ReplayReadLimits,
  ): Promise<ReplayRead | null>;
  readAfter(
    sessionId: string,
    position: number,
    limits: ReplayReadLimits & {
      until?: number;
      keep?: (line: string) => boolean;
    },
  ): Promise<ReplayRead | null>;
}

interface FileState {
  merger: ReplayMerger<OnWritten>;
  queue: Promise<void>;
  handle: FileHandle | null;
  size: number;
  planned: number | null;
  unplannedBytes: number;
  queuedBytes: number;
  writable: boolean;
  removed?: boolean;
}

export function createReplayLogStore(opts: {
  dir: string;
  log?: (msg: string) => void;
  maxQueuedBytes?: number;
}): ReplayLogs {
  const maxQueuedBytes = opts.maxQueuedBytes ?? DEFAULT_MAX_QUEUED_BYTES;
  const states = new Map<string, FileState>();

  const pathOf = (sessionId: string): string | null =>
    SAFE_ID.test(sessionId) ? join(opts.dir, `${sessionId}.jsonl`) : null;

  function stateOf(sessionId: string): FileState {
    let state = states.get(sessionId);
    if (!state) {
      state = {
        merger: createReplayMerger<OnWritten>(),
        queue: Promise.resolve(),
        handle: null,
        size: 0,
        planned: null,
        unplannedBytes: 0,
        queuedBytes: 0,
        writable: false,
      };
      states.set(sessionId, state);
    }
    return state;
  }

  function enqueue(
    sessionId: string,
    state: FileState,
    step: () => Promise<void>,
  ): Promise<void> {
    state.queue = state.queue.then(step).catch(async (error: unknown) => {
      state.writable = false;
      await releaseHandle(state);
      const path = pathOf(sessionId);
      if (path) await rm(path, { force: true }).catch(() => {});
      opts.log?.(
        `replay log for ${sessionId} dropped after a failed write: ${String(error)}`,
      );
    });
    return state.queue;
  }

  async function releaseHandle(state: FileState): Promise<void> {
    const handle = state.handle;
    state.handle = null;
    await handle?.close().catch(() => {});
  }

  function writeLines(
    sessionId: string,
    state: FileState,
    lines: MergedLine<OnWritten>[],
    replayed = false,
  ) {
    if (lines.length === 0 || !state.writable) return;
    const data = lines.map(({ line }) => `${line}\n`).join("");
    const bytes = replayed
      ? 0
      : Math.min(Buffer.byteLength(data), maxQueuedBytes / LINE_WEIGHT_SHARE);
    if (!replayed && state.queuedBytes + bytes > maxQueuedBytes) {
      state.writable = false;
      opts.log?.(
        `replay log for ${sessionId} dropped: ${String(state.queuedBytes)} bytes wait for a disk that does not keep up`,
      );
      void enqueue(sessionId, state, async () => {
        await releaseHandle(state);
        const path = pathOf(sessionId);
        if (path) await rm(path, { force: true });
      });
      return;
    }
    state.queuedBytes += bytes;
    const length = Buffer.byteLength(data);
    const at = state.planned;
    if (at === null) {
      state.unplannedBytes += length;
    } else {
      assignPositions(lines, at);
      state.planned = at + length;
    }
    void enqueue(sessionId, state, async () => {
      try {
        if (!state.writable) return;
        if (!state.handle)
          throw new Error("its file was closed while lines were still written");
        if (at !== null && state.size !== at)
          throw new Error(
            `its lines were planned at ${String(at)} but the file ends at ${String(state.size)}`,
          );
        const from = state.size;
        await state.handle.write(data);
        if (at === null) assignPositions(lines, from);
        state.size = from + length;
      } finally {
        state.queuedBytes -= bytes;
      }
    });
  }

  function assignPositions(lines: MergedLine<OnWritten>[], from: number): void {
    let position = from;
    for (const { line, tags } of lines) {
      for (const onWritten of tags) onWritten(position);
      position += Buffer.byteLength(line) + 1;
    }
  }

  async function wholeLinesEnd(handle: FileHandle): Promise<number> {
    const size = (await handle.stat()).size;
    let end = size;
    const chunk = Buffer.alloc(READ_CHUNK_BYTES);
    while (end > 0) {
      const from = Math.max(0, end - chunk.length);
      const { bytesRead } = await handle.read(chunk, 0, end - from, from);
      const at = chunk.subarray(0, bytesRead).lastIndexOf(0x0a);
      if (at >= 0) {
        const whole = from + at + 1;
        if (whole < size) await handle.truncate(whole);
        return whole;
      }
      end = from;
    }
    return size;
  }

  async function readHeader(
    handle: FileHandle,
  ): Promise<{ epoch: string; end: number; bytes: number } | null> {
    const buf = Buffer.alloc(HEADER_MAX_BYTES);
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    const newline = buf.subarray(0, bytesRead).indexOf(0x0a);
    if (newline < 0) return null;
    try {
      const header = JSON.parse(buf.subarray(0, newline).toString("utf8")) as {
        v?: unknown;
        epoch?: unknown;
      };
      if (header.v !== FORMAT_VERSION || typeof header.epoch !== "string")
        return null;
      return { epoch: header.epoch, end: newline + 1, bytes: bytesRead };
    } catch {
      return null;
    }
  }

  async function readBackwards(
    sessionId: string,
    before: number | null,
    limits: ReplayReadLimits,
  ): Promise<ReplayRead | null> {
    const path = pathOf(sessionId);
    if (!path) return null;
    await states.get(sessionId)?.queue;
    let handle: FileHandle;
    try {
      handle = await open(path, "r");
    } catch {
      return null;
    }
    try {
      const header = await readHeader(handle);
      if (!header) return null;
      const size = (await handle.stat()).size;
      const end = Math.min(before ?? size, size);
      if (end < header.end) return null;
      let bytesRead = header.bytes;
      const lines: ReplayLine[] = [];
      let lineBytes = 0;
      const full = () =>
        lines.length >= limits.maxLines ||
        (lines.length > 0 && lineBytes >= limits.maxBytes);
      let carry = Buffer.alloc(0);
      let cursor = end;
      let firstPosition = end;
      const take = (buf: Buffer, from: number, start: number, stop: number) => {
        if (stop <= start || buf[stop - 1] !== 0x0a) return;
        lines.push({
          position: from + start,
          line: buf.subarray(start, stop - 1).toString("utf8"),
        });
        lineBytes += stop - start;
        firstPosition = from + start;
      };
      while (cursor > header.end && !full()) {
        const from = Math.max(header.end, cursor - READ_CHUNK_BYTES);
        const chunk = Buffer.alloc(cursor - from);
        await handle.read(chunk, 0, chunk.length, from);
        bytesRead += chunk.length;
        const buf = carry.length > 0 ? Buffer.concat([chunk, carry]) : chunk;
        let stop = buf.length;
        for (let i = chunk.length - 1; i >= 0 && !full(); i--) {
          if (buf[i] !== 0x0a) continue;
          take(buf, from, i + 1, stop);
          stop = i + 1;
        }
        cursor = from;
        if (full()) break;
        if (cursor === header.end) {
          take(buf, from, 0, stop);
          firstPosition = header.end;
          break;
        }
        carry = Buffer.from(buf.subarray(0, stop));
      }
      lines.reverse();
      return {
        epoch: header.epoch,
        lines,
        firstPosition,
        atStart: firstPosition <= header.end,
        bytesRead,
      };
    } finally {
      await handle.close().catch(() => {});
    }
  }

  async function readForwards(
    sessionId: string,
    after: number,
    limits: ReplayReadLimits & {
      until?: number;
      keep?: (line: string) => boolean;
    },
  ): Promise<ReplayRead | null> {
    const path = pathOf(sessionId);
    if (!path) return null;
    await states.get(sessionId)?.queue;
    let handle: FileHandle;
    try {
      handle = await open(path, "r");
    } catch {
      return null;
    }
    try {
      const header = await readHeader(handle);
      if (!header) return null;
      const size = (await handle.stat()).size;
      const end = Math.min(limits.until ?? size, size);
      const skipFirst = after >= header.end;
      let cursor = Math.max(after, header.end);
      let bytesRead = header.bytes;
      let carry = Buffer.alloc(0);
      let carryAt = cursor;
      let skipping = skipFirst;
      const lines: ReplayLine[] = [];
      let lineBytes = 0;
      const full = () =>
        lines.length >= limits.maxLines ||
        (lines.length > 0 && lineBytes >= limits.maxBytes);
      while (cursor < end && !full()) {
        const length = Math.min(READ_CHUNK_BYTES, end - cursor);
        const chunk = Buffer.alloc(length);
        const { bytesRead: got } = await handle.read(chunk, 0, length, cursor);
        if (got === 0) break;
        bytesRead += got;
        const buf = Buffer.concat([carry, chunk.subarray(0, got)]);
        let start = 0;
        for (let i = 0; i < buf.length && !full(); i++) {
          if (buf[i] !== 0x0a) continue;
          if (skipping) skipping = false;
          else {
            const line = buf.subarray(start, i).toString("utf8");
            if (limits.keep === undefined || limits.keep(line)) {
              lines.push({ position: carryAt + start, line });
              lineBytes += i + 1 - start;
            }
          }
          start = i + 1;
        }
        carry = Buffer.from(buf.subarray(start));
        carryAt += start;
        cursor += got;
      }
      return {
        epoch: header.epoch,
        lines,
        firstPosition: lines[0]?.position ?? end,
        atStart: !skipFirst,
        bytesRead,
      };
    } finally {
      await handle.close().catch(() => {});
    }
  }

  async function close(sessionId: string): Promise<void> {
    const state = states.get(sessionId);
    if (!state) return;
    writeLines(sessionId, state, state.merger.flush());
    await enqueue(sessionId, state, async () => {
      await state.handle?.sync();
      await releaseHandle(state);
    });
  }

  return {
    start(sessionId, epoch) {
      const path = pathOf(sessionId);
      const state = stateOf(sessionId);
      state.removed = false;
      state.merger = createReplayMerger<OnWritten>();
      state.writable = path !== null;
      if (!path) return;
      const header = `${JSON.stringify({ v: FORMAT_VERSION, epoch, sessionId })}\n`;
      state.planned = Buffer.byteLength(header);
      state.unplannedBytes = 0;
      void enqueue(sessionId, state, async () => {
        await releaseHandle(state);
        await mkdir(opts.dir, { recursive: true });
        state.handle = await open(path, "w");
        await state.handle.write(header);
        state.size = Buffer.byteLength(header);
      });
    },

    resume(sessionId, epoch, end) {
      const path = pathOf(sessionId);
      const state = stateOf(sessionId);
      state.merger = createReplayMerger<OnWritten>();
      state.writable = path !== null;
      if (!path) return;
      state.planned = end ?? null;
      state.unplannedBytes = 0;
      void enqueue(sessionId, state, async () => {
        await releaseHandle(state);
        const probe = await open(path, "r+").catch(() => null);
        let same = false;
        let size = 0;
        try {
          const header = probe ? await readHeader(probe) : null;
          same = header !== null && (epoch ?? header.epoch) === header.epoch;
          size = probe && same ? await wholeLinesEnd(probe) : 0;
          if (end !== undefined && size !== end) same = false;
        } finally {
          await probe?.close().catch(() => {});
        }
        if (same) {
          state.handle = await open(path, "a");
          state.size = size;
          if (state.planned === null) {
            state.planned = size + state.unplannedBytes;
            state.unplannedBytes = 0;
          }
          return;
        }
        state.writable = false;
        await rm(path, { force: true });
        opts.log?.(
          `replay log for ${sessionId} dropped: it changed since the session was read from it`,
        );
      });
    },

    append(sessionId, line, onWritten, replayed = false) {
      const state = states.get(sessionId);
      if (!state?.writable) return;
      writeLines(
        sessionId,
        state,
        state.merger.push(line, onWritten),
        replayed,
      );
    },

    flush(sessionId, flushOpts) {
      const state = states.get(sessionId);
      if (!state) return Promise.resolve();
      writeLines(sessionId, state, state.merger.flush());
      if (!flushOpts?.sync) return state.queue;
      return enqueue(sessionId, state, async () => {
        await state.handle?.sync();
      });
    },

    written(sessionId) {
      return states.get(sessionId)?.queue ?? Promise.resolve();
    },

    close,

    isWritable(sessionId) {
      return states.get(sessionId)?.writable === true;
    },

    hasFile(sessionId) {
      const path = pathOf(sessionId);
      return (
        path !== null &&
        states.get(sessionId)?.removed !== true &&
        existsSync(path)
      );
    },

    async lastWrittenAt(sessionId) {
      const path = pathOf(sessionId);
      if (!path) return null;
      const info = await stat(path).catch(() => null);
      return info ? info.mtime.toISOString() : null;
    },

    async closeAll() {
      await Promise.all([...states.keys()].map((id) => close(id)));
    },

    async remove(sessionId) {
      const state = stateOf(sessionId);
      state.writable = false;
      state.removed = true;
      state.merger = createReplayMerger<OnWritten>();
      const path = pathOf(sessionId);
      await enqueue(sessionId, state, async () => {
        await releaseHandle(state);
        if (path) await rm(path, { force: true });
      });
    },

    readTail(sessionId, limits) {
      return readBackwards(sessionId, null, limits);
    },

    readBefore(sessionId, position, limits) {
      return readBackwards(sessionId, position, limits);
    },

    readAfter(sessionId, position, limits) {
      return readForwards(sessionId, position, limits);
    },

    readAll(sessionId) {
      return readBackwards(sessionId, null, {
        maxLines: Number.MAX_SAFE_INTEGER,
        maxBytes: Number.MAX_SAFE_INTEGER,
      });
    },

    readLineSync(sessionId, epoch, position) {
      const path = pathOf(sessionId);
      if (!path) return null;
      let fd: number;
      try {
        fd = openSync(path, "r");
      } catch {
        return null;
      }
      try {
        return lineAtSync(fd, epoch, position);
      } catch {
        return null;
      } finally {
        closeSync(fd);
      }
    },
  };
}

function lineAtSync(
  fd: number,
  epoch: string,
  position: number,
): string | null {
  const head = Buffer.alloc(HEADER_MAX_BYTES);
  const headBytes = readSync(fd, head, 0, head.length, 0);
  const newline = head.subarray(0, headBytes).indexOf(0x0a);
  if (newline < 0 || position <= newline) return null;
  const header = JSON.parse(head.subarray(0, newline).toString("utf8")) as {
    v?: unknown;
    epoch?: unknown;
  };
  if (header.v !== FORMAT_VERSION || header.epoch !== epoch) return null;
  const size = fstatSync(fd).size;
  const parts: Buffer[] = [];
  for (let at = position; at < size;) {
    const chunk = Buffer.alloc(Math.min(READ_CHUNK_BYTES, size - at));
    const read = readSync(fd, chunk, 0, chunk.length, at);
    if (read === 0) return null;
    const end = chunk.subarray(0, read).indexOf(0x0a);
    if (end >= 0) {
      parts.push(chunk.subarray(0, end));
      return Buffer.concat(parts).toString("utf8");
    }
    parts.push(chunk.subarray(0, read));
    at += read;
  }
  return null;
}
