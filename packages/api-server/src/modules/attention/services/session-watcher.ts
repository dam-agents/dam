import type { Session, RuntimeFeatures } from "agent-runtime-api";

import { emit, EventType } from "../../../events.js";
import type { InfraAgent } from "../../agents/infrastructure/agent-mappers.js";
import { agentStreamable } from "../../agents/index.js";
import { sameRecord, type AttentionRecordRow } from "../domain/types.js";
import type { AttentionRepository } from "../infrastructure/attention-repository.js";
import type {
  SessionWatchClient,
  WatchedSessionList,
} from "../infrastructure/session-watch-client.js";

const RECONCILE_BACKSTOP_MS = 60_000;
const RECONCILE_COALESCE_MS = 250;
const CAPTURE_DEBOUNCE_MS = 250;
const CAPTURE_RETRY_MS = 15_000;
const COMPAT_POLL_MS = 15_000;
const REHOLD_BASE_MS = 1_000;

export interface SessionWatcher {
  start(): void;
  stop(): void;
  /**
   * UNIT_BOUNDARY_DESCRIPTION: Notices are coalesced into one re-list per
   * window: a new leader's agent watch replays every Agent as a change, and a
   * re-list per notice parses the whole fleet each time, so the replay costs
   * the square of the fleet on the event loop. The re-list reads the full
   * state, so a coalesced notice is never lost.
   */
  agentsChanged(): void;
}

interface Held {
  ownerSub: string;
  close(): void;
  read(): Promise<WatchedSessionList>;
  poll: ReturnType<typeof setInterval> | null;
  debounce: ReturnType<typeof setTimeout> | null;
  /**
   * UNIT_BOUNDARY_DESCRIPTION: Re-arms a capture the runtime read or the database
   * refused. A watched agent is captured only when its session list changes, so
   * a failed pass would otherwise wait for the next notice — and a pass that
   * failed before removing a session the agent stopped listing leaves that card
   * on the owner's feed until some other session on the same agent moves.
   */
  retry: ReturnType<typeof setTimeout> | null;
  /**
   * UNIT_BOUNDARY_DESCRIPTION: What this agent's rows looked like at the last
   * capture, so an unchanged notice costs nothing but the runtime read. Most
   * notices change one session or none — reading every stored row back to find
   * that out would put the database on the hot path. Empty until the first
   * capture after a hold, which is what makes a new lease holder re-read once.
   */
  known: Map<string, AttentionRecordRow> | null;
  /**
   * UNIT_BOUNDARY_DESCRIPTION: One capture per agent at a time. A capture
   * awaits a runtime read, so two in flight can interleave and let the slower
   * one delete rows the newer list already wrote. A trailing repeat replaces
   * the overlap, so the last notice is still honored.
   */
  busy: boolean;
  repeat: boolean;
}

interface Reconnect {
  attempts: number;
  timer: ReturnType<typeof setTimeout> | null;
}

function toDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function toRow(
  agentId: string,
  ownerSub: string,
  session: Session,
): AttentionRecordRow {
  return {
    agentId,
    sessionId: session.sessionId,
    ownerSub,
    mode: session.mode,
    type: session.type,
    title: session.title,
    scheduleId: session.scheduleId,
    threadTs: session.threadTs ?? null,
    harness: session.harness ?? null,
    createdAt: toDate(session.createdAt) ?? new Date(),
    activityAt: toDate(session.updatedAt),
    seenAt: toDate(session.seenAt),
    working: session.running,
    startedBySub: session.startedBy?.sub ?? null,
    startedByEmail: session.startedBy?.email ?? null,
  };
}

