import { describe, it, expect, vi, afterEach } from "vitest";
import type { LiveEvent } from "api-server-api";
import { createRedisBus } from "../../core/redis-bus.js";
import { composeLiveEventsModule } from "../../modules/live-events/compose.js";

// TEST_OVERVIEW: The redis bus registers a channel's listeners synchronously but subscribes to Redis asynchronously. A failed SUBSCRIBE must be retried while listeners remain, or the channel stays in the map forever with no Redis subscription behind it and the stream goes silent after its opening sync. The stream's opening sync follows the acknowledgements, so a tab never refetches against a channel that is not yet attached.

type MessageHandler = (channel: string, payload: string) => void;

const { FakeRedis, instances } = vi.hoisted(() => {
  const instances: FakeRedisInstance[] = [];
  class FakeRedis {
    handlers = new Map<string, MessageHandler>();
    subscribeCalls: string[] = [];
    subscribeImpl: (channel: string) => Promise<unknown> = () =>
      Promise.resolve(1);
    constructor() {
      instances.push(this as unknown as FakeRedisInstance);
    }
    on(event: string, fn: MessageHandler) {
      this.handlers.set(event, fn);
      return this;
    }
    duplicate() {
      return new FakeRedis();
    }
    subscribe(channel: string) {
      this.subscribeCalls.push(channel);
      return this.subscribeImpl(channel);
    }
    unsubscribe() {
      return Promise.resolve();
    }
    publish() {
      return Promise.resolve(1);
    }
    quit() {
      return Promise.resolve();
    }
  }
  interface FakeRedisInstance {
    handlers: Map<string, MessageHandler>;
    subscribeCalls: string[];
    subscribeImpl: (channel: string) => Promise<unknown>;
  }
  return { FakeRedis, instances };
});

vi.mock("ioredis", () => ({ default: FakeRedis, Redis: FakeRedis }));

function openOwnerStream(subscribeImpl: (channel: string) => Promise<unknown>) {
  const bus = createRedisBus("");
  const subscriber = instances[1];
  subscriber.subscribeImpl = subscribeImpl;
  const module = composeLiveEventsModule({
    bus,
    log: () => {},
    k8s: { watchCustomObjects: () => () => {} },
    onAgentChanged: () => {},
    editorsOf: async () => [],
  });
  const stream = module.liveEvents
    .ownerStream({ sub: "u1", editorEmail: null })
    [Symbol.asyncIterator]();
  const emitted: LiveEvent[] = [];
  const read = () => {
    void stream.next().then((result) => {
      if (result.done) return;
      emitted.push(result.value);
      read();
    });
  };
  read();
  return { bus, emitted, subscriber };
}

function deferredAcks() {
  const pending: Array<(value: unknown) => void> = [];
  return {
    subscribeImpl: () =>
      new Promise<unknown>((resolve) => {
        pending.push(resolve);
      }),
    acknowledgeNext: () => pending.shift()?.(1),
  };
}

afterEach(() => {
  vi.useRealTimers();
  instances.length = 0;
  vi.resetModules();
});

