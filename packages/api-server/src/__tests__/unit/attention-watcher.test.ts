import type { Session } from "agent-runtime-api";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

import type { InfraAgent } from "../../modules/agents/infrastructure/agent-mappers.js";
import type { AttentionRecordRow } from "../../modules/attention/domain/types.js";
import type { AttentionRepository } from "../../modules/attention/infrastructure/attention-repository.js";
import { createSessionWatchClient } from "../../modules/attention/infrastructure/session-watch-client.js";
import { createSessionWatcher } from "../../modules/attention/services/session-watcher.js";

/*
 * TEST_OVERVIEW: the lease-elected watcher's write path — one capture per
 * agent at a time, a row removed when the agent stops listing its session,
 * a failed pass retried instead of waiting for a notice that may never
 * come, a watch that ended held again, and a released capture that writes
 * nothing more.
 */

const CAPTURE_RETRY_MS = 15_000;
const CAPTURE_DEBOUNCE_MS = 250;
const RECONCILE_COALESCE_MS = 250;
const REHOLD_BASE_MS = 1_000;

function session(
  sessionId: string,
  updatedAt: string | null,
  threadTs: string | null = null,
  running = false,
): Session {
  return {
    sessionId,
    mode: "chat",
    type: "regular",
    createdAt: "2026-09-01T00:00:00.000Z",
    updatedAt,
    title: null,
    scheduleId: null,
    threadTs,
    seenAt: null,
    runStartedAt: null,
    runTotalMs: null,
    runCount: null,
    running,
  };
}

function agent(id: string, owner: string): InfraAgent {
  return {
    id,
    name: id,
    owner,
    ready: true,
    hibernated: false,
    stopRequested: false,
    disabled: false,
    overBudget: false,
    sweepable: false,
    lifetimeMs: 0,
    podRestarts: 0,
    spec: {},
  } as unknown as InfraAgent;
}

interface Harness {
  watcher: ReturnType<typeof createSessionWatcher>;
  notify: () => void;
  endWatch: () => void;
  watches: number;
  upserted: string[];
  dismissed: string[][];
  deleted: string[][];
  gone: string[][];
  turnEnded: string[];
  reads: number;
  setSessions: (sessions: Session[], incomplete?: boolean) => void;
  failNextWrite: () => void;
  settleRead: () => void;
  holdReads: (held: boolean) => void;
  blockUpsert: (sessionId: string) => void;
  blockDismissals: () => void;
  blockRecords: () => void;
  releaseWrites: () => void;
  awaitingWrite: boolean;
}

