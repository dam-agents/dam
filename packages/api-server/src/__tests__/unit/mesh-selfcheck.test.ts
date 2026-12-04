// TEST_OVERVIEW: a replica decides whether the ambient mesh carries its own outbound connections, and must never take the whole fleet out. Replicas publish their round's verdict on one shared Redis and dial each other's published addresses, so the suite drives several real replicas that consume each other's real publications through the same scheduler the process runs. A round counts as broken only while two other replicas report themselves well, so a mesh-wide fault, or one pod's inbound fault, leaves every replica Ready. Readiness needs four broken rounds and returns on the first good one; liveness needs a ten-minute streak or six slow event-loop windows. A hung or failing Redis fails open, and no fresh round for 45 seconds drops the old verdict.
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createMeshSelfcheck,
  type DialOutcome,
  type MeshSelfcheckDeps,
} from "../../core/mesh-selfcheck.js";

const RELEASE = "platform";
const PORT = 4000;
const ROUND_MS = 15_000;
const TTL_MS = 30_000;

interface Clock {
  now: number;
}

type RedisPort = MeshSelfcheckDeps["redis"];

function keyOf(name: string): string {
  return `${RELEASE}:mesh-selfcheck:${name}`;
}

function urlOf(ip: string): string {
  return `http://${ip}:${PORT}/api/health`;
}

function sharedRedis(clock: Clock) {
  const entries = new Map<string, { value: string; expiresAt: number }>();
  const state = {
    scans: 0,
    scansInFlight: 0,
    mostScansInFlight: 0,
    hangScan: false,
  };
  const live = (key: string) => {
    const entry = entries.get(key);
    if (entry === undefined) return undefined;
    if (entry.expiresAt <= clock.now) {
      entries.delete(key);
      return undefined;
    }
    return entry;
  };
  const port: RedisPort = {
    async scan(_cursor: string, _match: string, pattern: string) {
      state.scans += 1;
      state.scansInFlight += 1;
      state.mostScansInFlight = Math.max(
        state.mostScansInFlight,
        state.scansInFlight,
      );
      if (state.hangScan) return new Promise(() => {});
      const prefix = pattern.slice(0, -1);
      state.scansInFlight -= 1;
      return [
        "0",
        [...entries.keys()].filter((key) => key.startsWith(prefix)),
      ] as unknown as [string, string[]];
    },
    async mget(...keys: string[]) {
      return keys.map((key) => live(key)?.value ?? null);
    },
    async set(key: string, value: string, _mode: string, ttlMs: number) {
      entries.set(key, { value, expiresAt: clock.now + Number(ttlMs) });
      return "OK";
    },
    async del(...keys: string[]) {
      let removed = 0;
      for (const key of keys) if (entries.delete(key)) removed += 1;
      return removed;
    },
  } as unknown as RedisPort;
  return {
    port,
    state,
    read(name: string): { ip: string; ok: boolean; at: number } | undefined {
      const entry = live(keyOf(name));
      return entry === undefined ? undefined : JSON.parse(entry.value);
    },
    seed(name: string, value: unknown): void {
      entries.set(keyOf(name), {
        value: JSON.stringify(value),
        expiresAt: clock.now + TTL_MS,
      });
    },
  };
}

interface Replica {
  name: string;
  ip: string;
  reach: (target: string) => DialOutcome;
}

const ok: DialOutcome = { kind: "ok" };
const unreachable: DialOutcome = {
  kind: "error",
  message: "other side closed",
};

function fleet(
  clock: Clock,
  redis: ReturnType<typeof sharedRedis>,
  replicas: Replica[],
) {
  const dialled: string[] = [];
  const checks = replicas.map((replica) =>
    createMeshSelfcheck({
      redis: redis.port,
      releaseName: RELEASE,
      name: replica.name,
      ip: replica.ip,
      port: PORT,
      now: () => clock.now,
      dial: async (url) => {
        dialled.push(url);
        const target = replicas.find((other) => urlOf(other.ip) === url);
        return target === undefined
          ? { kind: "error", message: `no replica at ${url}` }
          : replica.reach(target.ip);
      },
    }),
  );
  return { checks, dialled };
}

const advanceRounds = async (count: number) => {
  for (let round = 0; round < count; round += 1)
    await vi.advanceTimersByTimeAsync(ROUND_MS);
};

