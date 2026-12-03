import { createHash, randomUUID } from "node:crypto";

import { rewriteAuthError } from "../../domain/mappers.js";
import { historyTailStart, tailStart } from "../../domain/replay-tail.js";
import {
  dropInlineMedia,
  droppedIn,
  mayHoldInlineMedia,
  mediaOfHistory,
  restoreMedia,
} from "../../domain/dropped-media.js";
import type { ClientChannel } from "../../infrastructure/client-channel.js";
import { withPlatform } from "../../domain/platform-meta.js";
import { continuesRun } from "../../domain/replay-merge.js";
import type { ReplayLogs } from "../../infrastructure/replay-log-store.js";

interface LogEntry {
  seq: number;
  line: string;
  bytes: number;
  binary: boolean;
  dropped: boolean;
  filePos?: number;
}

interface SessionLog {
  generation: string;
  fileEpoch: string | null;
  entries: LogEntry[];
  nextSeq: number;
  totalBytes: number;
  truncated: boolean;
  before: string | null;
  metadata: CachedMetadata;
  persist: "all" | "live";
  replayPositions: readonly { position: number; line: string }[];
  replayAt: number;
  spilled: boolean;
}

export type FillSource = "file" | "whole";

export type CachedMetadata =
  { cached: true; value: unknown; synthetic: boolean } | { cached: false };

export interface ReplayClip {
  clipped: boolean;
  older?: string;
}

export type PageReplay = { ok: true; clip: ReplayClip } | { ok: false };

export interface ReplayOpts {
  tail?: boolean;
  replayFor?: string;
  history?: readonly string[];
}

export interface SessionFrames {
  frames: string[];
  truncated: boolean;
  partial: boolean;
  needsHistory: boolean;
}

export interface SessionTranscript {
  append(sessionId: string, line: string, turnId?: string | null): void;
  appendEcho(
    sessionId: string,
    line: string,
    originator: ClientChannel | null,
  ): void;
  appendReplay(sessionId: string, line: string): void;
  catchUp(
    channel: ClientChannel,
    sessionId: string,
    opts?: ReplayOpts,
  ): ReplayClip;
  catchUpNeedsHistory(
    channel: ClientChannel,
    sessionId: string,
    opts?: { tail?: boolean },
  ): boolean;
  replayPage(
    channel: ClientChannel,
    sessionId: string,
    cursor: string,
    opts?: { replayFor?: string; history?: readonly string[] },
  ): PageReplay;
  pageNeedsHistory(sessionId: string, cursor: string): boolean;
  advanceToTail(channel: ClientChannel, sessionId: string): void;
  continuesBefore(sessionId: string, before: string): void;
  historyStart(sessionId: string): string | null;
  historyBefore(sessionId: string, cursor: string): string | null;
  historyCursor(sessionId: string, before: string): string | null;
  replayLines(
    channel: ClientChannel,
    lines: readonly string[],
    opts?: { replayFor?: string },
  ): void;
  cacheMetadata(
    sessionId: string,
    result: unknown,
    opts?: { synthetic?: boolean },
  ): void;
  metadataOf(sessionId: string): CachedMetadata;
  lines(sessionId: string): {
    frames: string[];
    truncated: boolean;
    partial: boolean;
  };
  linesWithMedia(
    sessionId: string,
    opts?: { tail?: number; history?: readonly string[] },
  ): SessionFrames;
  settle(sessionId: string): Promise<void> | null;
  servedFromFile(sessionId: string): boolean;
  fillSource(
    sessionId: string,
    source: FillSource,
    positions?: readonly { position: number; line: string }[],
    older?: boolean,
    epoch?: string,
  ): void;
  forget(sessionId: string): void;
  discard(sessionId: string): void;
  sessionCount(): number;
  dropChannel(channel: ClientChannel): void;
  clear(): void;
}

export interface SessionTranscriptDeps {
  logBytesCap: number;
  replayTailEvents: number;
  engagedChannelsFor: (sessionId: string) => Iterable<ClientChannel>;
  files?: ReplayLogs;
}

function encodePageCursor(generation: string, seq: number): string {
  return Buffer.from(`${generation}:${seq}`, "utf8").toString("base64url");
}

const HISTORY_MARK = ":history:";
export const FILE_CURSOR = "file:";

function encodeHistoryCursor(generation: string, before: string): string {
  return Buffer.from(`${generation}${HISTORY_MARK}${before}`, "utf8").toString(
    "base64url",
  );
}