function harness(): Harness {
  let listed: Session[] = [];
  let incomplete = false;
  let onNotice: () => void = () => {};
  let onEnd: () => void = () => {};
  let watching = false;
  let failWrite = false;
  let holding = false;
  let releaseRead: (() => void) | null = null;
  let parkAt: string | null = null;
  let releaseWrite: (() => void) | null = null;
  const stored = new Map<string, AttentionRecordRow>();

  const state: Partial<Harness> = {
    upserted: [],
    dismissed: [],
    deleted: [],
    gone: [],
    turnEnded: [],
    reads: 0,
    watches: 0,
    awaitingWrite: false,
  };

  const pass = async (at: string) => {
    if (parkAt !== at) return;
    parkAt = null;
    state.awaitingWrite = true;
    await new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    state.awaitingWrite = false;
  };

  const repo: AttentionRepository = {
    listForAgent: async () => [...stored.values()],
    listForOwner: async () => [],
    listForOwnerPage: async () => [],
    listForOwnerAgent: async () => [],
    listForOwnerTree: async () => [],
    listForOwnerSessions: async () => [],
    upsertRecord: async (row) => {
      if (failWrite) {
        failWrite = false;
        throw new Error("postgres is away");
      }
      await pass(`upsert:${row.sessionId}`);
      stored.set(row.sessionId, row);
      state.upserted?.push(row.sessionId);
    },
    listDismissals: async () => [],
    ownedSessionKeys: async () => new Set<string>(),
    setDismissals: async () => {},
    deleteDismissals: async () => {},
    deleteSessionDismissals: async (_agentId, sessionIds) => {
      if (failWrite) {
        failWrite = false;
        throw new Error("postgres is away");
      }
      await pass("dismissals");
      state.dismissed?.push([...sessionIds]);
    },
    deleteSessions: async (_agentId, sessionIds) => {
      if (failWrite) {
        failWrite = false;
        throw new Error("postgres is away");
      }
      await pass("records");
      for (const id of sessionIds) stored.delete(id);
      state.deleted?.push([...sessionIds]);
    },
    deleteOlderThan: async () => 0,
    listAgentIds: async () => [],
    deleteForAgent: async () => {},
  };

  const read = async () => {
    state.reads = (state.reads ?? 0) + 1;
    if (holding) {
      await new Promise<void>((resolve) => {
        releaseRead = resolve;
      });
    }
    return { sessions: listed, incomplete };
  };

  const watcher = createSessionWatcher({
    listAgents: async () => [agent("a1", "owner-1")],
    onTurnEnded: (agentId, sessionId) =>
      state.turnEnded?.push(`${agentId}:${sessionId}`),
    onSessionsGone: (_agentId, sessionIds) => state.gone?.push([...sessionIds]),
    runtimeFeaturesFor: async () =>
      new Map([["a1", { liveUpdates: true } as never]]),
    sessions: {
      watchAgent: (_agentId, notice, end) => {
        state.watches = (state.watches ?? 0) + 1;
        watching = true;
        onNotice = notice;
        onEnd = end;
        return {
          close: () => {
            watching = false;
          },
          listSessions: read,
        };
      },
      listSessions: read,
    },
    repo,
    log: () => {},
  });

  return Object.assign(state, {
    watcher,
    notify: () => {
      if (watching) onNotice();
    },
    endWatch: () => {
      watching = false;
      onEnd();
    },
    setSessions: (sessions: Session[], partial = false) => {
      listed = sessions;
      incomplete = partial;
    },
    failNextWrite: () => {
      failWrite = true;
    },
    holdReads: (held: boolean) => {
      holding = held;
    },
    settleRead: () => {
      releaseRead?.();
      releaseRead = null;
    },
    blockUpsert: (sessionId: string) => {
      parkAt = `upsert:${sessionId}`;
    },
    blockDismissals: () => {
      parkAt = "dismissals";
    },
    blockRecords: () => {
      parkAt = "records";
    },
    releaseWrites: () => {
      releaseWrite?.();
      releaseWrite = null;
    },
  }) as Harness;
}

const flush = async () => {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
};