describe("redis bus SUBSCRIBE retry", () => {
  // TEST_SCENARIO: A rejected initial SUBSCRIBE is retried after the backoff, so a channel whose first subscribe lost a race with a reconnect still ends up subscribed rather than silently dead.
  it("retries a rejected SUBSCRIBE until it succeeds", async () => {
    vi.useFakeTimers();
    const { createRedisBus } = await import("../../core/redis-bus.js");
    const bus = createRedisBus("");
    const subscriber = instances[1];

    let attempts = 0;
    subscriber.subscribeImpl = () => {
      attempts += 1;
      return attempts === 1
        ? Promise.reject(new Error("connection not ready"))
        : Promise.resolve(1);
    };

    bus.subscribe("events:owner:u1", () => {});

    await vi.advanceTimersByTimeAsync(0);
    expect(subscriber.subscribeCalls).toEqual(["events:owner:u1"]);

    await vi.advanceTimersByTimeAsync(3_000);
    expect(subscriber.subscribeCalls).toEqual([
      "events:owner:u1",
      "events:owner:u1",
    ]);

    await bus.close();
  });

  // TEST_SCENARIO: Once the last listener leaves, a pending retry must not resurrect the subscription.
  it("stops retrying after the channel's last listener unsubscribes", async () => {
    vi.useFakeTimers();
    const { createRedisBus } = await import("../../core/redis-bus.js");
    const bus = createRedisBus("");
    const subscriber = instances[1];
    subscriber.subscribeImpl = () => Promise.reject(new Error("down"));

    const unsubscribe = bus.subscribe("events:owner:u2", () => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(subscriber.subscribeCalls).toEqual(["events:owner:u2"]);

    unsubscribe();
    await vi.advanceTimersByTimeAsync(6_000);
    expect(subscriber.subscribeCalls).toEqual(["events:owner:u2"]);

    await bus.close();
  });

  // TEST_SCENARIO: A browser tab refetches on the opening sync. Sent before Redis acknowledges the SUBSCRIBE, that refetch can finish in the gap and miss a change committed there, leaving a quiet topic stale, so nothing is emitted until the acknowledgement arrives.
  it("emits a stream's opening sync only after the SUBSCRIBE is acknowledged", async () => {
    vi.useFakeTimers();
    const acks = deferredAcks();
    const { bus, emitted, subscriber } = openOwnerStream(acks.subscribeImpl);

    await vi.advanceTimersByTimeAsync(0);
    expect(subscriber.subscribeCalls).toEqual(["events:owner:u1"]);
    expect(emitted).toEqual([]);

    acks.acknowledgeNext();
    await vi.advanceTimersByTimeAsync(0);
    expect(emitted).toEqual([{ topic: "sync" }]);

    await bus.close();
  });

  // TEST_SCENARIO: A SUBSCRIBE rejected once and retried leaves the stream unattached for the backoff, so its sync waits for the retry that Redis acknowledges rather than announcing a channel nothing is listening on.
  it("emits a sync once a retried SUBSCRIBE is acknowledged", async () => {
    vi.useFakeTimers();
    const acks = deferredAcks();
    let attempts = 0;
    const { bus, emitted, subscriber } = openOwnerStream(() => {
      attempts += 1;
      return attempts === 1
        ? Promise.reject(new Error("connection not ready"))
        : acks.subscribeImpl();
    });

    await vi.advanceTimersByTimeAsync(0);
    expect(emitted).toEqual([]);

    await vi.advanceTimersByTimeAsync(3_000);
    expect(subscriber.subscribeCalls).toEqual([
      "events:owner:u1",
      "events:owner:u1",
    ]);
    expect(emitted).toEqual([]);

    acks.acknowledgeNext();
    await vi.advanceTimersByTimeAsync(0);
    expect(emitted).toEqual([{ topic: "sync" }]);

    await bus.close();
  });

  // TEST_SCENARIO: A reconnect drops the channel and re-attaches it, and the sync that follows marks what changed while the tab was detached. The connection reports ready once at the initial connect and again at each reconnect, so the sync waits for the acknowledgement of the SUBSCRIBE the reconnect issues.
  it("emits a sync again once a reconnect's SUBSCRIBE is acknowledged", async () => {
    vi.useFakeTimers();
    const acks = deferredAcks();
    const { bus, emitted, subscriber } = openOwnerStream(acks.subscribeImpl);
    await vi.advanceTimersByTimeAsync(0);
    acks.acknowledgeNext();
    await vi.advanceTimersByTimeAsync(0);
    expect(emitted).toEqual([{ topic: "sync" }]);

    const onReady = subscriber.handlers.get("ready");
    if (!onReady) throw new Error("the bus registers no ready handler");
    onReady("", "");
    onReady("", "");

    await vi.advanceTimersByTimeAsync(0);
    expect(subscriber.subscribeCalls).toEqual([
      "events:owner:u1",
      "events:owner:u1",
    ]);
    expect(emitted).toEqual([{ topic: "sync" }]);

    acks.acknowledgeNext();
    await vi.advanceTimersByTimeAsync(0);
    expect(emitted).toEqual([{ topic: "sync" }, { topic: "sync" }]);

    await bus.close();
  });

  // TEST_SCENARIO: The last listener leaves while its SUBSCRIBE is still unacknowledged. That acknowledgement belongs to a channel nobody listens on, so it must not mark the channel attached: the next listener on the channel is told it is attached only when its own SUBSCRIBE is acknowledged, never before.
  it("ignores an acknowledgement for a channel whose last listener already left", async () => {
    vi.useFakeTimers();
    const acks = deferredAcks();
    const bus = createRedisBus("");
    const subscriber = instances[1];
    subscriber.subscribeImpl = acks.subscribeImpl;
    const attached: string[] = [];

    const unsubscribeFirst = bus.subscribe(
      "events:owner:u4",
      () => {},
      () => attached.push("first"),
    );
    unsubscribeFirst();

    const unsubscribe = bus.subscribe(
      "events:owner:u4",
      () => {},
      () => attached.push("second"),
    );
    expect(subscriber.subscribeCalls).toEqual([
      "events:owner:u4",
      "events:owner:u4",
    ]);

    acks.acknowledgeNext();
    await vi.advanceTimersByTimeAsync(0);
    expect(attached).toEqual([]);

    acks.acknowledgeNext();
    await vi.advanceTimersByTimeAsync(0);
    expect(attached).toEqual(["second"]);

    unsubscribe();
    await bus.close();
  });

  // TEST_SCENARIO: Redis acknowledges the SUBSCRIBE and delivers a message in one socket read, and messages reach the listener before the acknowledgement settles. A tab that saw a hint before the sync would treat the first frame as the recovery point, so the hint is held behind the sync.
  it("queues a hint that lands with the acknowledgement behind the opening sync", async () => {
    vi.useFakeTimers();
    const acks = deferredAcks();
    const { bus, emitted, subscriber } = openOwnerStream(acks.subscribeImpl);
    const onMessage = subscriber.handlers.get("message");
    if (!onMessage) throw new Error("the bus registers no message handler");

    acks.acknowledgeNext();
    onMessage(
      "events:owner:u1",
      JSON.stringify({ topic: "agents", agentId: "a1" }),
    );

    await vi.advanceTimersByTimeAsync(0);
    expect(emitted).toEqual([
      { topic: "sync" },
      { topic: "agents", agentId: "a1" },
    ]);

    await bus.close();
  });
});
