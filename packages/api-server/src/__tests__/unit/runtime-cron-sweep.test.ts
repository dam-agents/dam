/** TEST_OVERVIEW: the cron sweep's re-enqueue gate — the recovery path that
 *  re-dispatches outbox rows an agent is behind on. A row belonging to an agent
 *  that is not Ready is left for a later tick, because the worker could only
 *  exit clean; a row whose running state could not be determined is still
 *  re-enqueued, so a failing check never silences the recovery path. */
import { describe, it, expect } from "vitest";
import { createCronSweep } from "../../modules/runtime-delivery/services/cron-sweep.js";
import type { Db } from "db";
import type {
  OutboxRepo,
  OutboxRow,
  PendingEventRow,
} from "../../modules/runtime-delivery/infrastructure/outbox-repo.js";
import {
  createEventLifecycleNotifier,
  type EventLifecycleNotifier,
} from "../../modules/runtime-delivery/services/event-lifecycle.js";
import { outboxRow } from "../helpers/outbox-row.js";
import type { StateQueue } from "../../modules/runtime-delivery/infrastructure/state-queue.js";

function row(agentId: string): OutboxRow {
  return outboxRow({ agentId, version: 3, lastSettledVersion: 2 });
}

function expiredEvent(id: string, kind = "trigger"): PendingEventRow {
  return {
    id,
    agentId: "agent-expired",
    kind: kind as PendingEventRow["kind"],
    payload: {},
    version: 4,
    expiresAt: new Date("2026-06-12T09:00:00Z"),
  };
}

function harness(opts: {
  retryable: OutboxRow[];
  isRunning: (agentId: string) => Promise<boolean>;
  runningCheckTimeoutMs?: number;
  runningCheckConcurrency?: number;
  expired?: PendingEventRow[];
  notifyLifecycle?: EventLifecycleNotifier;
  expiryBatchSize?: number;
  expiryBatchesPerTick?: number;
}) {
  const enqueued: string[] = [];
  const logs: string[] = [];
  const reads: (string | null)[] = [];
  let expired = opts.expired ?? [];
  const deleted: string[][] = [];
  const committed: string[] = [];
  const outboxRepo = {
    listRetryable: async () => opts.retryable,
    expiredEvents: async (_tx: unknown, input: { after: string | null }) => {
      reads.push(input.after);
      const batch = expired
        .filter((e) => input.after === null || e.id > input.after)
        .sort((a, b) => a.id.localeCompare(b.id))
        .slice(0, opts.expiryBatchSize ?? 500);
      return batch;
    },
    deleteEvents: async (_tx: unknown, ids: string[]) => {
      deleted.push(ids);
      expired = expired.filter((e) => !ids.includes(e.id));
      return ids.length;
    },
  } as unknown as OutboxRepo;
  const db = {
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      const before = expired.map((e) => e.id);
      const result = await fn({});
      committed.push(
        ...before.filter((id) => !expired.some((e) => e.id === id)),
      );
      return result;
    },
  } as unknown as Db;
  const queue = {
    enqueue: async (agentId: string) => {
      enqueued.push(agentId);
    },
    enqueueMany: async (agentIds: string[]) => {
      enqueued.push(...agentIds);
    },
  } as unknown as StateQueue;
  const sweep = createCronSweep({
    db,
    outboxRepo,
    queue,
    agentRunningPort: { isRunning: opts.isRunning },
    log: (msg) => logs.push(msg),
    ...(opts.notifyLifecycle ? { notifyLifecycle: opts.notifyLifecycle } : {}),
    ...(opts.runningCheckTimeoutMs !== undefined
      ? { runningCheckTimeoutMs: opts.runningCheckTimeoutMs }
      : {}),
    ...(opts.runningCheckConcurrency !== undefined
      ? { runningCheckConcurrency: opts.runningCheckConcurrency }
      : {}),
    ...(opts.expiryBatchSize !== undefined
      ? { expiryBatchSize: opts.expiryBatchSize }
      : {}),
    ...(opts.expiryBatchesPerTick !== undefined
      ? { expiryBatchesPerTick: opts.expiryBatchesPerTick }
      : {}),
  });
  return {
    sweep,
    enqueued,
    logs,
    deleted,
    reads,
    committed,
    expiredLeft: () => expired.length,
  };
}

