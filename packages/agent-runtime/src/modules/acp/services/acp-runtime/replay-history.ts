import type {
  HistoryProvider,
  HistoryWindow,
} from "../../infrastructure/history-provider.js";
import type {
  ReplayLogs,
  ReplayRead,
} from "../../infrastructure/replay-log-store.js";
import { FILE_CURSOR, type FillSource } from "./session-transcript.js";

function windowOf(read: ReplayRead): HistoryWindow {
  return {
    lines: read.lines.map((l) => l.line),
    older: read.atStart ? null : `${FILE_CURSOR}${read.firstPosition}`,
  };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The history a cold Session fills from, with its
 * Replay Log first: a tail, a page and a whole read come from the file
 * when it holds the Session, so no harness and no image reader runs and a page
 * costs a bounded read; a whole read for a fill takes the newest part that
 * fits the in-memory window and leaves the rest to pages, and a reader that
 * needs the whole conversation asks for all of it. Without a file, it asks the image's session-history
 * provider, and without one of those it answers nothing, so the harness loads
 * the Session as before. It tells the Session Transcript where each fill came
 * from: a fill from the file keeps the file and appends to it, a whole replay
 * starts the file over, and a window from the image's provider drops it, since
 * a file must never hold only part of a history. A Session the harness has not
 * stored yet is never served from the file, so its first turn still reaches
 * the harness and the unstored-Session recovery still runs.
 */
export function withReplayLog(opts: {
  files: ReplayLogs;
  inner?: HistoryProvider;
  pageBytes: number;
  unstored: (sessionId: string) => boolean;
  wholeReads?: "newest" | "all";
  onSource: (
    sessionId: string,
    source: FillSource,
    positions?: readonly { position: number; line: string }[],
    older?: boolean,
  ) => void;
}): HistoryProvider {
  const { files, inner } = opts;
  const fromFile = (sessionId: string) => !opts.unstored(sessionId);
  return {
    async fetch(sessionId) {
      if (fromFile(sessionId)) {
        const newest = await (
          opts.wholeReads === "all"
            ? files.readAll(sessionId)
            : files.readTail(sessionId, {
                maxLines: Number.MAX_SAFE_INTEGER,
                maxBytes: opts.pageBytes,
              })
        ).catch(() => null);
        if (newest && newest.lines.length > 0) {
          opts.onSource(sessionId, "file", newest.lines, !newest.atStart);
          return newest.lines.map((l) => l.line);
        }
      }
      const lines = inner ? await inner.fetch(sessionId) : null;
      if (lines !== null) opts.onSource(sessionId, "whole");
      return lines;
    },

    async window(sessionId, ask) {
      const limits = { maxLines: ask.frames, maxBytes: opts.pageBytes };
      if (ask.before?.startsWith(FILE_CURSOR)) {
        const position = Number(ask.before.slice(FILE_CURSOR.length));
        if (!Number.isInteger(position) || position < 0) return null;
        const page = await files
          .readBefore(sessionId, position, limits)
          .catch(() => null);
        return page ? windowOf(page) : null;
      }
      if (ask.before === undefined && fromFile(sessionId)) {
        const tail = await files.readTail(sessionId, limits).catch(() => null);
        if (tail && tail.lines.length > 0) {
          opts.onSource(sessionId, "file", tail.lines);
          return windowOf(tail);
        }
      }
      if (!inner?.window) return null;
      const window = await inner.window(sessionId, ask);
      if (window !== null && ask.before === undefined)
        opts.onSource(sessionId, "window");
      return window;
    },

    ...(inner?.warm && { warm: () => inner.warm?.() }),
  };
}
