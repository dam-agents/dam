import { describe, it, expect, vi, afterEach } from "vitest";

// TEST_OVERVIEW: Every payload the bus publishes is a signal whose state lives elsewhere, so a publish the connection cannot take has to fail at once rather than wait in the client's offline queue and go out when the connection returns. A queued signal reaches a replica minutes late, and an RPC request among them runs after its caller was told it failed.

type RedisOptions = { enableOfflineQueue?: boolean };

const { FakeRedis, instances } = vi.hoisted(() => {
  const instances: FakeRedisInstance[] = [];
  class FakeRedis {
    options: RedisOptions;
    writable = false;
    publishCalls = 0;
    constructor(_url: string, options: RedisOptions = {}) {
      this.options = options;
      instances.push(this as unknown as FakeRedisInstance);
    }
    on() {
      return this;
    }
    publish() {
      this.publishCalls += 1;
      if (this.writable) return Promise.resolve(1);
      if (this.options.enableOfflineQueue === false)
        return Promise.reject(
          new Error(
            "Stream isn't writeable and enableOfflineQueue options is false",
          ),
        );
      return new Promise<number>(() => {});
    }
    subscribe() {
      return Promise.resolve(1);
    }
    unsubscribe() {
      return Promise.resolve(0);
    }
    quit() {
      return Promise.resolve("OK");
    }
  }
  interface FakeRedisInstance {
    options: RedisOptions;
    writable: boolean;
    publishCalls: number;
  }
  return { FakeRedis, instances };
});

vi.mock("ioredis", () => ({ default: FakeRedis, Redis: FakeRedis }));

afterEach(() => {
  instances.length = 0;
  vi.resetModules();
  vi.restoreAllMocks();
});

describe("the bus's publisher on a connection it cannot write to", () => {
  /**
   * TEST_SCENARIO: A publish issued while the connection is down must settle
   * instead of waiting for the reconnect, so the caller learns now that the
   * signal did not go out.
   */
  it("fails the publish at once instead of holding it for the reconnect", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { createRedisBus } = await import("../../core/redis-bus.js");
    const bus = createRedisBus("redis://unused");
    const publisher = instances[0]!;

    const outcome = await Promise.race([
      bus.publish("rpc:channels", "{}").then(() => "settled" as const),
      new Promise<"held">((resolve) => setTimeout(() => resolve("held"), 100)),
    ]);

    expect(outcome).toBe("settled");
    expect(publisher.options.enableOfflineQueue).toBe(false);
    expect(publisher.publishCalls).toBe(1);
    expect(warn).toHaveBeenCalled();

    await bus.close();
  });

  /**
   * TEST_SCENARIO: The subscriber keeps its offline queue: its commands carry
   * the subscriptions, which have to go out once the connection is back rather
   * than be dropped by the same setting.
   */
  it("leaves the subscriber's offline queue alone", async () => {
    const { createRedisBus } = await import("../../core/redis-bus.js");
    const bus = createRedisBus("redis://unused");

    expect(instances[1]!.options.enableOfflineQueue).not.toBe(false);

    await bus.close();
  });
});
