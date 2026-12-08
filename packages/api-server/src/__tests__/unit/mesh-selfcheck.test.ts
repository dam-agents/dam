// TEST_OVERVIEW: a replica decides whether the ambient mesh carries its own outbound connections, and must never take the whole fleet out. Replicas publish their round's verdict on one shared Redis and dial each other's published addresses, so the suite drives several real replicas that consume each other's real publications through the same scheduler the process runs. A round counts as broken only while the replica cannot reach anyone and replicas on two other nodes report themselves well, so a mesh-wide fault, one impaired node, or one pod's inbound fault leaves every replica Ready. Readiness needs four broken rounds and returns on the first good one; liveness needs a ten-minute streak or six slow event-loop windows. A hung or failing Redis fails open, no fresh round for 45 seconds drops the old verdict, and a shutdown publishes nothing more.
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
const BASE_TIME = 1_700_000_000_000;

type RedisPort = MeshSelfcheckDeps["redis"];

interface Record {
  ip: string;
  port?: number;
  node: string;
  ok: boolean;
  at: number;
}

function keyOf(name: string): string {
  return `${RELEASE}:mesh-selfcheck:${name}`;
}

function urlOf(ip: string, port = PORT): string {
  return `http://${ip}:${port}/api/health`;
}

function sharedRedis() {
  const entries = new Map<string, { value: string; expiresAt: number }>();
  const state = {
    scans: 0,
    scansInFlight: 0,
    mostScansInFlight: 0,
    hangScan: false,
    duplicate: "",
    sets: [] as string[],
  };
  const live = (key: string) => {
    const entry = entries.get(key);
    if (entry === undefined) return undefined;
    if (entry.expiresAt <= Date.now()) {
      entries.delete(key);
      return undefined;
    }
    return entry;
  };
  const port: RedisPort = {
    scanStream({ match: pattern }: { match: string }) {
      return (async function* () {
        state.scans += 1;
        state.scansInFlight += 1;
        state.mostScansInFlight = Math.max(
          state.mostScansInFlight,
          state.scansInFlight,
        );
        if (state.hangScan) await new Promise(() => {});
        const prefix = pattern.slice(0, -1);
        state.scansInFlight -= 1;
        const keys = [...entries.keys()].filter((key) =>
          key.startsWith(prefix),
        );
        if (state.duplicate !== "") keys.push(state.duplicate);
        yield keys;
      })();
    },
    async mget(...keys: string[]) {
      return keys.map((key) => live(key)?.value ?? null);
    },
    async set(key: string, value: string, _mode: string, ttlMs: number) {
      state.sets.push(key);
      entries.set(key, { value, expiresAt: Date.now() + Number(ttlMs) });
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
    read(name: string): Record | undefined {
      const entry = live(keyOf(name));
      return entry === undefined ? undefined : JSON.parse(entry.value);
    },
    seed(name: string, value: unknown): void {
      entries.set(keyOf(name), {
        value: JSON.stringify(value),
        expiresAt: Date.now() + TTL_MS,
      });
    },
  };
}

interface Replica {
  name: string;
  ip: string;
  node: string;
  reach: (target: string) => DialOutcome | Promise<DialOutcome>;
}

const ok: DialOutcome = { kind: "ok" };
const unreachable: DialOutcome = {
  kind: "error",
  message: "other side closed",
};

function fleet(redis: ReturnType<typeof sharedRedis>, replicas: Replica[]) {
  const dialled: string[] = [];
  const checks = replicas.map((replica) =>
    createMeshSelfcheck({
      redis: redis.port,
      releaseName: RELEASE,
      name: replica.name,
      ip: replica.ip,
      node: replica.node,
      port: PORT,
      now: () => Date.now(),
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

function startAll(checks: readonly { start(): void }[]): void {
  for (const check of checks) check.start();
}

afterEach(() => {
  vi.useRealTimers();
});

describe("mesh self-check", () => {
  it("unreadies the one replica that reaches nobody, and only it", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_TIME);
    const redis = sharedRedis();
    let aHealthy = false;
    const { checks } = fleet(redis, [
      {
        name: "a",
        ip: "10.0.0.1",
        node: "node-a",
        reach: () => (aHealthy ? ok : unreachable),
      },
      { name: "b", ip: "10.0.0.2", node: "node-b", reach: () => ok },
      { name: "c", ip: "10.0.0.3", node: "node-c", reach: () => ok },
    ]);
    startAll(checks.slice(1));
    await vi.advanceTimersByTimeAsync(0);
    checks[0].start();
    await vi.advanceTimersByTimeAsync(0);
    expect(checks.map((check) => check.ready())).toEqual([true, true, true]);
    await advanceRounds(3);
    expect(checks.map((check) => check.ready())).toEqual([false, true, true]);
    expect(checks[0].snapshot().brokenRounds).toBe(4);
    expect(redis.read("a")?.ok).toBe(false);
    expect(redis.read("b")?.ok).toBe(true);
    expect(redis.read("a")?.node).toBe("node-a");
    aHealthy = true;
    await advanceRounds(1);
    expect(checks[0].ready()).toBe(true);
    expect(checks[0].snapshot().brokenRounds).toBe(0);
  });

  it("keeps every replica ready when no dial answers, a mesh-wide fault", async () => {
    // TEST_SCENARIO: the verdict travels through real publications, so a
    // TEST_SCENARIO: publisher that always wrote ok:true would show in the stored records and
    // TEST_SCENARIO: turn the witness nodes this test relies on into a false broken streak.
    vi.useFakeTimers();
    vi.setSystemTime(BASE_TIME);
    const redis = sharedRedis();
    const { checks } = fleet(redis, [
      { name: "a", ip: "10.0.0.1", node: "node-a", reach: () => unreachable },
      { name: "b", ip: "10.0.0.2", node: "node-b", reach: () => unreachable },
      { name: "c", ip: "10.0.0.3", node: "node-c", reach: () => unreachable },
    ]);
    startAll(checks);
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
    vi.setSystemTime(BASE_TIME);
    const redis = sharedRedis();
    const { checks } = fleet(redis, [
      {
        name: "a",
        ip: "10.0.0.1",
        node: "node-a",
        reach: (target) => (target === "10.0.0.2" ? unreachable : ok),
      },
      { name: "b", ip: "10.0.0.2", node: "node-b", reach: () => ok },
    ]);
    startAll(checks);
    await advanceRounds(6);
    expect(checks.map((check) => check.ready())).toEqual([true, true]);
    expect(redis.read("a")?.ok).toBe(false);
    expect(redis.read("b")?.ok).toBe(true);
  });

  it("stays ready when the replicas that vouch for themselves share one node", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_TIME);
    const redis = sharedRedis();
    const { checks } = fleet(redis, [
      { name: "a", ip: "10.0.0.1", node: "node-a", reach: () => unreachable },
      { name: "b", ip: "10.0.0.2", node: "node-b", reach: () => ok },
      { name: "c", ip: "10.0.0.3", node: "node-b", reach: () => ok },
    ]);
    startAll(checks);
    await advanceRounds(6);
    expect(checks.map((check) => check.ready())).toEqual([true, true, true]);
    expect(checks[0].snapshot().brokenRounds).toBe(0);
    expect(redis.read("b")?.ok).toBe(true);
    expect(redis.read("c")?.ok).toBe(true);
  });

  it("never marks a replica without a node broken, having no witness node", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_TIME);
    const redis = sharedRedis();
    redis.seed("b", {
      ip: "10.0.0.2",
      port: PORT,
      node: "node-b",
      ok: true,
      at: BASE_TIME,
    });
    redis.seed("c", {
      ip: "10.0.0.3",
      port: PORT,
      node: "node-c",
      ok: true,
      at: BASE_TIME,
    });
    const check = createMeshSelfcheck({
      redis: redis.port,
      releaseName: RELEASE,
      name: "a",
      ip: "10.0.0.1",
      node: undefined,
      port: PORT,
      now: () => Date.now(),
      dial: async () => unreachable,
    });
    for (let round = 0; round < 6; round += 1) await check.runRound();
    expect(check.ready()).toBe(true);
    expect(check.snapshot().brokenRounds).toBe(0);
  });

  it("counts a duplicated SCAN key once", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_TIME);
    const redis = sharedRedis();
    const { checks, dialled } = fleet(redis, [
      { name: "a", ip: "10.0.0.1", node: "node-a", reach: () => unreachable },
      { name: "b", ip: "10.0.0.2", node: "node-b", reach: () => ok },
      { name: "c", ip: "10.0.0.3", node: "node-c", reach: () => ok },
    ]);
    redis.seed("b", {
      ip: "10.0.0.2",
      port: PORT,
      node: "node-b",
      ok: true,
      at: BASE_TIME,
    });
    redis.seed("c", {
      ip: "10.0.0.3",
      port: PORT,
      node: "node-c",
      ok: true,
      at: BASE_TIME,
    });
    redis.state.duplicate = keyOf("b");
    await checks[0].runRound();
    expect([...new Set(dialled)].sort()).toEqual(
      [urlOf("10.0.0.2"), urlOf("10.0.0.3")].sort(),
    );
    expect(dialled).toHaveLength(2);
  });

  it("passes on a status a sibling answered, such as an older version's 404", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_TIME);
    const redis = sharedRedis();
    const { checks } = fleet(redis, [
      {
        name: "a",
        ip: "10.0.0.1",
        node: "node-a",
        reach: () => ({ kind: "status", status: 404 }),
      },
      { name: "b", ip: "10.0.0.2", node: "node-b", reach: () => ok },
      { name: "c", ip: "10.0.0.3", node: "node-c", reach: () => ok },
    ]);
    startAll(checks);
    await advanceRounds(6);
    expect(checks[0].ready()).toBe(true);
  });

  it("ends a hung round at its deadline, fails open, and starts no second round", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_TIME);
    const redis = sharedRedis();
    const { checks } = fleet(redis, [
      { name: "a", ip: "10.0.0.1", node: "node-a", reach: () => unreachable },
      { name: "b", ip: "10.0.0.2", node: "node-b", reach: () => ok },
      { name: "c", ip: "10.0.0.3", node: "node-c", reach: () => ok },
    ]);
    startAll(checks);
    await advanceRounds(6);
    expect(checks[0].ready()).toBe(false);
    const scansBefore = redis.state.scans;
    redis.state.hangScan = true;
    await vi.advanceTimersByTimeAsync(ROUND_MS + 10_000);
    expect(redis.state.scans).toBe(scansBefore + 3);
    await vi.advanceTimersByTimeAsync(ROUND_MS * 3);
    expect(redis.state.scans).toBe(scansBefore + 3);
    expect(redis.state.mostScansInFlight).toBe(3);
    expect(checks.map((check) => check.ready())).toEqual([true, true, true]);
    expect(checks[0].snapshot().brokenRounds).toBe(0);
    expect(checks.map((check) => check.live())).toEqual([true, true, true]);
  });

  it("drops a broken verdict once no round reports for 45 seconds", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_TIME);
    const redis = sharedRedis();
    const { checks } = fleet(redis, [
      { name: "a", ip: "10.0.0.1", node: "node-a", reach: () => unreachable },
      { name: "b", ip: "10.0.0.2", node: "node-b", reach: () => ok },
      { name: "c", ip: "10.0.0.3", node: "node-c", reach: () => ok },
    ]);
    startAll(checks);
    await advanceRounds(5);
    expect(checks[0].ready()).toBe(false);
    for (const check of checks) await check.stop();
    vi.setSystemTime(Date.now() + 46_000);
    expect(checks[0].ready()).toBe(true);
    expect(checks[0].live()).toBe(true);
  });

  it("dials each sibling on the port it published, not its own", async () => {
    // TEST_SCENARIO: a roll that changes the api-server port runs old and new
    // TEST_SCENARIO: pods side by side on different ports; dialling a sibling on this
    // TEST_SCENARIO: replica's own port would find nobody and eject a healthy pod. A
    // TEST_SCENARIO: record without a usable port witnesses nothing.
    vi.useFakeTimers();
    vi.setSystemTime(BASE_TIME);
    const redis = sharedRedis();
    redis.seed("b", {
      ip: "10.0.0.2",
      port: 4100,
      node: "node-b",
      ok: true,
      at: BASE_TIME,
    });
    redis.seed("c", {
      ip: "10.0.0.3",
      node: "node-c",
      ok: true,
      at: BASE_TIME,
    });
    const { checks, dialled } = fleet(redis, [
      { name: "a", ip: "10.0.0.1", node: "node-a", reach: () => unreachable },
    ]);
    await checks[0].runRound();
    expect(dialled).toEqual([urlOf("10.0.0.2", 4100)]);
    expect(redis.read("a")?.port).toBe(PORT);
  });

  it("ignores a sibling record whose address is not an IP", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_TIME);
    const redis = sharedRedis();
    redis.seed("broken", {
      ip: "10.0.0.999",
      port: PORT,
      node: "node-x",
      ok: true,
      at: BASE_TIME,
    });
    redis.seed("good", {
      ip: "10.0.0.2",
      port: PORT,
      node: "node-b",
      ok: true,
      at: BASE_TIME,
    });
    const { checks, dialled } = fleet(redis, [
      { name: "a", ip: "10.0.0.1", node: "node-a", reach: () => unreachable },
    ]);
    await checks[0].runRound();
    expect(dialled).toEqual([urlOf("10.0.0.2")]);
    expect(checks[0].ready()).toBe(true);
    expect(checks[0].snapshot().brokenRounds).toBe(0);
  });

  it("stops counting a deleted pod once its key expires after 30 seconds", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_TIME);
    const redis = sharedRedis();
    const { checks } = fleet(redis, [
      { name: "a", ip: "10.0.0.1", node: "node-a", reach: () => unreachable },
      { name: "b", ip: "10.0.0.2", node: "node-b", reach: () => ok },
      { name: "c", ip: "10.0.0.3", node: "node-c", reach: () => ok },
    ]);
    startAll(checks);
    await advanceRounds(5);
    expect(checks[0].ready()).toBe(false);
    vi.setSystemTime(Date.now() + TTL_MS + 1_000);
    expect(redis.read("b")).toBeUndefined();
    expect(redis.read("c")).toBeUndefined();
    await checks[0].runRound();
    expect(checks[0].ready()).toBe(true);
  });

  it("goes unlive after ten minutes of a broken streak, and the rest stay live", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_TIME);
    const redis = sharedRedis();
    const { checks } = fleet(redis, [
      { name: "a", ip: "10.0.0.1", node: "node-a", reach: () => unreachable },
      { name: "b", ip: "10.0.0.2", node: "node-b", reach: () => ok },
      { name: "c", ip: "10.0.0.3", node: "node-c", reach: () => ok },
    ]);
    startAll(checks);
    await advanceRounds(20);
    expect(checks.map((check) => check.live())).toEqual([true, true, true]);
    await advanceRounds(25);
    expect(checks.map((check) => check.live())).toEqual([false, true, true]);
    expect(checks[0].ready()).toBe(false);
  });

  it("does not publish after stop while a dial is pending", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_TIME);
    const redis = sharedRedis();
    redis.seed("b", {
      ip: "10.0.0.2",
      port: PORT,
      node: "node-b",
      ok: true,
      at: BASE_TIME,
    });
    let gate: Promise<void> | null = null;
    const check = createMeshSelfcheck({
      redis: redis.port,
      releaseName: RELEASE,
      name: "a",
      ip: "10.0.0.1",
      node: "node-a",
      port: PORT,
      now: () => Date.now(),
      dial: async () => {
        if (gate !== null) await gate;
        return ok;
      },
    });
    await check.runRound();
    expect(redis.read("a")?.ok).toBe(true);
    let open = () => {};
    gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const round = check.runRound();
    await vi.advanceTimersByTimeAsync(0);
    const setsBefore = redis.state.sets.length;
    await check.stop();
    expect(redis.read("a")).toBeUndefined();
    open();
    await vi.advanceTimersByTimeAsync(0);
    await round;
    expect(redis.state.sets.length).toBe(setsBefore);
    expect(redis.read("a")).toBeUndefined();
  });

  it("starts the broken streak over after a gap without evidence", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_TIME);
    const redis = sharedRedis();
    const { checks } = fleet(redis, [
      { name: "a", ip: "10.0.0.1", node: "node-a", reach: () => unreachable },
      { name: "b", ip: "10.0.0.2", node: "node-b", reach: () => ok },
      { name: "c", ip: "10.0.0.3", node: "node-c", reach: () => ok },
    ]);
    startAll(checks);
    await advanceRounds(5);
    expect(checks[0].ready()).toBe(false);
    await checks[0].stop();
    await advanceRounds(44);
    expect(checks[0].ready()).toBe(true);
    expect(checks[0].live()).toBe(true);
    checks[0].start();
    await vi.advanceTimersByTimeAsync(0);
    expect(checks[0].ready()).toBe(true);
    expect(checks[0].live()).toBe(true);
    const streakStart = Date.parse(
      checks[0].snapshot().brokenSince ?? new Date(0).toISOString(),
    );
    expect(Date.now() - streakStart).toBeLessThan(60_000);
  });

  it("does not publish a round that its deadline abandoned", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_TIME);
    const redis = sharedRedis();
    redis.seed("b", {
      ip: "10.0.0.2",
      port: PORT,
      node: "node-b",
      ok: true,
      at: BASE_TIME,
    });
    let open = () => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const check = createMeshSelfcheck({
      redis: redis.port,
      releaseName: RELEASE,
      name: "a",
      ip: "10.0.0.1",
      node: "node-a",
      port: PORT,
      now: () => Date.now(),
      dial: async () => {
        await gate;
        return ok;
      },
    });
    const round = check.runRound();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(check.ready()).toBe(true);
    open();
    await vi.advanceTimersByTimeAsync(0);
    await round;
    expect(redis.state.sets).toHaveLength(0);
    expect(redis.read("a")).toBeUndefined();
  });

  it("goes unlive after six slow windows, not five", () => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_TIME);
    const redis = sharedRedis();
    const { checks } = fleet(redis, [
      { name: "a", ip: "10.0.0.1", node: "node-a", reach: () => ok },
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
    vi.useFakeTimers();
    vi.setSystemTime(BASE_TIME);
    const redis = sharedRedis();
    const check = createMeshSelfcheck({
      redis: redis.port,
      releaseName: RELEASE,
      name: undefined,
      ip: undefined,
      node: undefined,
      port: PORT,
      now: () => Date.now(),
      dial: async () => unreachable,
    });
    check.start();
    await check.runRound();
    expect(check.snapshot()).toMatchObject({
      enabled: false,
      ready: true,
      live: true,
      brokenRounds: 0,
      lastRoundAgeMs: null,
    });
    expect(redis.state.scans).toBe(0);
  });
});