describe("createSessionWatcher", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /*
   * TEST_SCENARIO: two notices arrive while a runtime read is still in flight. A
   * second capture must not start beside the first — two in flight can
   * interleave and let the slower one delete rows the newer list already
   * wrote — but the last notice must still be honored once the first pass
   * ends.
   */
  it("runs one capture per agent at a time and honors the last notice", async () => {
    const h = harness();
    h.setSessions([session("s1", "2026-09-10T00:00:00.000Z")]);
    h.holdReads(true);

    h.watcher.start();
    await flush();
    expect(h.reads).toBe(1);

    h.notify();
    h.notify();
    await vi.advanceTimersByTimeAsync(CAPTURE_DEBOUNCE_MS);
    expect(h.reads).toBe(1);

    h.holdReads(false);
    h.settleRead();
    await flush();
    expect(h.reads).toBe(2);

    h.watcher.stop();
  });

  /*
   * TEST_SCENARIO: a session's turn ends. A session that stops running is the
   * only signal the platform has that a turn finished, so a watcher must report
   * it — once, on the change — and not for a session that was already idle.
   */
  it("reports a turn end when a session stops running", async () => {
    const h = harness();
    h.setSessions([session("s1", "2026-09-10T00:00:00.000Z", null, true)]);

    h.watcher.start();
    await flush();
    expect(h.turnEnded).toEqual([]);

    h.setSessions([session("s1", "2026-09-10T00:00:01.000Z")]);
    h.notify();
    await vi.advanceTimersByTimeAsync(CAPTURE_DEBOUNCE_MS);
    await flush();
    expect(h.turnEnded).toEqual(["a1:s1"]);

    h.notify();
    await vi.advanceTimersByTimeAsync(CAPTURE_DEBOUNCE_MS);
    await flush();
    expect(h.turnEnded).toEqual(["a1:s1"]);

    h.watcher.stop();
  });

  /*
   * TEST_SCENARIO: the agent stops listing a session. The record is a
   * notification ledger, not a session store, so a session the agent no
   * longer lists must lose its row rather than linger as a card nothing
   * stands behind.
   */
  it("removes the row for a session the agent no longer lists", async () => {
    const h = harness();
    h.setSessions([
      session("s1", "2026-09-10T00:00:00.000Z"),
      session("s2", "2026-09-10T00:00:00.000Z"),
    ]);

    h.watcher.start();
    await flush();
    expect(h.upserted).toEqual(["s1", "s2"]);

    h.setSessions([session("s1", "2026-09-10T00:00:00.000Z")]);
    h.notify();
    await vi.advanceTimersByTimeAsync(CAPTURE_DEBOUNCE_MS);
    await flush();

    expect(h.deleted).toEqual([["s2"]]);
    h.watcher.stop();
  });

  /*
   * TEST_SCENARIO: an Agent's live watch ends while its socket stays up, which
   * is what a procedure error does. Nothing else would notice that the Agent
   * stopped sending notices, so the entry must be released and held again
   * after a backoff, and its notices must reach the record again.
   */
  it("holds an agent again after its live watch ended", async () => {
    const h = harness();
    h.setSessions([session("s1", "2026-09-10T00:00:00.000Z")]);

    h.watcher.start();
    await flush();
    expect(h.watches).toBe(1);
    expect(h.upserted).toEqual(["s1"]);

    h.endWatch();
    h.setSessions([
      session("s1", "2026-09-10T00:00:00.000Z"),
      session("s2", "2026-09-10T00:00:00.000Z"),
    ]);
    h.notify();
    await vi.advanceTimersByTimeAsync(CAPTURE_DEBOUNCE_MS);
    await flush();
    expect(h.upserted).toEqual(["s1"]);

    await vi.advanceTimersByTimeAsync(REHOLD_BASE_MS + RECONCILE_COALESCE_MS);
    await flush();
    expect(h.watches).toBe(2);
    expect(h.upserted).toEqual(["s1", "s2"]);

    h.setSessions([
      session("s1", "2026-09-10T00:00:00.000Z"),
      session("s2", "2026-09-10T00:00:00.000Z"),
      session("s3", "2026-09-10T00:00:00.000Z"),
    ]);
    h.notify();
    await vi.advanceTimersByTimeAsync(CAPTURE_DEBOUNCE_MS);
    await flush();
    expect(h.upserted).toEqual(["s1", "s2", "s3"]);

    h.watcher.stop();
  });

  /*
   * TEST_SCENARIO: a capture is released while one of its writes is in flight.
   * A leader hand-off and a re-hold both release synchronously, so the pass
   * runs on into the writes it has left. Those must be dropped: they would
   * overwrite the state of the holder that replaced it, and a delete would
   * clear a row it restored.
   */
  it("writes nothing more once its capture is released", async () => {
    const h = harness();
    h.setSessions([
      session("s1", "2026-09-10T00:00:00.000Z"),
      session("s2", "2026-09-10T00:00:00.000Z"),
    ]);

    h.watcher.start();
    await flush();
    expect(h.upserted).toEqual(["s1", "s2"]);

    h.setSessions([
      session("s1", "2026-09-10T00:00:01.000Z"),
      session("s3", "2026-09-10T00:00:00.000Z"),
    ]);
    h.blockUpsert("s1");
    h.notify();
    await vi.advanceTimersByTimeAsync(CAPTURE_DEBOUNCE_MS);
    await flush();
    expect(h.awaitingWrite).toBe(true);

    h.watcher.stop();
    h.releaseWrites();
    await flush();

    expect(h.upserted).toEqual(["s1", "s2", "s1"]);
    expect(h.dismissed).toEqual([]);
    expect(h.deleted).toEqual([]);
    expect(h.gone).toEqual([]);
  });

  /*
   * TEST_SCENARIO: a capture is released while its last write is in flight, with
   * a Session the Agent stopped listing still to remove. The removal must not
   * run: it would delete the row, and the pin beside it, that the holder which
   * replaced it has just restored.
   */
  it("drops the removals of a capture released at its last write", async () => {
    const h = harness();
    h.setSessions([
      session("s1", "2026-09-10T00:00:00.000Z"),
      session("s2", "2026-09-10T00:00:00.000Z"),
      session("s3", "2026-09-10T00:00:00.000Z"),
    ]);

    h.watcher.start();
    await flush();
    expect(h.upserted).toEqual(["s1", "s2", "s3"]);

    h.setSessions([
      session("s1", "2026-09-10T00:00:00.000Z"),
      session("s2", "2026-09-10T00:00:01.000Z"),
    ]);
    h.blockUpsert("s2");
    h.notify();
    await vi.advanceTimersByTimeAsync(CAPTURE_DEBOUNCE_MS);
    await flush();
    expect(h.awaitingWrite).toBe(true);

    h.watcher.stop();
    h.releaseWrites();
    await flush();

    expect(h.upserted).toEqual(["s1", "s2", "s3", "s2"]);
    expect(h.dismissed).toEqual([]);
    expect(h.deleted).toEqual([]);
    expect(h.gone).toEqual([]);
  });

  /*
   * TEST_SCENARIO: a capture is released between the two deletes a removal
   * makes, with the row's dismissal already gone. The row itself must stay, and
   * the release must not reach the listener that drops the Session's pin.
   */
  it("drops a removal released after its dismissal delete", async () => {
    const h = harness();
    h.setSessions([
      session("s1", "2026-09-10T00:00:00.000Z"),
      session("s2", "2026-09-10T00:00:00.000Z"),
    ]);

    h.watcher.start();
    await flush();
    expect(h.upserted).toEqual(["s1", "s2"]);

    h.setSessions([session("s1", "2026-09-10T00:00:00.000Z")]);
    h.blockDismissals();
    h.notify();
    await vi.advanceTimersByTimeAsync(CAPTURE_DEBOUNCE_MS);
    await flush();
    expect(h.awaitingWrite).toBe(true);

    h.watcher.stop();
    h.releaseWrites();
    await flush();

    expect(h.dismissed).toEqual([["s2"]]);
    expect(h.deleted).toEqual([]);
    expect(h.gone).toEqual([]);
  });

  /*
   * TEST_SCENARIO: a capture is released while its row delete is in flight, so
   * the Session's row is already gone. Its listener drops the Session's pin, and
   * the holder that replaced the capture may have just restored that pin.
   */
  it("keeps the pins of a removal released after its row delete", async () => {
    const h = harness();
    h.setSessions([
      session("s1", "2026-09-10T00:00:00.000Z"),
      session("s2", "2026-09-10T00:00:00.000Z"),
    ]);

    h.watcher.start();
    await flush();
    expect(h.upserted).toEqual(["s1", "s2"]);

    h.setSessions([session("s1", "2026-09-10T00:00:00.000Z")]);
    h.blockRecords();
    h.notify();
    await vi.advanceTimersByTimeAsync(CAPTURE_DEBOUNCE_MS);
    await flush();
    expect(h.awaitingWrite).toBe(true);

    h.watcher.stop();
    h.releaseWrites();
    await flush();

    expect(h.dismissed).toEqual([["s2"]]);
    expect(h.deleted).toEqual([["s2"]]);
    expect(h.gone).toEqual([]);
  });

  /*
   * TEST_SCENARIO: right after a wake the agent answers before its harness
   * does and marks the list incomplete. A session missing from that answer is
   * not gone, so its row (and the person's dismissal on it) must stay until a
   * complete list leaves it out.
   */
  it("keeps rows a list marked incomplete leaves out", async () => {
    const h = harness();
    h.setSessions([
      session("s1", "2026-09-10T00:00:00.000Z"),
      session("s2", "2026-09-10T00:00:00.000Z"),
    ]);

    h.watcher.start();
    await flush();

    h.setSessions([session("s1", "2026-09-10T00:00:00.000Z")], true);
    h.notify();
    await vi.advanceTimersByTimeAsync(CAPTURE_DEBOUNCE_MS);
    await flush();
    expect(h.deleted ?? []).toEqual([]);

    h.setSessions([session("s1", "2026-09-10T00:00:00.000Z")]);
    h.notify();
    await vi.advanceTimersByTimeAsync(CAPTURE_DEBOUNCE_MS);
    await flush();
    expect(h.deleted).toEqual([["s2"]]);
    h.watcher.stop();
  });
  /*
   * TEST_SCENARIO: a write fails mid-pass. A watched agent is captured only
   * when its session list changes, so without a retry the removal waits for
   * a notice that a quiet agent never sends, and the stale card stays on the
   * feed.
   */
  it("retries a capture the database refused", async () => {
    const h = harness();
    h.setSessions([
      session("s1", "2026-09-10T00:00:00.000Z"),
      session("s2", "2026-09-10T00:00:00.000Z"),
    ]);

    h.watcher.start();
    await flush();

    h.setSessions([session("s1", "2026-09-10T00:00:00.000Z")]);
    h.failNextWrite();
    h.notify();
    await vi.advanceTimersByTimeAsync(CAPTURE_DEBOUNCE_MS);
    await flush();
    expect(h.deleted).toEqual([]);

    await vi.advanceTimersByTimeAsync(CAPTURE_RETRY_MS);
    await flush();
    expect(h.deleted).toEqual([["s2"]]);

    h.watcher.stop();
  });

  /*
   * TEST_SCENARIO: a session's thread key changes while nothing else about it
   * moves. The feed names the channel from that key, so the comparison that
   * skips unchanged rows must count it as a change and write the row again.
   */
  it("rewrites a row whose thread key changed", async () => {
    const h = harness();
    h.setSessions([session("s1", "2026-09-10T00:00:00.000Z", "C1:1.0")]);

    h.watcher.start();
    await flush();
    expect(h.upserted).toEqual(["s1"]);

    h.notify();
    await vi.advanceTimersByTimeAsync(CAPTURE_DEBOUNCE_MS);
    await flush();
    expect(h.upserted).toEqual(["s1"]);

    h.setSessions([session("s1", "2026-09-10T00:00:00.000Z", "C2:1.0")]);
    h.notify();
    await vi.advanceTimersByTimeAsync(CAPTURE_DEBOUNCE_MS);
    await flush();
    expect(h.upserted).toEqual(["s1", "s1"]);

    h.watcher.stop();
  });

  /*
   * TEST_SCENARIO: a row captured before the record kept the harness. The
   * sidebar shows the harness from the record while the Agent sleeps, so the
   * next capture must count the harness as a change and write the row again.
   */
  it("rewrites a row whose harness changed", async () => {
    const h = harness();
    h.setSessions([session("s1", "2026-09-10T00:00:00.000Z")]);

    h.watcher.start();
    await flush();
    expect(h.upserted).toEqual(["s1"]);

    h.setSessions([
      { ...session("s1", "2026-09-10T00:00:00.000Z"), harness: "codex" },
    ]);
    h.notify();
    await vi.advanceTimersByTimeAsync(CAPTURE_DEBOUNCE_MS);
    await flush();
    expect(h.upserted).toEqual(["s1", "s1"]);

    h.watcher.stop();
  });

  /*
   * TEST_SCENARIO: an Agent is deleted seconds after it was created, before its
   * runtime ever answered. It has no live updates yet, so it is polled, and
   * the poll's read is still waiting on a runtime that will never exist. The
   * delete must end that read, or its socket retries until the process
   * restarts.
   */
  it("aborts a polled agent's read when the agent is deleted", async () => {
    let agents = [agent("a1", "owner-1")];
    const signals: AbortSignal[] = [];
    const watcher = createSessionWatcher({
      listAgents: async () => agents,
      onTurnEnded: () => {},
      runtimeFeaturesFor: async () => new Map(),
      sessions: {
        watchAgent: () => {
          throw new Error("a polled agent opens no watch");
        },
        listSessions: (_agentId, signal) => {
          signals.push(signal);
          return new Promise(() => {});
        },
      },
      repo: {} as AttentionRepository,
      log: () => {},
    });

    watcher.start();
    await flush();
    expect(signals).toHaveLength(1);

    agents = [];
    watcher.agentsChanged();
    await vi.advanceTimersByTimeAsync(RECONCILE_COALESCE_MS);
    expect(signals[0]?.aborted).toBe(true);

    watcher.stop();
  });

  /*
   * TEST_SCENARIO: a new api-server leader's agent watch replays every Agent
   * (2,023 in production), one change notice each, spread over many event-loop
   * turns. Each re-list parses every agent, so one re-list per notice blocked
   * the loop for seconds and the leader missed its probes. The notices of one
   * burst must cost one re-list, and it must still see the last state; a steady
   * stream of notices must not postpone that re-list past one window.
   */
  it("re-lists once for a burst of change notices", async () => {
    let agents = [agent("a1", "owner-1")];
    let lists = 0;
    const opened: string[] = [];
    const watcher = createSessionWatcher({
      listAgents: async () => {
        lists += 1;
        return agents;
      },
      onTurnEnded: () => {},
      runtimeFeaturesFor: async (ids) =>
        new Map(ids.map((id) => [id, { liveUpdates: true } as never])),
      sessions: {
        watchAgent: (agentId) => {
          opened.push(agentId);
          return {
            close: () => {},
            listSessions: async () => ({ sessions: [], incomplete: false }),
          };
        },
        listSessions: async () => ({ sessions: [], incomplete: false }),
      },
      repo: { listForAgent: async () => [] } as unknown as AttentionRepository,
      log: () => {},
    });

    watcher.start();
    await flush();
    const before = lists;

    for (let i = 0; i < 100; i += 1) {
      watcher.agentsChanged();
      await flush();
    }
    agents = [agent("a1", "owner-1"), agent("a2", "owner-2")];
    for (let at = 0; at < RECONCILE_COALESCE_MS; at += 50) {
      watcher.agentsChanged();
      await vi.advanceTimersByTimeAsync(50);
    }

    expect(lists - before).toBe(1);
    expect(opened).toEqual(["a1", "a2"]);

    watcher.stop();
  });

  /*
   * TEST_SCENARIO: an outage ends the live watch of many Agents at once, so
   * their re-holds come due together. Each re-hold re-lists the whole fleet,
   * so they must share one re-list like a burst of change notices, and every
   * Agent must still be held again.
   */
  it("re-lists once for re-holds that come due together", async () => {
    const agents = ["a1", "a2", "a3"].map((id) => agent(id, "owner-1"));
    let lists = 0;
    const ends = new Map<string, () => void>();
    const opened: string[] = [];
    const watcher = createSessionWatcher({
      listAgents: async () => {
        lists += 1;
        return agents;
      },
      onTurnEnded: () => {},
      runtimeFeaturesFor: async (ids) =>
        new Map(ids.map((id) => [id, { liveUpdates: true } as never])),
      sessions: {
        watchAgent: (agentId, _notice, end) => {
          opened.push(agentId);
          ends.set(agentId, end);
          return {
            close: () => {},
            listSessions: async () => ({ sessions: [], incomplete: false }),
          };
        },
        listSessions: async () => ({ sessions: [], incomplete: false }),
      },
      repo: { listForAgent: async () => [] } as unknown as AttentionRepository,
      log: () => {},
    });

    watcher.start();
    await flush();
    const before = lists;
    for (const end of [...ends.values()]) end();
    await vi.advanceTimersByTimeAsync(REHOLD_BASE_MS + RECONCILE_COALESCE_MS);
    await flush();

    expect(lists - before).toBe(1);
    expect(opened).toEqual(["a1", "a2", "a3", "a1", "a2", "a3"]);

    watcher.stop();
  });
});

