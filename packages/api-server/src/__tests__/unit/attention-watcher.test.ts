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
  deleted: string[][];
  turnEnded: string[];
  reads: number;
  setSessions: (sessions: Session[], incomplete?: boolean) => void;
  failNextWrite: () => void;
  settleRead: () => void;
  holdReads: (held: boolean) => void;
  blockUpsert: (sessionId: string) => void;
  releaseUpserts: () => void;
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
  let blockNext: string | null = null;
  let releaseUpsert: (() => void) | null = null;
  const stored = new Map<string, AttentionRecordRow>();

  const state: Partial<Harness> = {
    upserted: [],
    deleted: [],
    turnEnded: [],
    reads: 0,
    watches: 0,
    awaitingWrite: false,
  };

  const repo: AttentionRepository = {
    listForAgent: async () => [...stored.values()],
    listForOwner: async () => [],
    listForOwnerPage: async () => [],
    listForOwnerAgent: async () => [],
    listForOwnerSessions: async () => [],
    upsertRecord: async (row) => {
      if (failWrite) {
        failWrite = false;
        throw new Error("postgres is away");
      }
      if (blockNext === row.sessionId) {
        blockNext = null;
        state.awaitingWrite = true;
        await new Promise<void>((resolve) => {
          releaseUpsert = resolve;
        });
        state.awaitingWrite = false;
      }
      stored.set(row.sessionId, row);
      state.upserted?.push(row.sessionId);
    },
    listDismissals: async () => [],
    ownedSessionKeys: async () => new Set<string>(),
    setDismissals: async () => {},
    deleteDismissals: async () => {},
    deleteSessions: async (_agentId, sessionIds) => {
      if (failWrite) {
        failWrite = false;
        throw new Error("postgres is away");
      }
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
      blockNext = sessionId;
    },
    releaseUpserts: () => {
      releaseUpsert?.();
      releaseUpsert = null;
    },
  }) as Harness;
}

const flush = async () => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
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

    await vi.advanceTimersByTimeAsync(REHOLD_BASE_MS);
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
    h.releaseUpserts();
    await flush();

    expect(h.upserted).toEqual(["s1", "s2", "s1"]);
    expect(h.deleted).toEqual([]);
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

  beforeEach(() => {
    dials.length = 0;
  });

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