export function createSessionWatcher(deps: {
  listAgents: () => Promise<InfraAgent[]>;
  onTurnEnded: (agentId: string, sessionId: string) => void;
  onSessionsGone?: (agentId: string, sessionIds: readonly string[]) => void;
  runtimeFeaturesFor: (
    agentIds: string[],
  ) => Promise<Map<string, RuntimeFeatures>>;
  sessions: SessionWatchClient;
  repo: AttentionRepository;
  log: (message: string) => void;
}): SessionWatcher {
  const held = new Map<string, Held>();
  const reconnects = new Map<string, Reconnect>();
  let backstop: ReturnType<typeof setInterval> | null = null;
  let running = false;
  let reconciling = false;
  let again = false;
  let due: ReturnType<typeof setTimeout> | null = null;

  async function capture(agentId: string): Promise<void> {
    const entry = held.get(agentId);
    if (!entry) return;
    if (entry.busy) {
      entry.repeat = true;
      return;
    }
    entry.busy = true;
    let failed = false;
    try {
      await captureOnce(agentId, entry);
    } catch (error) {
      failed = true;
      deps.log(`capture failed for ${agentId}: ${(error as Error).message}`);
    } finally {
      entry.busy = false;
    }
    if (entry.repeat && held.get(agentId) === entry) {
      entry.repeat = false;
      await capture(agentId);
      return;
    }
    if (failed) scheduleRetry(agentId);
    else clearRetry(entry);
  }

  async function captureOnce(agentId: string, entry: Held): Promise<void> {
    const mine = () => held.get(agentId) === entry;
    const { sessions, incomplete } = await entry.read();
    if (!mine()) return;

    let wrote = false;
    try {
      entry.known ??= new Map(
        (await deps.repo.listForAgent(agentId)).map((row) => [
          row.sessionId,
          row,
        ]),
      );
      if (!mine()) return;

      for (const session of sessions) {
        if (!mine()) return;
        const next = toRow(agentId, entry.ownerSub, session);
        const current = entry.known.get(next.sessionId);
        if (current && sameRecord(current, next)) continue;
        if (current?.working === true && !next.working)
          deps.onTurnEnded(agentId, next.sessionId);
        await deps.repo.upsertRecord(next);
        entry.known.set(next.sessionId, next);
        wrote = true;
      }

      const listed = new Set(sessions.map((session) => session.sessionId));
      const gone = incomplete
        ? []
        : [...entry.known.keys()].filter((sessionId) => !listed.has(sessionId));
      if (gone.length > 0) {
        if (!mine()) return;
        await deps.repo.deleteSessions(agentId, gone);
        for (const sessionId of gone) entry.known.delete(sessionId);
        deps.onSessionsGone?.(agentId, gone);
        wrote = true;
      }
    } finally {
      if (wrote)
        emit({
          type: EventType.AttentionChanged,
          ownerSub: entry.ownerSub,
          agentId,
        });
    }
  }

  function scheduleCapture(agentId: string): void {
    const entry = held.get(agentId);
    if (!entry || entry.debounce) return;
    entry.debounce = setTimeout(() => {
      entry.debounce = null;
      void capture(agentId);
    }, CAPTURE_DEBOUNCE_MS);
    entry.debounce.unref?.();
  }

  function scheduleRetry(agentId: string): void {
    const entry = held.get(agentId);
    if (!entry || entry.retry) return;
    entry.retry = setTimeout(() => {
      entry.retry = null;
      void capture(agentId);
    }, CAPTURE_RETRY_MS);
    entry.retry.unref?.();
  }

  function clearRetry(entry: Held): void {
    if (!entry.retry) return;
    clearTimeout(entry.retry);
    entry.retry = null;
  }

  function clearReconnect(agentId: string): void {
    const reconnect = reconnects.get(agentId);
    if (!reconnect) return;
    if (reconnect.timer) clearTimeout(reconnect.timer);
    reconnects.delete(agentId);
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: A tRPC subscription that errors ends for good, and
   * its socket may stay up, so nothing would notice that an Agent stopped
   * sending. The entry is released and held again after a delay that doubles
   * with each failed attempt, because a runtime that ends every subscription at
   * once would otherwise be dialled in a loop.
   */
  function reholdLater(agent: InfraAgent, entry: Held): void {
    if (held.get(agent.id) !== entry) return;
    release(agent.id);
    const attempts = (reconnects.get(agent.id)?.attempts ?? 0) + 1;
    const delay = Math.min(
      REHOLD_BASE_MS * 2 ** (attempts - 1),
      RECONCILE_BACKSTOP_MS,
    );
    deps.log(`${agent.id} ended its live watch, re-holding it in ${delay} ms`);
    const timer = setTimeout(() => {
      const reconnect = reconnects.get(agent.id);
      if (reconnect) reconnect.timer = null;
      void reconcile();
    }, delay);
    timer.unref?.();
    reconnects.set(agent.id, { attempts, timer });
  }

  function release(agentId: string): void {
    const entry = held.get(agentId);
    if (!entry) return;
    entry.close();
    if (entry.poll) clearInterval(entry.poll);
    if (entry.debounce) clearTimeout(entry.debounce);
    clearRetry(entry);
    held.delete(agentId);
  }

  function hold(agent: InfraAgent, live: boolean): void {
    const ownerSub = agent.owner;
    if (!ownerSub) return;
    const reads = new AbortController();
    const entry: Held = {
      ownerSub,
      close: () => reads.abort(),
      read: () => deps.sessions.listSessions(agent.id, reads.signal),
      poll: null,
      debounce: null,
      retry: null,
      known: null,
      busy: false,
      repeat: false,
    };
    held.set(agent.id, entry);
    if (live) {
      const subscription = deps.sessions.watchAgent(
        agent.id,
        () => {
          clearReconnect(agent.id);
          scheduleCapture(agent.id);
        },
        () => reholdLater(agent, entry),
      );
      entry.close = () => subscription.close();
      entry.read = () => subscription.listSessions();
    } else {
      deps.log(`${agent.id} has no live updates, polling its sessions`);
      entry.poll = setInterval(() => void capture(agent.id), COMPAT_POLL_MS);
      entry.poll.unref?.();
    }
    void capture(agent.id);
  }

  async function reconcile(): Promise<void> {
    if (!running) return;
    if (reconciling) {
      again = true;
      return;
    }
    reconciling = true;
    try {
      const agents = (await deps.listAgents()).filter(agentStreamable);
      if (!running) return;
      const wanted = new Map(agents.map((agent) => [agent.id, agent]));

      for (const agentId of new Set([...held.keys(), ...reconnects.keys()])) {
        if (wanted.has(agentId)) continue;
        release(agentId);
        clearReconnect(agentId);
      }
      const fresh = agents.filter(
        (agent) => !held.has(agent.id) && !reconnects.get(agent.id)?.timer,
      );
      if (fresh.length === 0) return;

      const features = await deps.runtimeFeaturesFor(fresh.map((a) => a.id));
      if (!running) return;
      for (const agent of fresh) {
        if (held.has(agent.id)) continue;
        hold(agent, features.get(agent.id)?.liveUpdates === true);
      }
    } catch (error) {
      deps.log(`reconcile failed: ${(error as Error).message}`);
    } finally {
      reconciling = false;
      if (again && running) {
        again = false;
        void reconcile();
      }
    }
  }

  return {
    start() {
      if (running) return;
      running = true;
      void reconcile();
      backstop = setInterval(() => void reconcile(), RECONCILE_BACKSTOP_MS);
      backstop.unref?.();
    },
    stop() {
      running = false;
      if (backstop) clearInterval(backstop);
      backstop = null;
      if (due) clearTimeout(due);
      due = null;
      again = false;
      for (const agentId of [...reconnects.keys()]) clearReconnect(agentId);
      for (const agentId of [...held.keys()]) release(agentId);
    },
    agentsChanged() {
      if (!running || due) return;
      due = setTimeout(() => {
        due = null;
        void reconcile();
      }, RECONCILE_COALESCE_MS);
      due.unref?.();
    },
  };
}
