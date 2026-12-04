// TEST_OVERVIEW: Two api-server replicas share one Redis and one queue per
// TEST_OVERVIEW: periodic job. A tick that outlasts its period must not run
// TEST_OVERVIEW: twice at once: the next occurrence, picked up by the other
// TEST_OVERVIEW: replica, is skipped rather than queued. The lease outlives a
// TEST_OVERVIEW: run while it is renewed, renewal stops after a fixed hold so a
// TEST_OVERVIEW: stuck run cannot block the job install-wide, and a lease that
// TEST_OVERVIEW: expired is not released by the run it belonged to. Different
// TEST_OVERVIEW: jobs hold their own leases, so a slow one never stalls them.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { Redis } from "ioredis";

const { processors } = vi.hoisted(() => ({
  processors: new Map<string, (() => Promise<unknown>)[]>(),
}));

vi.mock("bullmq", () => ({
  Queue: class {
    constructor(public name: string) {}
    async upsertJobScheduler() {}
    async obliterate() {}
    async close() {}
  },
  Worker: class {
    constructor(
      public name: string,
      processor: () => Promise<unknown>,
    ) {
      const list = processors.get(name) ?? [];
      list.push(processor);
      processors.set(name, list);
    }
    on() {}
    async run() {}
    async close() {}
  },
}));

const { createPeriodicJobs } = await import("../../core/periodic-jobs.js");

type Entry = { value: string; expiresAt: number | null };
type FakeRedis = Redis & {
  entries: Map<string, Entry>;
  expire(key: string): void;
  valueOf(key: string): string | null;
};

/**
 * TEST_SCENARIO: The lease scripts are the store's whole contract: each
 * compares KEYS[1] with ARGV[1] before it extends or deletes the key, and the
 * store refuses any other script, so an unconditional DEL cannot pass. Keys
 * expire on the faked clock the same way Redis expires them.
 */
function fakeRedis(): FakeRedis {
  const entries = new Map<string, Entry>();
  const live = (key: string) => {
    const entry = entries.get(key);
    if (entry?.expiresAt != null && entry.expiresAt <= Date.now()) {
      entries.delete(key);
      return undefined;
    }
    return entry;
  };
  return {
    entries,
    expire: (key: string) => void entries.delete(key),
    valueOf: (key: string) => live(key)?.value ?? null,
    async set(key: string, value: string, ...args: unknown[]) {
      if (args.includes("NX") && live(key)) return null;
      const px = args.indexOf("PX");
      entries.set(key, {
        value: String(value),
        expiresAt: px === -1 ? null : Date.now() + Number(args[px + 1]),
      });
      return "OK";
    },
    async eval(
      script: string,
      _keys: number,
      key: string,
      token: string,
      ttl?: string,
    ) {
      const entry = live(key);
      if (
        script.includes(`redis.call("get", KEYS[1]) == ARGV[1]`) &&
        entry?.value !== token
      )
        return 0;
      if (script.includes(`redis.call("pexpire", KEYS[1], ARGV[2])`)) {
        if (!entry) return 0;
        entry.expiresAt = Date.now() + Number(ttl);
        return 1;
      }
      if (script.includes(`redis.call("del", KEYS[1])`)) {
        entries.delete(key);
        return 1;
      }
      throw new Error(`the store does not run this script: ${script}`);
    },
  } as unknown as FakeRedis;
}

const replica = (redis: Redis, log: (msg: string) => void = () => {}) =>
  createPeriodicJobs({ connection: {}, redis, log });

const nextOccurrence = (name: string, replica: number) =>
  processors.get(`periodic.${name}`)![replica]!();

const flush = () => vi.advanceTimersByTimeAsync(0);

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

beforeEach(() => {
  processors.clear();
  vi.useFakeTimers();
});

afterEach(() => vi.useRealTimers());

