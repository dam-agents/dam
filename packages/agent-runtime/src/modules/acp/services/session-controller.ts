import {
  transition,
  type SessionEffect,
  type SessionEvent,
  type SessionState,
} from "../domain/session-states.js";

export interface SessionController {
  stateOf(sessionId: string): SessionState;
  meet(sessionId: string, event: SessionEvent): readonly SessionEffect[];
  fillStarted(sessionId: string): void;
  fillEnded(sessionId: string, filled: boolean): void;
  rewriteStarted(sessionId: string): void;
  rewriteEnded(sessionId: string): void;
  isRewriting(sessionId: string): boolean;
  whenReady(
    sessionId: string,
    run: () => void,
    refuse?: (message: string) => void,
  ): void;
  transcriptChanged(sessionId: string, holds: boolean): void;
}

export interface SessionControllerDeps {
  holds: (sessionId: string) => boolean;
  deleted: (sessionId: string) => boolean;
  log?: (msg: string) => void;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the Session Controller, one per agent runtime
 * above its harness leases. It names each Session's state from what the
 * agent holds: Deleted once the Session is retired, Rewriting while a rewind,
 * reset or fork writes it again, Loading while a fill runs, Ready once the
 * agent's one Session Transcript holds it, and Unknown otherwise. Every
 * event goes through the event table, and an event the state cannot meet is
 * logged as a fault. Work that must wait for a Session to be Ready, such as a
 * prompt for a Session not in memory, waits here and runs in order once the
 * transcript holds it. Work whose wait ends without the Session Ready, a load
 * that failed or a rewrite that left it out of memory, is refused with the
 * reason, so a waiting request never goes unanswered.
 */
export function createSessionController(
  deps: SessionControllerDeps,
): SessionController {
  const filling = new Set<string>();
  const rewriting = new Set<string>();
  interface Waiter {
    run: () => void;
    refuse?: (message: string) => void;
  }
  const waiting = new Map<string, Waiter[]>();

  function stateOf(sessionId: string): SessionState {
    if (deps.deleted(sessionId)) return "deleted";
    if (rewriting.has(sessionId)) return "rewriting";
    if (filling.has(sessionId)) return "loading";
    return deps.holds(sessionId) ? "ready" : "unknown";
  }

  function meet(
    sessionId: string,
    event: SessionEvent,
  ): readonly SessionEffect[] {
    const result = transition(stateOf(sessionId), event);
    if ("fault" in result) {
      deps.log?.(`session ${sessionId}: ${result.fault}`);
      return [];
    }
    return result.effects;
  }

  function runWaiting(sessionId: string): void {
    if (stateOf(sessionId) !== "ready") return;
    const queued = waiting.get(sessionId);
    if (!queued) return;
    waiting.delete(sessionId);
    for (const { run } of queued) run();
  }

  function refuseWaiting(sessionId: string, message: string): void {
    const queued = waiting.get(sessionId) ?? [];
    waiting.delete(sessionId);
    if (queued.length > 0)
      deps.log?.(
        `session ${sessionId}: ${String(queued.length)} waiting requests refused: ${message}`,
      );
    for (const { refuse } of queued) refuse?.(message);
  }

  return {
    stateOf,
    meet,

    fillStarted(sessionId) {
      filling.add(sessionId);
    },

    fillEnded(sessionId, filled) {
      filling.delete(sessionId);
      meet(sessionId, filled ? "filled" : "fillFailed");
      if (filled) runWaiting(sessionId);
      else if (stateOf(sessionId) !== "ready")
        refuseWaiting(
          sessionId,
          "the session could not be loaded; try again shortly",
        );
    },

    rewriteStarted(sessionId) {
      rewriting.add(sessionId);
    },

    rewriteEnded(sessionId) {
      rewriting.delete(sessionId);
      if (stateOf(sessionId) === "ready") runWaiting(sessionId);
      else if (!filling.has(sessionId))
        refuseWaiting(
          sessionId,
          "the session changed while this waited; send it again",
        );
    },

    isRewriting(sessionId) {
      return rewriting.has(sessionId);
    },

    whenReady(sessionId, run, refuse) {
      if (stateOf(sessionId) === "ready") {
        run();
        return;
      }
      const queued = waiting.get(sessionId) ?? [];
      queued.push({ run, ...(refuse && { refuse }) });
      waiting.set(sessionId, queued);
    },

    transcriptChanged(sessionId, holds) {
      if (holds) runWaiting(sessionId);
    },
  };
}
