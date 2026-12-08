import type {
  HistoryProvider,
  HistoryWindow,
} from "../../infrastructure/history-provider.js";
import type {
  ReplayLogs,
  ReplayRead,
} from "../../infrastructure/replay-log-store.js";
import { FILE_CURSOR, type FillSource } from "./session-transcript.js";

function idsOf(line: string): {
  message?: string;
  tool?: string;
  kind?: string;
} {
  try {
    const update = (
      JSON.parse(line) as {
        params?: {
          update?: {
            sessionUpdate?: string;
            messageId?: string;
            toolCallId?: string;
          };
        };
      }
    ).params?.update;
    return {
      kind: update?.sessionUpdate,
      message: update?.messageId,
      tool: update?.toolCallId,
    };
  } catch {
    return {};
  }
}

function notIn(known: readonly string[], lines: readonly string[]): string[] {
  const messages = new Set<string>();
  const tools = new Set<string>();
  for (const line of known) {
    const ids = idsOf(line);
    if (ids.message) messages.add(ids.message);
    if (ids.kind === "tool_call" && ids.tool) tools.add(ids.tool);
  }
  return lines.filter((line) => {
    const ids = idsOf(line);
    if (ids.message && messages.has(ids.message)) return false;
    if (ids.kind === "tool_call" && ids.tool && tools.has(ids.tool))
      return false;
    return true;
  });
}

function windowOf(read: ReplayRead): HistoryWindow {
  return {
    lines: read.lines.map((l) => l.line),
    older: read.atStart ? null : `${FILE_CURSOR}${read.firstPosition}`,
  };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The history a cold Session fills from, with its
 * Replay Log first: a tail, a page and a whole read come from the file when it
 * holds the Session, so no harness and no image reader runs and a page costs a
 * bounded read. A whole read for a fill takes the newest part that fits the
 * in-memory window and leaves the rest to pages; a reader that needs the whole
 * conversation asks for all of it. Without a file there is no window: a tail
 * or a page answers nothing, so the fill reads the whole history once from the
 * image's session-history provider, or the harness loads the Session, and that
 * whole replay writes a new Replay Log. It tells the Session Transcript where
 * each fill came from: a fill from the file keeps the file and appends to it,
 * and a whole replay starts it over. A Session the harness has not stored yet is
 * never served from the file, so its first turn still reaches the harness and
 * the unstored-Session recovery still runs. A file can be behind the harness's
 * own history, when a fault kept lines from it. So a fill from the file asks
 * the harness's reader, when it has one, for the messages newer than the
 * file's last write, and serves those after the file's own lines, which
 * writes them to the file too; a message or tool call the file's lines
 * already hold is not served twice. That reader answers at once when its
 * history is no newer than the file, so a file in sync costs a stat, and a
 * reader that fails or is slow leaves the file served as it is. Each repair
 * is logged.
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
    epoch?: string,
  ) => void;
  log?: (msg: string) => void;
}): HistoryProvider {
  const { files, inner } = opts;
  const fromFile = (sessionId: string) => !opts.unstored(sessionId);
  const missingFrom = async (
    sessionId: string,
    read: ReplayRead,
  ): Promise<string[]> => {
    if (!inner?.missingAfter) return [];
    const after = await files.lastWrittenAt(sessionId).catch(() => null);
    if (after === null) return [];
    const found = await inner.missingAfter(sessionId, after).catch(() => null);
    if (found === null || found.length === 0) return [];
    const missing = notIn(
      read.lines.map((l) => l.line),
      found,
    );
    if (missing.length > 0)
      opts.log?.(
        `replay log for ${sessionId} was behind its harness history since ${after}: appending ${String(missing.length)} lines`,
      );
    return missing;
  };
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
          const missing = await missingFrom(sessionId, newest);
          opts.onSource(
            sessionId,
            "file",
            newest.lines,
            !newest.atStart,
            newest.epoch,
          );
          return [...newest.lines.map((l) => l.line), ...missing];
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
          const missing = await missingFrom(sessionId, tail);
          opts.onSource(sessionId, "file", tail.lines, false, tail.epoch);
          const window = windowOf(tail);
          return { ...window, lines: [...window.lines, ...missing] };
        }
      }
      return null;
    },

    ...(inner?.warm && { warm: () => inner.warm?.() }),
  };
}
