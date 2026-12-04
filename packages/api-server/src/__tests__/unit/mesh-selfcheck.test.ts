// TEST_OVERVIEW: a replica decides whether the ambient mesh carries its own outbound connections, without ever taking the whole fleet out. It publishes each round's verdict to Redis under its pod name, dials its siblings' published addresses, and counts itself mesh-broken only while a fresh sibling reports itself well. Readiness drops after four broken rounds and returns on the first good one; liveness drops after a ten-minute broken streak or three slow event-loop windows. A mesh-wide outage, a sibling's non-network status, and an unreachable Redis all leave it passing.
import { describe, expect, it } from "vitest";
import {
  createMeshSelfcheck,
  type DialOutcome,
  type MeshSelfcheckDeps,
} from "../../core/mesh-selfcheck.js";

type RedisPort = MeshSelfcheckDeps["redis"];

function fakeRedis() {
  const entries = new Map<string, string>();
  const state = {
    written: [] as { key: string; value: string }[],
    down: false,
  };
  const down = () => {
    if (state.down) throw new Error("redis down");
  };
  const port: RedisPort = {
    async scan(..._args: unknown[]) {
      down();
      return ["0", [...entries.keys()]] as unknown as [string, string[]];
    },
    async mget(...keys: string[]) {
      down();
      return keys.map((key) => entries.get(key) ?? null);
    },
    async set(key: string, value: string) {
      down();
      state.written.push({ key, value });
      entries.set(key, value);
      return "OK";
    },
  } as unknown as RedisPort;
  return { entries, state, port };
}

function setup() {
  const redis = fakeRedis();
  let now = 1_700_000_000_000;
  let outcome: DialOutcome = { kind: "ok" };
  const check = createMeshSelfcheck({
    redis: redis.port,
    name: "api-server-0",
    ip: "10.0.0.1",
    port: 4000,
    now: () => now,
    dial: async () => outcome,
  });
  return {
    check,
    redis,
    dial(out: DialOutcome) {
      outcome = out;
    },
    advance(ms: number) {
      now += ms;
    },
    siblingOk(ok: boolean) {
      redis.entries.set(
        "mesh-selfcheck:api-server-1",
        JSON.stringify({ ip: "10.0.0.2", ok, at: now }),
      );
    },
  };
}

describe("mesh self-check", () => {
  it("passes and publishes itself when no sibling has one", async () => {
    const h = setup();
    h.dial({ kind: "error", message: "other side closed" });
    await h.check.runRound();
    expect(h.check.ready()).toBe(true);
    expect(h.check.live()).toBe(true);
    const written = h.redis.state.written.at(-1);
    expect(written?.key).toBe("mesh-selfcheck:api-server-0");
    expect(JSON.parse(written?.value ?? "{}")).toMatchObject({
      ip: "10.0.0.1",
      ok: true,
    });
  });

  it("goes unready after four broken rounds and recovers on the first good one", async () => {
    const h = setup();
    h.siblingOk(true);
    h.dial({ kind: "error", message: "other side closed" });
    for (let round = 0; round < 3; round++) await h.check.runRound();
    expect(h.check.ready()).toBe(true);
    await h.check.runRound();
    expect(h.check.ready()).toBe(false);
    expect(h.check.snapshot().brokenSince).not.toBeNull();
    h.dial({ kind: "ok" });
    await h.check.runRound();
    expect(h.check.ready()).toBe(true);
    expect(h.check.snapshot().brokenRounds).toBe(0);
  });

  it("stays ready when no sibling reports itself well, a mesh-wide fault", async () => {
    const h = setup();
    h.siblingOk(false);
    h.dial({ kind: "error", message: "other side closed" });
    for (let round = 0; round < 6; round++) await h.check.runRound();
    expect(h.check.ready()).toBe(true);
    expect(h.check.live()).toBe(true);
  });

  it("passes on a status a sibling answered, such as an older version's 404", async () => {
    const h = setup();
    h.siblingOk(true);
    h.dial({ kind: "status", status: 404 });
    for (let round = 0; round < 6; round++) await h.check.runRound();
    expect(h.check.ready()).toBe(true);
  });

  it("passes while Redis is unreachable", async () => {
    const h = setup();
    h.siblingOk(true);
    h.dial({ kind: "error", message: "other side closed" });
    h.redis.state.down = true;
    for (let round = 0; round < 6; round++) await h.check.runRound();
    expect(h.check.ready()).toBe(true);
    expect(h.check.live()).toBe(true);
    expect(h.redis.state.written).toHaveLength(0);
  });

  it("goes unlive only once the broken streak has lasted ten minutes", async () => {
    const h = setup();
    h.dial({ kind: "error", message: "other side closed" });
    for (let round = 0; round < 4; round++) {
      h.siblingOk(true);
      await h.check.runRound();
    }
    expect(h.check.ready()).toBe(false);
    h.advance(9 * 60_000);
    h.siblingOk(true);
    await h.check.runRound();
    expect(h.check.live()).toBe(true);
    h.advance(60_000);
    h.siblingOk(true);
    await h.check.runRound();
    expect(h.check.live()).toBe(false);
  });

  it("goes unlive after three slow event-loop windows, not two", async () => {
    const h = setup();
    h.check.recordEventLoopP99(2_100);
    h.check.recordEventLoopP99(2_100);
    expect(h.check.live()).toBe(true);
    h.check.recordEventLoopP99(2_100);
    expect(h.check.live()).toBe(false);
    expect(h.check.snapshot().loopP99Ms).toBe(2_100);
    h.check.recordEventLoopP99(100);
    expect(h.check.live()).toBe(true);
  });

  it("passes without a pod address or name", async () => {
    const redis = fakeRedis();
    const check = createMeshSelfcheck({
      redis: redis.port,
      name: undefined,
      ip: undefined,
      port: 4000,
      now: () => 1_700_000_000_000,
      dial: async () => ({ kind: "error", message: "other side closed" }),
    });
    for (let round = 0; round < 6; round++) await check.runRound();
    expect(check.snapshot()).toMatchObject({
      enabled: false,
      ready: true,
      live: true,
    });
    expect(redis.state.written).toHaveLength(0);
  });
});