afterEach(() => {
  vi.useRealTimers();
});

describe("mesh self-check", () => {
  it("unreadies the one replica that reaches nobody, and only it", async () => {
    vi.useFakeTimers();
    const clock = { now: 1_700_000_000_000 };
    const redis = sharedRedis(clock);
    let aHealthy = false;
    const { checks } = fleet(clock, redis, [
      { name: "a", ip: "10.0.0.1", reach: () => (aHealthy ? ok : unreachable) },
      { name: "b", ip: "10.0.0.2", reach: () => ok },
      { name: "c", ip: "10.0.0.3", reach: () => ok },
    ]);
    for (const check of checks.slice(1)) check.start();
    await vi.advanceTimersByTimeAsync(0);
    checks[0].start();
    await vi.advanceTimersByTimeAsync(0);
    expect(checks.map((check) => check.ready())).toEqual([true, true, true]);
    await advanceRounds(3);
    expect(checks.map((check) => check.ready())).toEqual([false, true, true]);
    expect(checks[0].snapshot().brokenRounds).toBe(4);
    expect(redis.read("a")?.ok).toBe(false);
    expect(redis.read("b")?.ok).toBe(true);
    aHealthy = true;
    await advanceRounds(1);
    expect(checks[0].ready()).toBe(true);
    expect(checks[0].snapshot().brokenRounds).toBe(0);
  });

  it("keeps every replica ready when no dial answers, a mesh-wide fault", async () => {
    // TEST_SCENARIO: the verdict travels through real publications, so a
    // TEST_SCENARIO: publisher that always wrote ok:true would show in the stored records and
    // TEST_SCENARIO: turn the two witnesses this test relies on into a false broken streak.
    vi.useFakeTimers();
    const clock = { now: 1_700_000_000_000 };
    const redis = sharedRedis(clock);
    const { checks } = fleet(clock, redis, [
      { name: "a", ip: "10.0.0.1", reach: () => unreachable },
      { name: "b", ip: "10.0.0.2", reach: () => unreachable },
      { name: "c", ip: "10.0.0.3", reach: () => unreachable },
    ]);
    for (const check of checks) check.start();
    await advanceRounds(6);
    expect(checks.map((check) => check.ready())).toEqual([true, true, true]);
    expect(checks.map((check) => check.snapshot().brokenRounds)).toEqual([
      0, 0, 0,
    ]);
    expect(["a", "b", "c"].map((name) => redis.read(name)?.ok)).toEqual([
      false,
      false,
      false,
    ]);
  });

  it("needs two witnesses, so one unhappy pair leaves both ready", async () => {
    vi.useFakeTimers();
    const clock = { now: 1_700_000_000_000 };
    const redis = sharedRedis(clock);
    const { checks } = fleet(clock, redis, [
      {
        name: "a",
        ip: "10.0.0.1",
        reach: (target) => (target === "10.0.0.2" ? unreachable : ok),
      },
      { name: "b", ip: "10.0.0.2", reach: () => ok },
    ]);
    for (const check of checks) check.start();
    await advanceRounds(6);
    expect(checks.map((check) => check.ready())).toEqual([true, true]);
    expect(redis.read("a")?.ok).toBe(false);
    expect(redis.read("b")?.ok).toBe(true);
  });

  it("passes on a status a sibling answered, such as an older version's 404", async () => {
    vi.useFakeTimers();
    const clock = { now: 1_700_000_000_000 };
    const redis = sharedRedis(clock);
    const { checks } = fleet(clock, redis, [
      {
        name: "a",
        ip: "10.0.0.1",
        reach: () => ({ kind: "status", status: 404 }),
      },
      { name: "b", ip: "10.0.0.2", reach: () => ok },
      { name: "c", ip: "10.0.0.3", reach: () => ok },
    ]);
    for (const check of checks) check.start();
    await advanceRounds(6);
    expect(checks[0].ready()).toBe(true);
  });

  it("ends a hung round at its deadline, fails open, and starts no second round", async () => {
    vi.useFakeTimers();
    const clock = { now: 1_700_000_000_000 };
    const redis = sharedRedis(clock);
    const { checks } = fleet(clock, redis, [
      { name: "a", ip: "10.0.0.1", reach: () => unreachable },
      { name: "b", ip: "10.0.0.2", reach: () => ok },
      { name: "c", ip: "10.0.0.3", reach: () => ok },
    ]);
    for (const check of checks) check.start();
    await advanceRounds(6);
    expect(checks[0].ready()).toBe(false);
    const scansBefore = redis.state.scans;
    redis.state.hangScan = true;
    await vi.advanceTimersByTimeAsync(ROUND_MS);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(redis.state.scans).toBe(scansBefore + 3);
    expect(redis.state.mostScansInFlight).toBe(3);
    expect(checks.map((check) => check.ready())).toEqual([true, true, true]);
    expect(checks[0].snapshot().brokenRounds).toBe(0);
    expect(checks.map((check) => check.live())).toEqual([true, true, true]);
  });

  it("drops a broken verdict once no round reports for 45 seconds", async () => {
    vi.useFakeTimers();
    const clock = { now: 1_700_000_000_000 };
    const redis = sharedRedis(clock);
    const { checks } = fleet(clock, redis, [
      { name: "a", ip: "10.0.0.1", reach: () => unreachable },
      { name: "b", ip: "10.0.0.2", reach: () => ok },
      { name: "c", ip: "10.0.0.3", reach: () => ok },
    ]);
    for (const check of checks) check.start();
    await advanceRounds(5);
    expect(checks[0].ready()).toBe(false);
    for (const check of checks) await check.stop();
    clock.now += 46_000;
    expect(checks[0].ready()).toBe(true);
    expect(checks[0].live()).toBe(true);
  });

  it("ignores a sibling record whose address is not an IP", async () => {
    const clock = { now: 1_700_000_000_000 };
    const redis = sharedRedis(clock);
    redis.seed("broken", { ip: "10.0.0.999", ok: true, at: clock.now });
    redis.seed("good", { ip: "10.0.0.2", ok: true, at: clock.now });
    const { checks, dialled } = fleet(clock, redis, [
      { name: "a", ip: "10.0.0.1", reach: () => unreachable },
    ]);
    await checks[0].runRound();
    expect(dialled).toEqual([urlOf("10.0.0.2")]);
    expect(checks[0].ready()).toBe(true);
    expect(checks[0].snapshot().brokenRounds).toBe(0);
  });

  it("stops counting a deleted pod once its key expires after 30 seconds", async () => {
    vi.useFakeTimers();
    const clock = { now: 1_700_000_000_000 };
    const redis = sharedRedis(clock);
    const { checks } = fleet(clock, redis, [
      { name: "a", ip: "10.0.0.1", reach: () => unreachable },
      { name: "b", ip: "10.0.0.2", reach: () => ok },
      { name: "c", ip: "10.0.0.3", reach: () => ok },
    ]);
    for (const check of checks) check.start();
    await advanceRounds(5);
    expect(checks[0].ready()).toBe(false);
    clock.now += TTL_MS + 1_000;
    expect(redis.read("b")).toBeUndefined();
    expect(redis.read("c")).toBeUndefined();
    await checks[0].runRound();
    expect(checks[0].ready()).toBe(true);
  });

  it("goes unlive after six slow windows, not five", () => {
    const clock = { now: 1_700_000_000_000 };
    const redis = sharedRedis(clock);
    const { checks } = fleet(clock, redis, [
      { name: "a", ip: "10.0.0.1", reach: () => ok },
    ]);
    for (let window = 0; window < 5; window += 1)
      checks[0].recordEventLoopP99(2_100);
    expect(checks[0].live()).toBe(true);
    checks[0].recordEventLoopP99(2_100);
    expect(checks[0].live()).toBe(false);
    expect(checks[0].snapshot().loopP99Ms).toBe(2_100);
    checks[0].recordEventLoopP99(100);
    expect(checks[0].live()).toBe(true);
  });

  it("does nothing without a pod address and name", async () => {
    const clock = { now: 1_700_000_000_000 };
    const redis = sharedRedis(clock);
    const check = createMeshSelfcheck({
      redis: redis.port,
      releaseName: RELEASE,
      name: undefined,
      ip: undefined,
      port: PORT,
      now: () => clock.now,
      dial: async () => unreachable,
    });
    check.start();
    await check.runRound();
    expect(check.snapshot()).toMatchObject({
      enabled: false,
      ready: true,
      live: true,
      brokenRounds: 0,
    });
    expect(redis.state.scans).toBe(0);
  });
});