describe("periodic jobs: one run at a time", () => {
  /**
   * TEST_SCENARIO: A storage pass outlasts its interval. The scheduler places
   * the next occurrence while the first still runs, and the other replica
   * picks it up. The handler must not enter a second time, and the run that
   * does happen still hands its result back to the queue.
   */
  it("skips an occurrence that finds the previous run still going", async () => {
    const redis = fakeRedis();
    const logs: string[] = [];
    const gate = deferred();
    let started = 0;
    let running = 0;
    let most = 0;
    const tick = async () => {
      started += 1;
      running += 1;
      most = Math.max(most, running);
      await gate.promise;
      running -= 1;
      return "swept";
    };
    const first = replica(redis, (msg) => logs.push(msg));
    const second = replica(redis, (msg) => logs.push(msg));
    await first.register("slow-sweep", 60_000, tick);
    await second.register("slow-sweep", 60_000, tick);

    const current = nextOccurrence("slow-sweep", 0);
    await flush();
    expect(started).toBe(1);

    const next = nextOccurrence("slow-sweep", 1);
    await flush();
    expect(started).toBe(1);
    expect(most).toBe(1);
    expect(logs.some((msg) => msg.includes("skipped"))).toBe(true);

    gate.resolve();
    expect(await current).toBe("swept");
    expect(await next).toBeUndefined();
    expect(redis.valueOf("periodic.slow-sweep:running")).toBe(null);

    const later = nextOccurrence("slow-sweep", 1);
    await flush();
    expect(started).toBe(2);
    gate.resolve();
    await later;
  });

  /**
   * TEST_SCENARIO: Two unrelated jobs run at the same moment. Each holds its
   * own lease, so neither waits for the other.
   */
  it("runs different jobs in parallel", async () => {
    const redis = fakeRedis();
    const gate = deferred();
    const started: string[] = [];
    const tick = (name: string) => async () => {
      started.push(name);
      await gate.promise;
    };
    const jobs = replica(redis);
    await jobs.register("first-job", 1_000, tick("first"));
    await jobs.register("second-job", 1_000, tick("second"));

    const runs = [
      nextOccurrence("first-job", 0),
      nextOccurrence("second-job", 0),
    ];
    await flush();
    expect(started).toEqual(["first", "second"]);

    gate.resolve();
    await Promise.all(runs);
  });

  /**
   * TEST_SCENARIO: A run lasts longer than the initial lease. The renewal must
   * keep the lease alive, or the other replica starts a second run of it.
   */
  it("keeps the lease while the run renews it", async () => {
    const redis = fakeRedis();
    const gate = deferred();
    let started = 0;
    const tick = async () => {
      started += 1;
      await gate.promise;
    };
    const first = replica(redis);
    const second = replica(redis);
    await first.register("sweep", 60_000, tick);
    await second.register("sweep", 60_000, tick);

    const current = nextOccurrence("sweep", 0);
    await flush();
    await vi.advanceTimersByTimeAsync(130_000);
    expect(started).toBe(1);

    const next = nextOccurrence("sweep", 1);
    await flush();
    expect(started).toBe(1);

    gate.resolve();
    await Promise.all([current, next]);
  });

  /**
   * TEST_SCENARIO: A tick hangs for good. Its renewal must stop after the fixed
   * hold, so the lease expires and the other replica runs the job again.
   */
  it("stops renewing a run that holds the lease for too long", async () => {
    const redis = fakeRedis();
    const logs: string[] = [];
    const gate = deferred();
    let started = 0;
    const tick = async () => {
      started += 1;
      await gate.promise;
    };
    const first = replica(redis, (msg) => logs.push(msg));
    const second = replica(redis, (msg) => logs.push(msg));
    await first.register("sweep", 60_000, tick);
    await second.register("sweep", 60_000, tick);

    const current = nextOccurrence("sweep", 0);
    await flush();
    await vi.advanceTimersByTimeAsync(645_000);
    expect(logs.some((msg) => msg.includes("no longer renewed"))).toBe(true);

    const next = nextOccurrence("sweep", 1);
    await flush();
    expect(started).toBe(2);

    gate.resolve();
    await Promise.all([current, next]);
  });

  /**
   * TEST_SCENARIO: Another replica takes the lease, so a renewal finds it
   * gone. The run must say so, naming the job.
   */
  it("says when a run lost its lease", async () => {
    const redis = fakeRedis();
    const logs: string[] = [];
    const gate = deferred();
    const tick = async () => {
      await gate.promise;
    };
    const jobs = replica(redis, (msg) => logs.push(msg));
    await jobs.register("sweep", 60_000, tick);

    const current = nextOccurrence("sweep", 0);
    await flush();
    redis.entries.set("periodic.sweep:running", {
      value: "another-replica",
      expiresAt: null,
    });

    await vi.advanceTimersByTimeAsync(20_000);
    expect(
      logs.some((msg) => msg.includes("periodic job sweep lost its lock")),
    ).toBe(true);

    gate.resolve();
    await current;
    expect(redis.valueOf("periodic.sweep:running")).toBe("another-replica");
  });

  /**
   * TEST_SCENARIO: A replica dies holding the lease, so the TTL takes it away
   * while its tick is still in flight. Another replica runs, and the dead
   * replica's late release must not delete the new holder's lease.
   */
  it("a run whose lease expired does not release another replica's lease", async () => {
    const redis = fakeRedis();
    const gates = [deferred(), deferred()];
    let started = 0;
    const tick = async () => {
      const gate = gates[started]!;
      started += 1;
      await gate.promise;
    };
    const dead = replica(redis);
    const survivor = replica(redis);
    await dead.register("sweep", 60_000, tick);
    await survivor.register("sweep", 60_000, tick);

    const stale = nextOccurrence("sweep", 0);
    await flush();
    redis.expire("periodic.sweep:running");

    const fresh = nextOccurrence("sweep", 1);
    await flush();
    expect(started).toBe(2);

    gates[0]!.resolve();
    await stale;
    expect(redis.valueOf("periodic.sweep:running")).not.toBe(null);

    gates[1]!.resolve();
    await fresh;
    expect(redis.valueOf("periodic.sweep:running")).toBe(null);
  });
});