describe("runtime cron-sweep", () => {
  /** TEST_SCENARIO: a mixed batch enqueues only the agent that is Ready. */
  it("re-enqueues rows for running agents only", async () => {
    const running = new Set(["agent-live"]);
    const { sweep, enqueued } = harness({
      retryable: [row("agent-live"), row("agent-stopped")],
      isRunning: async (id) => running.has(id),
    });

    await sweep.tick();

    expect(enqueued).toEqual(["agent-live"]);
  });

  /** TEST_SCENARIO: an all-hibernated batch enqueues nothing, which is what
   *  breaks the fixed-cadence re-sync loop. */
  it("skips every row when no agent is running", async () => {
    const { sweep, enqueued } = harness({
      retryable: [row("agent-a"), row("agent-b")],
      isRunning: async () => false,
    });

    await sweep.tick();

    expect(enqueued).toEqual([]);
  });

  /** TEST_SCENARIO: skipping defers delivery, it does not drop it — the row is
   *  re-enqueued on the first tick after the agent reports Ready. */
  it("delivers a skipped row on the tick after its agent becomes Ready", async () => {
    const running = new Set<string>();
    const { sweep, enqueued } = harness({
      retryable: [row("agent-waking")],
      isRunning: async (id) => running.has(id),
    });

    await sweep.tick();
    expect(enqueued).toEqual([]);

    running.add("agent-waking");
    await sweep.tick();

    expect(enqueued).toEqual(["agent-waking"]);
  });

  /** TEST_SCENARIO: a rejecting check is "unknown", not "stopped" — the row is
   *  re-enqueued and the worker re-applies the same gate one step later. */
  it("re-enqueues when the running-state check rejects", async () => {
    const { sweep, enqueued, logs } = harness({
      retryable: [row("agent-x")],
      isRunning: async () => {
        throw new Error("k8s unreachable");
      },
    });

    await sweep.tick();

    expect(enqueued).toEqual(["agent-x"]);
    expect(logs.join("\n")).toContain("running-state check failed for 1");
    expect(logs.join("\n")).toContain("k8s unreachable");
  });

  /** TEST_SCENARIO: a synchronous throw is caught on the same path as a
   *  rejected promise. */
  it("re-enqueues when the running-state check throws synchronously", async () => {
    const { sweep, enqueued } = harness({
      retryable: [row("agent-x")],
      isRunning: (): Promise<boolean> => {
        throw new Error("client not initialised");
      },
    });

    await sweep.tick();

    expect(enqueued).toEqual(["agent-x"]);
  });

  /** TEST_SCENARIO: a check that never settles cannot wedge the tick — the
   *  deadline resolves it as unknown and the sweep runs to completion. */
  it("re-enqueues and completes the tick when the running-state check hangs", async () => {
    const { sweep, enqueued, logs, reads } = harness({
      retryable: [row("agent-hung")],
      isRunning: () => new Promise<boolean>(() => {}),
      runningCheckTimeoutMs: 10,
    });

    await sweep.tick();

    expect(enqueued).toEqual(["agent-hung"]);
    expect(logs.join("\n")).toContain("timed out after 10ms");
    expect(reads).toEqual([null]);
  });

  /** TEST_SCENARIO: the expired-event drop is not gated on the running check,
   *  so it still runs on a tick where every row is skipped. */
  it("drops expired events even when every row is skipped", async () => {
    const { sweep, enqueued, expiredLeft } = harness({
      retryable: [row("agent-a")],
      isRunning: async () => false,
      expired: [expiredEvent("sched-1:1")],
    });

    await sweep.tick();

    expect(enqueued).toEqual([]);
    expect(expiredLeft()).toBe(0);
  });

  /** TEST_SCENARIO: while the readiness source is down every check is a live
   *  Kubernetes read, so the sweep stops asking after one round of failures
   *  instead of reissuing that read for every row it scanned. Rows it never
   *  asked about are unknown, so they still re-enqueue. A lane can already be
   *  mid-read when another trips the threshold, so the bound is the lanes twice
   *  over, not the scan. */
  it("stops checking after a round of failures and re-enqueues the rest", async () => {
    const asked: string[] = [];
    const { sweep, enqueued } = harness({
      retryable: [
        row("agent-a"),
        row("agent-b"),
        row("agent-c"),
        row("agent-d"),
        row("agent-e"),
        row("agent-f"),
      ],
      runningCheckConcurrency: 2,
      isRunning: async (id) => {
        asked.push(id);
        throw new Error("k8s unreachable");
      },
    });

    await sweep.tick();

    expect(asked.length).toBeLessThanOrEqual(3);
    expect(enqueued).toHaveLength(6);
  });

  /** TEST_SCENARIO: the threshold is a round of failures with no success
   *  between them, not a running total. Transient errors scattered through a
   *  long tick must not convince the sweep the readiness source is down, which
   *  would call every remaining row unknown and re-enqueue a job for each
   *  stopped agent. Two lanes cannot reach the fourth row before a success has
   *  landed, so the reset is what keeps the scan going. */
  it("keeps checking when failures are scattered between successes", async () => {
    const failing = new Set(["agent-a", "agent-d"]);
    const asked: string[] = [];
    const { sweep, enqueued } = harness({
      retryable: [
        row("agent-a"),
        row("agent-b"),
        row("agent-c"),
        row("agent-d"),
        row("agent-e"),
        row("agent-f"),
        row("agent-g"),
        row("agent-h"),
      ],
      runningCheckConcurrency: 2,
      isRunning: async (id) => {
        asked.push(id);
        if (failing.has(id)) throw new Error("transient");
        return true;
      },
    });

    await sweep.tick();

    expect(asked).toHaveLength(8);
    expect(enqueued).toHaveLength(8);
  });

  /** TEST_SCENARIO: the skip line reports only agents the check answered for,
   *  so a failed check is never reported as a stopped agent. */
  it("does not report a failed check as a stopped agent", async () => {
    const { sweep, logs } = harness({
      retryable: [row("agent-x")],
      isRunning: async () => {
        throw new Error("403 forbidden");
      },
    });

    await sweep.tick();

    expect(logs.join("\n")).not.toContain("skipped");
  });

  /** TEST_SCENARIO: an expired trigger's listener writes the fire's miss to its
   *  Schedule, so the sweep notifies it while the row is locked and deletes it
   *  only once that listener succeeded. A listener that fails leaves the row in
   *  place, and the next tick notifies it again and deletes it. */
  it("keeps an expired trigger whose listener failed, and deletes it on the retry", async () => {
    const id = "sched-1:1758090000000";
    let attempts = 0;
    const notified: string[] = [];
    const logs: string[] = [];
    const notifyLifecycle = createEventLifecycleNotifier(
      () => async (event) => {
        attempts += 1;
        if (attempts === 1) throw new Error("postgres is down");
        notified.push(event.id);
      },
      (msg) => logs.push(msg),
    );
    const { sweep, deleted, expiredLeft, committed } = harness({
      retryable: [],
      isRunning: async () => true,
      expired: [expiredEvent(id)],
      notifyLifecycle,
    });

    await sweep.tick();

    expect(attempts).toBe(1);
    expect(deleted.flat()).toEqual([]);
    expect(committed).toEqual([]);
    expect(expiredLeft()).toBe(1);
    expect(logs.join("\n")).toContain("listener for");

    await sweep.tick();

    expect(notified).toEqual([id]);
    expect(deleted.flat()).toEqual([id]);
    expect(committed).toEqual([id]);
    expect(expiredLeft()).toBe(0);
  });

  /** TEST_SCENARIO: only a trigger's listener settles anything. Every other
   *  kind is deleted and then notified as before, so a notice that failed is
   *  logged rather than turning the retry into duplicate notices with fresh
   *  ids. */
  it("deletes other kinds before notifying them, and does not retry them", async () => {
    const id = "sess-1:1758090000000";
    const notifyLifecycle = createEventLifecycleNotifier(
      () => async () => {
        throw new Error("channel is down");
      },
      () => {},
    );
    const { sweep, deleted, expiredLeft } = harness({
      retryable: [],
      isRunning: async () => true,
      expired: [expiredEvent(id, "session-message")],
      notifyLifecycle,
    });

    await sweep.tick();

    expect(deleted.flat()).toEqual([id]);
    expect(expiredLeft()).toBe(0);
  });

  /** TEST_SCENARIO: a large backlog must not arrive as one statement or one
   *  unbounded delete: each pass reads a bounded page past the last id it
   *  examined, and later ticks take what a tick's pages leave. */
  it("pages through the backlog by id and stops at the tick's last page", async () => {
    const ids = [
      "sched-1:1",
      "sched-1:2",
      "sched-1:3",
      "sched-1:4",
      "sched-1:5",
    ];
    const { sweep, reads, deleted, expiredLeft } = harness({
      retryable: [],
      isRunning: async () => true,
      expired: ids.map((id) => expiredEvent(id)),
      expiryBatchSize: 2,
      expiryBatchesPerTick: 2,
    });

    await sweep.tick();

    expect(reads).toEqual([null, "sched-1:2"]);
    expect(deleted.flat()).toEqual([
      "sched-1:1",
      "sched-1:2",
      "sched-1:3",
      "sched-1:4",
    ]);
    expect(expiredLeft()).toBe(1);

    await sweep.tick();

    expect(deleted.flat()).toContain("sched-1:5");
    expect(expiredLeft()).toBe(0);
  });

  /** TEST_SCENARIO: a row a listener left behind keeps its place in the order
   *  and is not re-read within the same tick, so one failing row cannot hold
   *  the rest of the backlog back for that tick. */
  it("moves past a kept row within the tick", async () => {
    const kept = "sched-1:2";
    const notifyLifecycle = createEventLifecycleNotifier(
      () => async (event) => {
        if (event.id === kept) throw new Error("postgres is down");
      },
      () => {},
    );
    const { sweep, reads, deleted, expiredLeft } = harness({
      retryable: [],
      isRunning: async () => true,
      expired: ["sched-1:1", kept, "sched-1:3"].map((id) => expiredEvent(id)),
      notifyLifecycle,
      expiryBatchSize: 1,
      expiryBatchesPerTick: 5,
    });

    await sweep.tick();

    expect(reads).toEqual([null, "sched-1:1", kept, "sched-1:3"]);
    expect(deleted.flat()).toEqual(["sched-1:1", "sched-1:3"]);
    expect(expiredLeft()).toBe(1);
  });
});
