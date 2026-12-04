// TEST_OVERVIEW: Two api-server replicas share one Redis and one queue per
// TEST_OVERVIEW: periodic job. A tick that outlasts its period must not run
// TEST_OVERVIEW: twice at once: the next occurrence, picked up by the other
// TEST_OVERVIEW: replica, is skipped rather than queued. Different jobs hold
// TEST_OVERVIEW: their own locks, so a slow one never stalls the others, and a
// TEST_OVERVIEW: lock that expired is not deleted by the run it belonged to.
import { describe, it, expect, vi, beforeEach } from "vitest";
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

function fakeRedis(): Redis & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    async set(key: string, value: string, ...args: unknown[]) {
      if (args.includes("NX") && values.has(key)) return null;
      values.set(key, String(value));
      return "OK";
    },
    async eval(script: string, _keys: number, key: string, token: string) {
      if (values.get(key) !== token) return 0;
      if (script.includes("pexpire")) return 1;
      values.delete(key);
      return 1;
    },
  } as unknown as Redis & { values: Map<string, string> };
}

const replica = (redis: Redis, log: (msg: string) => void = () => {}) =>
  createPeriodicJobs({ connection: {}, redis, log });

const nextOccurrence = (name: string, replica: number) =>
  processors.get(`periodic.${name}`)![replica]!();

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

beforeEach(() => processors.clear());

describe("periodic jobs: one run at a time", () => {
  /**
   * TEST_SCENARIO: A storage pass outlasts its interval. The scheduler places
   * the next occurrence while the first still runs, and the other replica
   * picks it up. The handler must not enter a second time.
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
    };
    const first = replica(redis, (msg) => logs.push(msg));
    const second = replica(redis, (msg) => logs.push(msg));
    await first.register("slow-sweep", 1_000, tick);
    await second.register("slow-sweep", 1_000, tick);

    const current = nextOccurrence("slow-sweep", 0);
    await flush();
    expect(started).toBe(1);

    const next = nextOccurrence("slow-sweep", 1);
    await flush();
    expect(started).toBe(1);
    expect(most).toBe(1);
    expect(logs.some((msg) => msg.includes("skipped"))).toBe(true);

    gate.resolve();
    await Promise.all([current, next]);
    expect(redis.values.has("periodic.slow-sweep:running")).toBe(false);

    const later = nextOccurrence("slow-sweep", 1);
    await flush();
    expect(started).toBe(2);
    gate.resolve();
    await later;
  });

  /**
   * TEST_SCENARIO: Two unrelated jobs run at the same moment. Each holds its
   * own lock, so neither waits for the other.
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
   * TEST_SCENARIO: A replica dies holding the lock, so the TTL takes it away
   * while its tick is still in flight. Another replica runs, and the dead
   * replica's late release must not delete the new holder's lock.
   */
  it("a run whose lock expired does not release another replica's lock", async () => {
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
    await dead.register("sweep", 1_000, tick);
    await survivor.register("sweep", 1_000, tick);

    const stale = nextOccurrence("sweep", 0);
    await flush();
    redis.values.delete("periodic.sweep:running");

    const fresh = nextOccurrence("sweep", 1);
    await flush();
    expect(started).toBe(2);

    gates[0]!.resolve();
    await stale;
    expect(redis.values.has("periodic.sweep:running")).toBe(true);

    gates[1]!.resolve();
    await fresh;
    expect(redis.values.has("periodic.sweep:running")).toBe(false);
  });
});