describe("createSessionWatchClient", () => {
  const dials: string[] = [];

  class UnreachableRuntimeSocket extends EventTarget {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readyState = UnreachableRuntimeSocket.CONNECTING;
    binaryType = "blob";

    constructor(url: string) {
      super();
      dials.push(url);
      setTimeout(() => {
        this.readyState = UnreachableRuntimeSocket.CLOSED;
        this.dispatchEvent(new Event("error"));
        this.dispatchEvent(new Event("close"));
      }, 0);
    }

    send() {}

    close() {
      this.readyState = UnreachableRuntimeSocket.CLOSED;
    }
  }

  class ScriptedSocket extends EventTarget {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    static readonly dialled: ScriptedSocket[] = [];
    readyState = ScriptedSocket.CONNECTING;
    binaryType = "blob";
    sent: string[] = [];

    constructor(readonly url: string) {
      super();
      dials.push(url);
      ScriptedSocket.dialled.push(this);
      setTimeout(() => {
        this.readyState = ScriptedSocket.OPEN;
        this.dispatchEvent(new Event("open"));
      }, 0);
    }

    send(data: string) {
      this.sent.push(data);
      if (data === "PING") setTimeout(() => this.receive("PONG"), 0);
    }

    close() {
      this.drop();
    }

    drop() {
      if (this.readyState === ScriptedSocket.CLOSED) return;
      this.readyState = ScriptedSocket.CLOSED;
      this.dispatchEvent(new Event("close"));
    }

    receive(data: string) {
      this.dispatchEvent(Object.assign(new Event("message"), { data }));
    }

    requestId(): number {
      const sent = JSON.parse(this.sent[0] ?? "[]") as
        { id: number } | { id: number }[];
      return Array.isArray(sent) ? sent[0].id : sent.id;
    }
  }

  const dialledFor = (agentId: string) =>
    ScriptedSocket.dialled.filter((socket) =>
      socket.url.includes(`//${agentId}.`),
    );

  beforeEach(() => {
    dials.length = 0;
    ScriptedSocket.dialled.length = 0;
  });

  /*
   * TEST_SCENARIO: a runtime ends a watch for good, once with a procedure error
   * and once with a stopped frame. Either must reach the caller as one end, so
   * the watcher can hold the Agent again. A watch whose socket drops and comes
   * back is not ended, because tRPC sends its subscriptions again, and its
   * notices still arrive. The socket is a fake that opens at once, so the test
   * opens no network connection and does not depend on a proxy.
   */
  it("reports a watch the runtime ended, and not one whose socket dropped", async () => {
    const ended: string[] = [];
    const notices: string[] = [];
    const sessions = createSessionWatchClient(
      "no-such-namespace.invalid",
      () => {},
      ScriptedSocket as unknown as typeof WebSocket,
    );

    const failed = sessions.watchAgent(
      "agent-a",
      () => {},
      () => ended.push("a"),
    );
    const stopped = sessions.watchAgent(
      "agent-b",
      () => {},
      () => ended.push("b"),
    );
    const reconnecting = sessions.watchAgent(
      "agent-c",
      () => notices.push("c"),
      () => ended.push("c"),
    );

    await vi.waitFor(() => {
      expect(dialledFor("agent-a")[0]?.sent).toHaveLength(1);
      expect(dialledFor("agent-b")[0]?.sent).toHaveLength(1);
      expect(dialledFor("agent-c")[0]?.sent).toHaveLength(1);
    });
    const a = dialledFor("agent-a")[0]!;
    const b = dialledFor("agent-b")[0]!;
    const c = dialledFor("agent-c")[0]!;

    a.receive(
      JSON.stringify({
        id: a.requestId(),
        error: { message: "procedure failed", code: -32603 },
      }),
    );
    b.receive(
      JSON.stringify({ id: b.requestId(), result: { type: "stopped" } }),
    );
    await vi.waitFor(() => expect(ended).toHaveLength(2));
    expect([...ended].sort()).toEqual(["a", "b"]);

    c.drop();
    await vi.waitFor(() => expect(dialledFor("agent-c")).toHaveLength(2));
    const again = dialledFor("agent-c")[1]!;
    await vi.waitFor(() => expect(again.sent).toHaveLength(1));
    again.receive(
      JSON.stringify({
        id: again.requestId(),
        result: { type: "data", data: { topic: "sessions" } },
      }),
    );
    await vi.waitFor(() => expect(notices).toEqual(["c"]));
    expect(ended).toHaveLength(2);

    failed.close();
    stopped.close();
    reconnecting.close();
  });

  /*
   * TEST_SCENARIO: an open socket fails with an error rather than a plain
   * close. tRPC reports it like a failed dial, so the watch ends and the
   * watcher holds the Agent again with a fresh read; only a close without an
   * error keeps the subscription on a reconnected socket.
   */
  it("reports a watch whose open socket errors", async () => {
    const ended: string[] = [];
    const sessions = createSessionWatchClient(
      "no-such-namespace.invalid",
      () => {},
      ScriptedSocket as unknown as typeof WebSocket,
    );
    const watch = sessions.watchAgent(
      "agent-d",
      () => {},
      () => ended.push("d"),
    );

    try {
      await vi.waitFor(() =>
        expect(dialledFor("agent-d")[0]?.sent).toHaveLength(1),
      );
      const socket = dialledFor("agent-d")[0]!;
      socket.dispatchEvent(new Event("error"));
      socket.drop();
      await vi.waitFor(() => expect(ended.length).toBeGreaterThan(0));
    } finally {
      watch.close();
    }
  });

  /*
   * TEST_SCENARIO: a live watch targets a runtime whose socket never opens.
   * tRPC would retry it forever and keep every failed attempt in memory, so
   * the failure must reach the caller as an end, and closing the watch must
   * stop the retries. The socket is a fake that fails every dial, so the test
   * opens no network connection and does not depend on a proxy.
   */
  it("reports a watch whose socket cannot open, and stops dialling once closed", async () => {
    const ended: string[] = [];
    const sessions = createSessionWatchClient(
      "no-such-namespace.invalid",
      () => {},
      UnreachableRuntimeSocket as unknown as typeof WebSocket,
    );

    const watch = sessions.watchAgent(
      "agent-gone",
      () => {},
      () => ended.push("gone"),
    );
    try {
      await vi.waitFor(() => expect(ended.length).toBeGreaterThan(0));
    } finally {
      watch.close();
    }
    await new Promise((resolve) => setTimeout(resolve, 100));

    const seenDials = dials.length;
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    expect(dials.length).toBe(seenDials);
  }, 10_000);

  /*
   * TEST_SCENARIO: a one-off read targets an Agent whose runtime cannot be
   * reached. Once the caller gives up, the read must fail and its socket must
   * stop retrying, rather than keep dialling a name that no longer resolves.
   * A dial already in flight at the abort may still fail once, so the count
   * is taken after it settles. The socket is a fake that fails every dial, so
   * the test opens no network connection and does not depend on a proxy.
   */
  it("stops a read and its retries when the caller aborts", async () => {
    const errors: string[] = [];
    const sessions = createSessionWatchClient(
      "no-such-namespace.invalid",
      (m) => errors.push(m),
      UnreachableRuntimeSocket as unknown as typeof WebSocket,
    );
    const reads = new AbortController();

    const read = sessions.listSessions("agent-gone", reads.signal);
    await vi.waitFor(() => expect(errors.length).toBeGreaterThan(0));
    reads.abort();
    await expect(read).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 1_000));

    expect(dials[0]).toBe(
      "ws://agent-gone.no-such-namespace.invalid.svc:8080/api/trpc-ws",
    );
    const seenErrors = errors.length;
    const seenDials = dials.length;
    await new Promise((resolve) => setTimeout(resolve, 4_500));
    expect(errors.length).toBe(seenErrors);
    expect(dials.length).toBe(seenDials);
  }, 15_000);
  /*
   * TEST_SCENARIO: a live watch's read targets a runtime that stops answering.
   * The read must be bounded like a one-off read, so a capture cannot wait on
   * it until the watch is released. The bound is stubbed so the test does not
   * wait the real ten seconds.
   */
  it("bounds a live watch's read in time", async () => {
    const bound = new AbortController();
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(bound.signal);
    const sessions = createSessionWatchClient(
      "no-such-namespace.invalid",
      () => {},
      UnreachableRuntimeSocket as unknown as typeof WebSocket,
    );
    const watch = sessions.watchAgent(
      "agent-gone",
      () => {},
      () => {},
    );

    try {
      const read = watch.listSessions();
      expect(timeout).toHaveBeenCalledWith(10_000);
      bound.abort();
      await expect(read).rejects.toThrow();
    } finally {
      watch.close();
      timeout.mockRestore();
    }
  });
});
