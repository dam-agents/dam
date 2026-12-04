import type {
  OutboxRepo,
  PendingEventRow,
} from "../infrastructure/outbox-repo.js";
import type { StateQueue } from "../infrastructure/state-queue.js";
import type { IsAgentRunning } from "./worker-handler.js";
import type { EventLifecycleNotifier } from "./event-lifecycle.js";
import type { Db } from "db";

export interface CronSweep {
  tick(): Promise<void>;
}

interface CronSweepDeps {
  db: Db;
  outboxRepo: OutboxRepo;
  queue: StateQueue;
  agentRunningPort: IsAgentRunning;
  notifyLifecycle?: EventLifecycleNotifier;
  log: (msg: string) => void;
  runningCheckConcurrency?: number;
  runningCheckTimeoutMs?: number;
  expiryBatchSize?: number;
  expiryBatchesPerTick?: number;
}

const DEFAULT_RUNNING_CHECK_CONCURRENCY = 16;
const DEFAULT_RUNNING_CHECK_TIMEOUT_MS = 5_000;
const DEFAULT_EXPIRY_BATCH_SIZE = 500;
const DEFAULT_EXPIRY_BATCHES_PER_TICK = 5;

type RunningCheck =
  | { state: "running" }
  | { state: "stopped" }
  | { state: "unknown"; reason: string };

/* UNIT_BOUNDARY_DESCRIPTION: the sweep that re-enqueues agents that are behind and disposes of expired events. An expired trigger is locked, handed to the schedules listener, and deleted only if that listener succeeded, all in one transaction, so a fire's expiry reaches its Schedule and a worker's dispatch receipt cannot land on a row the sweep is about to delete. The listener writes through the pool while the sweep's transaction holds one connection, and one tick runs at a time per replica, so a listener waits on the sweep's row lock rather than on another sweep. */
export function createCronSweep(deps: CronSweepDeps): CronSweep {
  const checkConcurrency =
    deps.runningCheckConcurrency ?? DEFAULT_RUNNING_CHECK_CONCURRENCY;
  const checkTimeoutMs =
    deps.runningCheckTimeoutMs ?? DEFAULT_RUNNING_CHECK_TIMEOUT_MS;
  const expiryBatchSize = deps.expiryBatchSize ?? DEFAULT_EXPIRY_BATCH_SIZE;
  const expiryBatchesPerTick =
    deps.expiryBatchesPerTick ?? DEFAULT_EXPIRY_BATCHES_PER_TICK;
  let running = false;

  async function checkRunning(agentId: string): Promise<RunningCheck> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(
            new Error(
              `running-state check timed out after ${checkTimeoutMs}ms`,
            ),
          );
        }, checkTimeoutMs);
        timer.unref?.();
      });
      const isRunning = await Promise.race([
        deps.agentRunningPort.isRunning(agentId),
        deadline,
      ]);
      return isRunning ? { state: "running" } : { state: "stopped" };
    } catch (err) {
      return { state: "unknown", reason: (err as Error).message };
    } finally {
      clearTimeout(timer);
    }
  }

  async function checkAll(agentIds: string[]): Promise<RunningCheck[]> {
    const checks = new Array<RunningCheck>(agentIds.length);
    let next = 0;
    let unknowns = 0;
    let unavailable = "";
    const lanes = Array.from(
      { length: Math.min(checkConcurrency, agentIds.length) },
      async () => {
        for (;;) {
          const index = next++;
          if (index >= agentIds.length) return;
          if (unavailable !== "") {
            checks[index] = { state: "unknown", reason: unavailable };
            continue;
          }
          const check = await checkRunning(agentIds[index]!);
          checks[index] = check;
          if (check.state !== "unknown") {
            unknowns = 0;
            continue;
          }
          unknowns += 1;
          if (unknowns >= checkConcurrency) unavailable = check.reason;
        }
      },
    );
    await Promise.all(lanes);
    return checks;
  }

  async function disposeExpiredBatch(after: string | null): Promise<{
    removed: number;
    kept: number;
    after: string | null;
    deferred: PendingEventRow[];
  }> {
    return deps.db.transaction(async (tx) => {
      const expired = await deps.outboxRepo.expiredEvents(tx, {
        after,
        limit: expiryBatchSize,
      });
      if (expired.length === 0) {
        return { removed: 0, kept: 0, after: null, deferred: [] };
      }
      const triggers = expired.filter((e) => e.kind === "trigger");
      const others = expired.filter((e) => e.kind !== "trigger");
      const removedOthers = await deps.outboxRepo.deleteEvents(
        tx,
        others.map((e) => e.id),
      );
      const notified =
        triggers.length === 0
          ? []
          : ((await deps.notifyLifecycle?.(triggers, "expired")) ?? triggers);
      const removedTriggers = await deps.outboxRepo.deleteEvents(
        tx,
        notified.map((e) => e.id),
      );
      return {
        removed: removedOthers + removedTriggers,
        kept: triggers.length - removedTriggers,
        after:
          expired.length < expiryBatchSize
            ? null
            : expired[expired.length - 1]!.id,
        deferred: others,
      };
    });
  }

  async function tick(): Promise<void> {
    if (running) return;
    running = true;
    try {
      const retryable = await deps.outboxRepo.listRetryable();
      const checks = await checkAll(retryable.map((row) => row.agentId));

      const toEnqueue: string[] = [];
      let stopped = 0;
      let unchecked = 0;
      let firstFailure = "";
      retryable.forEach((row, index) => {
        const check = checks[index]!;
        if (check.state === "stopped") {
          stopped += 1;
          return;
        }
        if (check.state === "unknown") {
          unchecked += 1;
          if (firstFailure === "") firstFailure = check.reason;
        }
        toEnqueue.push(row.agentId);
      });

      if (toEnqueue.length > 0) {
        await deps.queue.enqueueMany(toEnqueue);
        deps.log(
          `[runtime-sweep] re-enqueued ${toEnqueue.length} pending rows`,
        );
      }
      if (stopped > 0) {
        deps.log(
          `[runtime-sweep] skipped ${stopped} pending rows for agents that are not Ready`,
        );
      }
      if (unchecked > 0) {
        deps.log(
          `[runtime-sweep] running-state check failed for ${unchecked} pending rows, re-enqueued anyway: ${firstFailure}`,
        );
      }

      let after: string | null = null;
      for (let page = 0; page < expiryBatchesPerTick; page += 1) {
        const batch = await disposeExpiredBatch(after);
        if (batch.deferred.length > 0) {
          await deps.notifyLifecycle?.(batch.deferred, "expired");
        }
        if (batch.removed > 0) {
          deps.log(`[runtime-sweep] dropped-expired ${batch.removed} events`);
        }
        if (batch.kept > 0) {
          deps.log(
            `[runtime-sweep] kept ${batch.kept} expired trigger events whose listener failed; the next tick retries them`,
          );
        }
        if (batch.after === null) break;
        after = batch.after;
      }
    } catch (err) {
      const e = err as Error & { cause?: unknown };
      const cause =
        e.cause instanceof Error ? e.cause.message : String(e.cause);
      deps.log(`[runtime-sweep] tick failed: ${e.message} | cause: ${cause}`);
    } finally {
      running = false;
    }
  }

  return { tick };
}
