import { describe, it, expect, vi, afterEach } from "vitest";

// TEST_OVERVIEW: Outbound RPC requests leave on a client of their own. A request the connection cannot take has to come back as not sent at once, and a PUBLISH written but unacknowledged must not be sent again on reconnect: either way a request that arrives late runs after its caller was told it failed. The publisher that carries signals keeps the default client, because a dropped hint is cheaper than a dropped one that would have gone out seconds later.

type RedisOptions = {
  enableOfflineQueue?: boolean;
  autoResendUnfulfilledCommands?: boolean;
  maxRetriesPerRequest?: number | null;
};

const { FakeRedis, instances } = vi.hoisted(() => {
  const instances: FakeRedisInstance[] = [];
  class FakeRedis {
    options: RedisOptions;
    writable = false;
    publishCalls = 0;
    publishImpl?: () => Promise<number>;
    constructor(_url: string, options: RedisOptions = {}) {
      this.options = options;
      instances.push(this as unknown as FakeRedisInstance);
    }
    duplicate(override: RedisOptions = {}) {
      return new FakeRedis("", { ...this.options, ...override });
    }
    on() {
      return this;
    }
    publish() {
      this.publishCalls += 1;
      if (this.publishImpl) return this.publishImpl();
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
    disconnect() {}
  }
  interface FakeRedisInstance {
    options: RedisOptions;
    writable: boolean;
    publishCalls: number;
    publishImpl?: () => Promise<number>;
  }
  return { FakeRedis, instances };
});

vi.mock("ioredis", () => ({ default: FakeRedis, Redis: FakeRedis }));

afterEach(() => {
  instances.length = 0;
  vi.resetModules();
  vi.restoreAllMocks();
});

describe("an RPC request on a connection that cannot take it", () => {
  /**
   * TEST_SCENARIO: The request client has not reached ready yet, or the socket
   * is down and the command was never written. The rejection says so, and the
   * caller can report "not sent" without guessing.
   */
  it("reports a command that was never written as not sent", async () => {
    const { NotSentError, createRedisBus } =
      await import("../../core/redis-bus.js");
    const bus = createRedisBus("");
    const requestClient = instances[2]!;

    const failure = await bus
      .publishNow("rpc:channels", "{}")
      .catch((err: unknown) => err);

    expect(failure).toBeInstanceOf(NotSentError);
    expect(requestClient.publishCalls).toBe(1);
    expect(requestClient.options).toMatchObject({
      enableOfflineQueue: false,
      autoResendUnfulfilledCommands: false,
      maxRetriesPerRequest: 0,
    });

    await bus.close();
  });

  /**
   * TEST_SCENARIO: A PUBLISH can reach Redis and lose its acknowledgement when
   * the socket drops. That says nothing about whether the request runs, so it
   * must not be reported as not sent.
   */
  it("leaves any other publish failure as itself", async () => {
    const { NotSentError, createRedisBus } =
      await import("../../core/redis-bus.js");
    const bus = createRedisBus("");
    const requestClient = instances[2]!;
    requestClient.publishImpl = () =>
      Promise.reject(
        new Error("Reached the max retries per request limit (which is 0)"),
      );

    const failure = await bus
      .publishNow("rpc:channels", "{}")
      .catch((err: unknown) => err);

    expect(failure).not.toBeInstanceOf(NotSentError);
    expect(String(failure)).toMatch(/max retries/);

    await bus.close();
  });

  /**
   * TEST_SCENARIO: The other two clients carry every signal the replicas send
   * each other. They keep the default queue and resend behaviour, so a hint
   * published during a blip still goes out rather than being dropped.
   */
  it("leaves the clients that carry signals as they were", async () => {
    const { createRedisBus } = await import("../../core/redis-bus.js");
    const bus = createRedisBus("");

    for (const client of [instances[0]!, instances[1]!]) {
      expect(client.options.enableOfflineQueue).not.toBe(false);
      expect(client.options.autoResendUnfulfilledCommands).not.toBe(false);
      expect(client.options.maxRetriesPerRequest).toBeNull();
    }
    expect(instances).toHaveLength(3);

    await bus.close();
  });
});