function decodePageCursor(
  cursor: string,
): { generation: string; seq: number } | null {
  const text = Buffer.from(cursor, "base64url").toString("utf8");
  const at = text.lastIndexOf(":");
  if (at <= 0) return null;
  const seq = Number(text.slice(at + 1));
  if (!Number.isInteger(seq) || seq <= 0) return null;
  return { generation: text.slice(0, at), seq };
}

function sha256Of(data: string): string {
  return createHash("sha256").update(data).digest("hex");
}

function withPlatformMeta(
  line: string,
  patch: Record<string, string | undefined>,
): string {
  if (Object.values(patch).every((value) => value === undefined)) return line;
  let frame: unknown;
  try {
    frame = JSON.parse(line);
  } catch {
    return line;
  }
  if (typeof frame !== "object" || frame === null) return line;
  return JSON.stringify(
    withPlatform(frame as Record<string, unknown>, (platform) => ({
      ...platform,
      ...patch,
    })),
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Keeps each session's message history and tracks how
 * far every attached channel has read it, so a channel that joins late or
 * reconnects receives only what it missed. Sequence numbers, the size cap,
 * eviction, and the clip accounting all stay inside. Over the cap, the
 * oldest entry still holding inline image or audio bytes first has each
 * replaced by a reference — their hash and length — and whole entries are
 * evicted only once none is left, so one large paste cannot push the text
 * history out; live fan-out still carries the bytes. A replay or a read of
 * the lines that reaches a referenced block takes its bytes from the
 * harness's own history, which the caller reads from the session-history
 * provider when catchUpNeedsHistory, pageNeedsHistory or linesWithMedia says
 * it is needed, and passes in; with no such history, or none holding those
 * bytes, the block shows as a text placeholder. lines keeps the references,
 * for a caller that reads only text and ids. A fresh viewer that opts
 * into the tail gets only the newest replayTailEvents entries, moved back so
 * the cut never splits a run of one message's chunks or parts a tool call
 * from its updates, since the client would show half a sentence or drop the
 * updates; a page is cut the same way. catchUp and replayPage report what
 * was cut — and an opaque cursor naming where the cut ends, when the older
 * range is still in the log — so the caller can put that on the load
 * response. A viewer that does not opt in replays everything the
 * log holds, clipped only by eviction. replayPage serves older ranges on
 * demand without moving any cursor. A cursor that names an entry the replay
 * log holds names its position in that file under the file's epoch, so it
 * still pages after the log is forgotten and filled again from the same file,
 * as an idle session is within seconds; any other cursor embeds the log
 * generation. Either way, a cursor minted before its file or its log was
 * (re)built is refused rather than silently paging from a renumbered
 * position. A log filled from the newest
 * part of the harness's own history continues before its first entry in
 * that history: the cut that reaches the log's start carries a history
 * cursor instead, which the caller pages from the history provider, until an
 * eviction drops the log's start and with it the continuity. When a replay carries a
 * replayFor token, every replayed frame is stamped with it, letting the
 * requesting client tell its replay apart from live fan-out on the same
 * connection. Every live entry is stamped with the wall-clock time it was
 * appended; a replayed entry keeps whatever time its source supplied and is
 * never given one here. With a files store, every logged line, its inline bytes
 * included, also goes to the session's replay log, which starts over
 * under the log's generation whenever the log is (re)built, since a fill
 * replays the whole history again.
 */
export function createSessionTranscript(
  deps: SessionTranscriptDeps,
): SessionTranscript {
  const sessionLogs = new Map<string, SessionLog>();
  const pendingSources = new Map<
    string,
    {
      source: FillSource;
      positions: readonly { position: number; line: string }[];
      older: boolean;
      epoch?: string;
    }
  >();
  const channelCursors = new Map<ClientChannel, Map<string, number>>();

  function getOrCreateLog(sessionId: string): SessionLog {
    let log = sessionLogs.get(sessionId);
    if (!log) {
      log = {
        generation: randomUUID(),
        fileEpoch: null,
        entries: [],
        nextSeq: 1,
        totalBytes: 0,
        truncated: false,
        before: null,
        metadata: { cached: false },
        persist: "all",
        replayPositions: [],
        replayAt: 0,
        spilled: false,
      };
      sessionLogs.set(sessionId, log);
      const pending = pendingSources.get(sessionId);
      pendingSources.delete(sessionId);
      const source = pending?.source;
      if (source === "file") {
        log.replayPositions = pending!.positions;
        log.spilled = pending!.older;
      }
      if (source === "file") {
        log.persist = "live";
        log.fileEpoch = pending!.epoch ?? null;
        deps.files?.resume(sessionId, pending!.epoch);
      } else if (deps.files) {
        log.fileEpoch = log.generation;
        deps.files.start(sessionId, log.generation);
      }
    }
    return log;
  }

  function appendToLog(
    sessionId: string,
    line: string,
    replayed = false,
  ): number {
    const log = getOrCreateLog(sessionId);
    const bytes = line.length;
    const seq = log.nextSeq++;
    const entry: LogEntry = {
      seq,
      line,
      bytes,
      binary: mayHoldInlineMedia(line),
      dropped: false,
    };
    if (replayed && log.persist === "live") {
      const next = log.replayPositions[log.replayAt++];
      if (next?.line === line) entry.filePos = next.position;
      else log.replayPositions = [];
    } else {
      deps.files?.append(
        sessionId,
        line,
        (position) => {
          entry.filePos = position;
        },
        replayed,
      );
    }
    log.entries.push(entry);
    log.totalBytes += bytes;
    while (log.totalBytes > deps.logBytesCap) {
      const heavy = log.entries.find((entry) => entry.binary);
      if (heavy) {
        heavy.binary = false;
        heavy.dropped = true;
        heavy.line = dropInlineMedia(heavy.line, sha256Of);
        log.totalBytes += heavy.line.length - heavy.bytes;
        heavy.bytes = heavy.line.length;
        continue;
      }
      if (log.entries.length <= 1) break;
      let evicted = log.entries.shift()!;
      log.totalBytes -= evicted.bytes;
      while (
        log.entries.length > 1 &&
        continuesRun(evicted.line, log.entries[0]!.line)
      ) {
        evicted = log.entries.shift()!;
        log.totalBytes -= evicted.bytes;
      }
      if (
        !log.truncated &&
        (log.before === null || log.before.startsWith(FILE_CURSOR))
      ) {
        log.spilled = true;
        log.before = null;
      } else {
        log.truncated = true;
        log.before = null;
        log.spilled = false;
      }
    }
    return seq;
  }

  function floorOf(sessionId: string, log: SessionLog): string | null {
    if (log.before !== null) return log.before;
    if (!log.spilled || deps.files?.isWritable(sessionId) !== true) return null;
    const position = log.entries[0]?.filePos;
    return position === undefined ? null : `${FILE_CURSOR}${position}`;
  }

  function cursorBefore(log: SessionLog, before: string): string {
    return encodeHistoryCursor(
      before.startsWith(FILE_CURSOR) && log.fileEpoch !== null
        ? log.fileEpoch
        : log.generation,
      before,
    );
  }

  function pageCursor(
    sessionId: string,
    log: SessionLog,
    first: LogEntry,
  ): string {
    return first.filePos !== undefined &&
      log.fileEpoch !== null &&
      deps.files?.isWritable(sessionId) === true
      ? encodeHistoryCursor(log.fileEpoch, `${FILE_CURSOR}${first.filePos}`)
      : encodePageCursor(log.generation, first.seq);
  }

  function olderThanLog(sessionId: string, log: SessionLog): ReplayClip {
    const floor = floorOf(sessionId, log);
    return floor === null
      ? { clipped: log.truncated || log.spilled }
      : { clipped: true, older: cursorBefore(log, floor) };
  }

  function render(
    entries: readonly LogEntry[],
    history: readonly string[] | undefined,
  ): string[] {
    const lines = entries.map((entry) => entry.line);
    if (!entries.some((entry) => entry.dropped)) return lines;
    const media =
      history === undefined
        ? new Map<string, string>()
        : mediaOfHistory(
            history,
            droppedIn(
              entries.filter((entry) => entry.dropped).map((e) => e.line),
            ),
            sha256Of,
          );
    return entries.map((entry) =>
      entry.dropped ? restoreMedia(entry.line, media) : entry.line,
    );
  }

  function catchUpPending(
    channel: ClientChannel,
    log: SessionLog,
    sessionId: string,
    tail: boolean,
  ): { current: number; pending: LogEntry[]; capped: boolean } {
    const current = cursorFor(channel, sessionId);
    let pending = log.entries.filter((entry) => entry.seq > current);
    const start =
      current === 0 && tail ? tailStart(pending, deps.replayTailEvents) : 0;
    const capped = start > 0;
    if (capped) pending = pending.slice(start);
    return { current, pending, capped };
  }

  function pageOf(
    log: SessionLog,
    cursor: string,
  ): { older: LogEntry[]; page: LogEntry[] } | null {
    const decoded = decodePageCursor(cursor);
    if (!decoded || decoded.generation !== log.generation) return null;
    const older = log.entries.filter((entry) => entry.seq < decoded.seq);
    return {
      older,
      page: older.slice(tailStart(older, deps.replayTailEvents)),
    };
  }

  function cursorFor(channel: ClientChannel, sessionId: string): number {
    const map = channelCursors.get(channel);
    return map?.get(sessionId) ?? 0;
  }

  function setCursor(
    channel: ClientChannel,
    sessionId: string,
    seq: number,
  ): void {
    let map = channelCursors.get(channel);
    if (!map) {
      map = new Map();
      channelCursors.set(channel, map);
    }
    map.set(sessionId, seq);
  }

  function fanOut(
    sessionId: string,
    line: string,
    shouldSend: (channel: ClientChannel) => boolean,
    replayed = false,
  ): void {
    const seq = appendToLog(sessionId, line, replayed);
    const out = rewriteAuthError(line);
    for (const channel of deps.engagedChannelsFor(sessionId)) {
      if (!channel.isOpen()) continue;
      if (cursorFor(channel, sessionId) >= seq) continue;
      if (shouldSend(channel)) channel.send(out);
      setCursor(channel, sessionId, seq);
    }
  }

  return {
    append(sessionId, line, turnId) {
      fanOut(
        sessionId,
        withPlatformMeta(line, {
          at: new Date().toISOString(),
          turnId: turnId ?? undefined,
        }),
        () => true,
      );
    },

    appendEcho(sessionId, line, originator) {
      fanOut(
        sessionId,
        withPlatformMeta(line, { at: new Date().toISOString() }),
        (channel) => channel !== originator,
      );
    },

    appendReplay(sessionId, line) {
      fanOut(sessionId, line, () => false, true);
    },

    fillSource(sessionId, source, positions = [], older = false, epoch) {
      if (!sessionLogs.has(sessionId))
        pendingSources.set(sessionId, { source, positions, older, epoch });
    },

    catchUpNeedsHistory(channel, sessionId, opts) {
      const log = sessionLogs.get(sessionId);
      if (!log) return false;
      return catchUpPending(
        channel,
        log,
        sessionId,
        opts?.tail ?? false,
      ).pending.some((entry) => entry.dropped);
    },

    catchUp(channel, sessionId, opts) {
      const log = sessionLogs.get(sessionId);
      if (!log) return { clipped: false };
      const { current, pending, capped } = catchUpPending(
        channel,
        log,
        sessionId,
        opts?.tail ?? false,
      );
      const lines = render(pending, opts?.history);
      let lastSeq = current;
      pending.forEach((entry, i) => {
        if (!channel.isOpen()) return;
        channel.send(
          withPlatformMeta(rewriteAuthError(lines[i]!), {
            replayFor: opts?.replayFor,
          }),
        );
        lastSeq = entry.seq;
      });
      if (lastSeq !== current) setCursor(channel, sessionId, lastSeq);
      if (current !== 0) return { clipped: false };
      if (capped) {
        return {
          clipped: true,
          older: pageCursor(sessionId, log, pending[0]!),
        };
      }
      return olderThanLog(sessionId, log);
    },

    pageNeedsHistory(sessionId, cursor) {
      const log = sessionLogs.get(sessionId);
      const planned = log ? pageOf(log, cursor) : null;
      return planned?.page.some((entry) => entry.dropped) ?? false;
    },

    replayPage(channel, sessionId, cursor, opts) {
      const log = sessionLogs.get(sessionId);
      const planned = log ? pageOf(log, cursor) : null;
      if (!log || !planned) return { ok: false };
      const { older, page } = planned;
      const first = page[0];
      if (first === undefined)
        return { ok: true, clip: olderThanLog(sessionId, log) };
      for (const line of render(page, opts?.history)) {
        if (!channel.isOpen()) break;
        channel.send(
          withPlatformMeta(rewriteAuthError(line), {
            replayFor: opts?.replayFor,
          }),
        );
      }
      if (older.length > page.length) {
        return {
          ok: true,
          clip: {
            clipped: true,
            older: pageCursor(sessionId, log, first),
          },
        };
      }
      return { ok: true, clip: olderThanLog(sessionId, log) };
    },

    continuesBefore(sessionId, before) {
      const log = sessionLogs.get(sessionId);
      if (log && !log.truncated) log.before = before;
    },

    historyStart(sessionId) {
      const log = sessionLogs.get(sessionId);
      return log ? floorOf(sessionId, log) : null;
    },

    historyBefore(sessionId, cursor) {
      const log = sessionLogs.get(sessionId);
      if (!log) return null;
      const text = Buffer.from(cursor, "base64url").toString("utf8");
      const prefix = `${log.generation}${HISTORY_MARK}`;
      if (text.startsWith(prefix) && text.length > prefix.length)
        return text.slice(prefix.length);
      const inFile = `${log.fileEpoch ?? ""}${HISTORY_MARK}${FILE_CURSOR}`;
      return log.fileEpoch !== null &&
        text.startsWith(inFile) &&
        text.length > inFile.length
        ? text.slice(inFile.length - FILE_CURSOR.length)
        : null;
    },

    historyCursor(sessionId, before) {
      const log = sessionLogs.get(sessionId);
      return log ? cursorBefore(log, before) : null;
    },

    replayLines(channel, lines, opts) {
      for (const line of lines) {
        if (!channel.isOpen()) break;
        channel.send(
          withPlatformMeta(rewriteAuthError(line), {
            replayFor: opts?.replayFor,
          }),
        );
      }
    },

    advanceToTail(channel, sessionId) {
      const entries = sessionLogs.get(sessionId)?.entries ?? [];
      const lastSeq = entries.length > 0 ? entries[entries.length - 1].seq : 0;
      setCursor(channel, sessionId, lastSeq);
    },

    cacheMetadata(sessionId, result, opts) {
      const log = getOrCreateLog(sessionId);
      const synthetic = opts?.synthetic ?? false;
      const replaceable = !log.metadata.cached || log.metadata.synthetic;
      if (replaceable && !(log.metadata.cached && synthetic)) {
        log.metadata = { cached: true, value: result, synthetic };
      }
    },

    lines(sessionId) {
      const log = sessionLogs.get(sessionId);
      if (!log) return { frames: [], truncated: false, partial: false };
      return {
        frames: log.entries.map((entry) => entry.line),
        truncated: log.truncated,
        partial: log.before !== null || log.spilled,
      };
    },

    linesWithMedia(sessionId, opts) {
      const log = sessionLogs.get(sessionId);
      if (!log)
        return {
          frames: [],
          truncated: false,
          partial: false,
          needsHistory: false,
        };
      const start =
        opts?.tail === undefined
          ? 0
          : historyTailStart(
              log.entries.map((entry) => entry.line),
              opts.tail,
            );
      const entries = log.entries.slice(start);
      return {
        frames: render(entries, opts?.history),
        truncated: log.truncated || start > 0,
        partial: log.before !== null || log.spilled,
        needsHistory: entries.some((entry) => entry.dropped),
      };
    },

    metadataOf(sessionId) {
      return sessionLogs.get(sessionId)?.metadata ?? { cached: false };
    },

    servedFromFile(sessionId) {
      return sessionLogs.get(sessionId)?.persist === "live";
    },

    settle(sessionId) {
      if (!deps.files?.isWritable(sessionId)) return null;
      const written = deps.files.flush(sessionId);
      void deps.files.flush(sessionId, { sync: true });
      return written;
    },

    forget(sessionId) {
      sessionLogs.delete(sessionId);
      pendingSources.delete(sessionId);
      for (const cursors of channelCursors.values()) cursors.delete(sessionId);
      void deps.files?.close(sessionId);
    },

    discard(sessionId) {
      sessionLogs.delete(sessionId);
      pendingSources.delete(sessionId);
      for (const cursors of channelCursors.values()) cursors.delete(sessionId);
      void deps.files?.remove(sessionId);
    },

    dropChannel(channel) {
      channelCursors.delete(channel);
    },

    sessionCount() {
      return sessionLogs.size;
    },

    clear() {
      sessionLogs.clear();
      pendingSources.clear();
      channelCursors.clear();
      void deps.files?.closeAll();
    },
  };
}
