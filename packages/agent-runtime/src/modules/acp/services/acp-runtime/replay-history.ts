import type {
  HistoryProvider,
  HistoryWindow,
} from "../../infrastructure/history-provider.js";
import type {
  ReplayLogs,
  ReplayRead,
} from "../../infrastructure/replay-log-store.js";
import { framesNotIn } from "../../domain/replay-dedupe.js";
import {
  waitingFromLog,
  type WaitingPrompt,
} from "../../domain/queue-records.js";
import { endsMidTurn } from "../../domain/turn-lines.js";
import { FILE_CURSOR, type FillSource } from "./session-transcript.js";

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
 * is logged. A file whose last turn has a start and no end was cut off while
 * that turn ran: with a reader the check above repairs it, and with none the
 * file is not served and the Session is rebuilt once from the harness under a
 * new epoch, the prompts it left waiting handed on first so the rebuild does
 * not lose them. A file that ended between turns is never rebuilt.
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
  onWaiting?: (sessionId: string, waiting: WaitingPrompt[]) => void;
}): HistoryProvider {
  const { files, inner } = opts;
  const fromFile = (sessionId: string) => !opts.unstored(sessionId);
  const rebuilding = new Set<string>();
  const cutOff = async (
    sessionId: string,
    read: ReplayRead,
  ): Promise<"serve" | "rebuild"> => {
    if (!endsMidTurn(read.lines.map((l) => l.line))) return "serve";
    if (inner?.missingAfter) {
      opts.log?.(
        `replay log for ${sessionId} ends in a turn with no end: checking it against the harness history`,
      );
      return "serve";
    }
    opts.log?.(
      `replay log for ${sessionId} ends in a turn with no end and no reader can check it: rebuilding it once from the harness`,
    );
    const whole = await files.readAll(sessionId).catch(() => null);
    if (whole)
      opts.onWaiting?.(
        sessionId,
        waitingFromLog(whole.lines.map((l) => l.line)),
      );
    return "rebuild";
  };
  const missingFrom = async (
    sessionId: string,
    read: ReplayRead,
  ): Promise<string[]> => {
    if (!inner?.missingAfter) return [];
    const after = await files.lastWrittenAt(sessionId).catch(() => null);
    if (after === null) return [];
    const found = await inner.missingAfter(sessionId, after).catch(() => null);
    if (found === null || found.length === 0) return [];
    const missing = framesNotIn(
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
      const decided = rebuilding.delete(sessionId);
      if (fromFile(sessionId) && !decided) {
        const newest = await (
          opts.wholeReads === "all"
            ? files.readAll(sessionId)
            : files.readTail(sessionId, {
                maxLines: Number.MAX_SAFE_INTEGER,
                maxBytes: opts.pageBytes,
              })
        ).catch(() => null);
        if (
          newest &&
          newest.lines.length > 0 &&
          (await cutOff(sessionId, newest)) === "serve"
        ) {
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
        const fill =
          tail && tail.lines.length > 0 ? await cutOff(sessionId, tail) : null;
        if (fill === "rebuild") rebuilding.add(sessionId);
        if (tail && fill === "serve") {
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
