import { randomUUID } from "node:crypto";
import { Queue, Worker, type ConnectionOptions } from "bullmq";
import type { Redis } from "ioredis";

const PERIODIC_QUEUE_PREFIX = "periodic.";
const RUN_TTL_MS = 60_000;
const REFRESH_EVERY_MS = RUN_TTL_MS / 3;
const MAX_HOLD_MS = 10 * 60_000;
export const REFRESH_SCRIPT = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("pexpire", KEYS[1], ARGV[2]) else return 0 end`;
export const RELEASE_SCRIPT = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;

export interface PeriodicJobs {
  register(
    name: string,
    everyMs: number,
    tick: () => Promise<unknown>,
  ): Promise<void>;
  retire(name: string): Promise<void>;
  start(): void;
  close(): Promise<void>;
}

const RESCHEDULE_EVERY_MS = 10 * 60 * 1000;

/** UNIT_BOUNDARY_DESCRIPTION: Every periodic job runs on its own queue, and the scheduler places the next occurrence as soon as a run starts, so a run that outlasts its period would otherwise overlap itself on another replica. A lock in Redis, per job, held for the run and refreshed while it lasts, makes that next occurrence a no-op: the queue stays one occurrence per period, the lock makes one run at a time install-wide. A replica that dies keeps the lock only until the TTL, and a release or refresh never touches a lock another replica has since taken. The lock is a lease, not a fence: a run that stalls past its TTL can overlap its successor. Renewal is single-flight and stops after a fixed hold, so one stuck tick cannot keep every replica from running the job forever; from then the lease expires on its own, at worst one renewal late, which bounds an over-long run's hold at the hold plus the TTL plus one renewal interval. */
export function createPeriodicJobs(opts: {
  connection: ConnectionOptions;
  redis: Redis;
  log: (msg: string) => void;
}): PeriodicJobs {
  const queues: Queue[] = [];
  const workers: Worker[] = [];
  let started = false;

  const runOnce = async (
    name: string,
    tick: () => Promise<unknown>,
  ): Promise<unknown> => {
    const key = `${PERIODIC_QUEUE_PREFIX}${name}:running`;
    const token = randomUUID();
    if ((await opts.redis.set(key, token, "PX", RUN_TTL_MS, "NX")) !== "OK") {
      opts.log(`periodic job ${name} skipped: the previous run is still going`);
      return;
    }
    const heldAt = performance.now();
    let renewing = false;
    const refresh = setInterval(() => {
      if (renewing) return;
      if (performance.now() - heldAt >= MAX_HOLD_MS) {
        clearInterval(refresh);
        opts.log(
          `periodic job ${name} ran for ${MAX_HOLD_MS / 60_000} minutes; its lock is no longer renewed, so another replica may run it too`,
        );
        return;
      }
      renewing = true;
      void opts.redis
        .eval(REFRESH_SCRIPT, 1, key, token, String(RUN_TTL_MS))
        .then((renewed) => {
          if (renewed !== 0) return;
          clearInterval(refresh);
          opts.log(
            `periodic job ${name} lost its lock; another replica may run it too`,
          );
        })
        .catch((err: unknown) => {
          clearInterval(refresh);
          opts.log(`periodic job ${name} lock refresh failed: ${err}`);
        })
        .finally(() => {
          renewing = false;
        });
    }, REFRESH_EVERY_MS);
    refresh.unref?.();
    try {
      return await tick();
    } finally {
      clearInterval(refresh);
      await opts.redis
        .eval(RELEASE_SCRIPT, 1, key, token)
        .catch((err: unknown) =>
          opts.log(`periodic job ${name} lock release failed: ${err}`),
        );
    }
  };

  const upsert = (queue: Queue, name: string, everyMs: number) =>
    queue.upsertJobScheduler(
      name,
      { every: everyMs },
      {
        name,
        opts: {
          removeOnComplete: { age: 3600, count: 24 },
          removeOnFail: { age: 86_400, count: 50 },
        },
      },
    );

  const reupserts: (() => Promise<unknown>)[] = [];
  const rescheduler = setInterval(() => {
    for (const reupsert of reupserts) {
      void reupsert().catch((err) =>
        opts.log(`scheduler re-upsert failed: ${err}`),
      );
    }
  }, RESCHEDULE_EVERY_MS);
  rescheduler.unref?.();

  return {
    async register(name, everyMs, tick) {
      const queueName = `${PERIODIC_QUEUE_PREFIX}${name}`;
      const queue = new Queue(queueName, { connection: opts.connection });
      queues.push(queue);
      await upsert(queue, name, everyMs);
      reupserts.push(() => upsert(queue, name, everyMs));
      const worker = new Worker(queueName, () => runOnce(name, tick), {
        connection: opts.connection,
        concurrency: 1,
        autorun: false,
      });
      worker.on("failed", (_job, err) => {
        opts.log(`periodic job ${name} failed: ${err.message}`);
      });
      workers.push(worker);
      if (started) void worker.run();
    },

    async retire(name) {
      const queue = new Queue(`${PERIODIC_QUEUE_PREFIX}${name}`, {
        connection: opts.connection,
      });
      await queue.obliterate({ force: true });
      await queue.close();
    },

    start() {
      started = true;
      for (const worker of workers) void worker.run();
    },

    async close() {
      clearInterval(rescheduler);
      await Promise.all(workers.map((w) => w.close()));
      await Promise.all(queues.map((q) => q.close()));
    },
  };
}
