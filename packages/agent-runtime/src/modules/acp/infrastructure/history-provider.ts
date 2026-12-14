import { createWorkerCall, DEFAULT_EXPORT_NAME } from "./module-worker.js";

export interface HistoryWindow {
  lines: string[];
  older: string | null;
}

export interface HistoryWindowAsk {
  frames: number;
  before?: string;
}

export interface HistoryProvider {
  fetch(sessionId: string): Promise<string[] | null>;
  window?(
    sessionId: string,
    ask: HistoryWindowAsk,
  ): Promise<HistoryWindow | null>;
  missingAfter?(
    sessionId: string,
    after: string,
    opts?: { cutOff?: boolean },
  ): Promise<string[] | null>;
  warm?(): void;
}

const DEFAULT_TIMEOUT_MS = 15_000;
const MISSING_TIMEOUT_MS = 5_000;

function validateLines(
  sessionId: string,
  lines: readonly string[],
): string[] | null {
  const valid: string[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    let frame: unknown;
    try {
      frame = JSON.parse(line);
    } catch {
      return null;
    }
    const f = frame as { method?: unknown; params?: { sessionId?: unknown } };
    if (f.method !== "session/update" || f.params?.sessionId !== sessionId) {
      return null;
    }
    valid.push(line);
  }
  return valid;
}

export interface WorkerHistoryProviderDeps {
  modulePath: string;
  exportName?: string;
  timeoutMs?: number;
  log: (msg: string) => void;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Hosts the harness image's declared session-history
 * module (runtime-manifest `sessionHistory.module`) in one persistent worker
 * thread, so the module graph is compiled once instead of per load. The
 * module's exported function receives a session id and resolves to an array
 * of `session/update` JSON-RPC frame strings for that session. The worker is
 * the one the runtime's entry point started for this module, or else spawned
 * by `warm`, which the server calls once it listens, or by the first fetch.
 * Any failure — spawn, import, per-request error, crash, timeout, invalid
 * frames — resolves that fetch to null so the caller falls back to the
 * harness `session/load`; a dead worker is respawned on the next fetch.
 * missingAfter asks the same function, with `{ sessionId, after }`, for the
 * messages newer than `after`, the time a Session's Replay Log was last
 * written, and `cutOff` when that log ended mid-turn, which asks the reader
 * to look however close the two times are; it waits at most a few seconds,
 * and any failure answers null.
 */
export function createWorkerHistoryProvider(
  deps: WorkerHistoryProviderDeps,
): HistoryProvider {
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const worker = createWorkerCall({
    modulePath: deps.modulePath,
    exportName: deps.exportName ?? DEFAULT_EXPORT_NAME,
    label: "history provider",
    log: deps.log,
  });
  const linesOf = (sessionId: string, result: unknown): string[] | null => {
    if (!Array.isArray(result)) return null;
    const lines = validateLines(sessionId, result as string[]);
    if (lines === null)
      deps.log(`history provider for ${sessionId}: emitted an invalid frame`);
    return lines;
  };
  return {
    warm: () => worker.warm(),
    async fetch(sessionId) {
      const outcome = await worker.call(sessionId, timeoutMs);
      if (!outcome.ok) {
        deps.log(`history provider for ${sessionId}: ${outcome.error}`);
        return null;
      }
      return linesOf(sessionId, outcome.result);
    },
    async missingAfter(sessionId, after, opts) {
      const outcome = await worker.call(
        { sessionId, after, ...(opts?.cutOff && { cutOff: true }) },
        MISSING_TIMEOUT_MS,
      );
      if (!outcome.ok) {
        deps.log(
          `history provider for ${sessionId}: no missing lines read: ${outcome.error}`,
        );
        return null;
      }
      return linesOf(sessionId, outcome.result);
    },
  };
}
