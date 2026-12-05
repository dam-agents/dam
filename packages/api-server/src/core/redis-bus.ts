import Redis, { type Redis as RedisClient } from "ioredis";

export type BusListener = (payload: string) => void;

export interface RedisBus {
  publish(channel: string, payload: string): Promise<void>;
  publishNow(channel: string, payload: string): Promise<void>;
  subscribe(
    channel: string,
    listener: BusListener,
    onAttached?: () => void,
  ): () => void;
  close(): Promise<void>;
}

export interface RedisBusOptions {
  password?: string;
}

export class NotSentError extends Error {}

const PRE_WRITE_FAILURES = new Set([
  "Stream isn't writeable and enableOfflineQueue options is false",
  "Command cannot be queued during a connection handoff because enableOfflineQueue is false",
]);

export function createRedisBus(
  url: string,
  options: RedisBusOptions = {},
): RedisBus {
  const opts = {
    lazyConnect: false,
    maxRetriesPerRequest: null,
    password: options.password,
  };
  const publisher: RedisClient = new Redis(url, opts);
  const subscriber: RedisClient = new Redis(url, opts);
  const requests: RedisClient = publisher.duplicate({
    enableOfflineQueue: false,
    autoResendUnfulfilledCommands: false,
    maxRetriesPerRequest: 0,
  });

  const listeners = new Map<string, Set<BusListener>>();
  const attachCallbacks = new Map<string, Set<() => void>>();
  const attached = new Set<string>();
  const attemptByChannel = new Map<string, number>();
  let attemptSeq = 0;
  const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const SUBSCRIBE_RETRY_MS = 3_000;

  let everReady = false;
  subscriber.on("close", () => attached.clear());
  subscriber.on("ready", () => {
    if (!everReady) {
      everReady = true;
      return;
    }
    for (const channel of listeners.keys()) ensureSubscribed(channel);
  });

  subscriber.on("message", (channel, payload) => {
    const set = listeners.get(channel);
    if (!set) return;
    for (const fn of set) {
      try {
        fn(payload);
      } catch {}
    }
  });

  function ensureSubscribed(channel: string): void {
    const attempt = ++attemptSeq;
    attemptByChannel.set(channel, attempt);
    const latest = () => attemptByChannel.get(channel) === attempt;
    void subscriber.subscribe(channel).then(
      () => {
        if (!latest()) return;
        attached.add(channel);
        for (const fn of attachCallbacks.get(channel) ?? []) {
          try {
            fn();
          } catch {}
        }
      },
      (err: unknown) => {
        if (!latest()) return;
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(
          "[redis-bus] subscribe-failed",
          JSON.stringify({ channel, error: msg }),
        );
        if (retryTimers.has(channel)) return;
        const timer = setTimeout(() => {
          retryTimers.delete(channel);
          if (listeners.has(channel)) ensureSubscribed(channel);
        }, SUBSCRIBE_RETRY_MS);
        if (typeof timer.unref === "function") timer.unref();
        retryTimers.set(channel, timer);
      },
    );
  }

  return {
    async publish(channel, payload) {
      try {
        await publisher.publish(channel, payload);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(
          "[redis-bus] publish-failed",
          JSON.stringify({ channel, error: msg }),
        );
      }
    },

    async publishNow(channel, payload) {
      try {
        await requests.publish(channel, payload);
      } catch (err) {
        if (err instanceof Error && PRE_WRITE_FAILURES.has(err.message))
          throw new NotSentError(err.message);
        console.warn(
          "[redis-bus] request-publish-failed",
          JSON.stringify({
            channel,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
        throw err;
      }
    },

    subscribe(channel, listener, onAttached) {
      let set = listeners.get(channel);
      const firstListener = set === undefined;
      if (!set) {
        set = new Set();
        listeners.set(channel, set);
      }
      set.add(listener);
      if (onAttached) {
        const callbacks = attachCallbacks.get(channel) ?? new Set();
        callbacks.add(onAttached);
        attachCallbacks.set(channel, callbacks);
        if (attached.has(channel)) onAttached();
      }
      if (firstListener) ensureSubscribed(channel);

      return () => {
        const s = listeners.get(channel);
        if (!s) return;
        s.delete(listener);
        if (onAttached) {
          const callbacks = attachCallbacks.get(channel);
          callbacks?.delete(onAttached);
          if (callbacks?.size === 0) attachCallbacks.delete(channel);
        }
        if (s.size === 0) {
          listeners.delete(channel);
          attached.delete(channel);
          attemptByChannel.delete(channel);
          const timer = retryTimers.get(channel);
          if (timer) {
            clearTimeout(timer);
            retryTimers.delete(channel);
          }
          void subscriber.unsubscribe(channel).catch(() => {});
        }
      };
    },

    async close() {
      for (const timer of retryTimers.values()) clearTimeout(timer);
      retryTimers.clear();
      await Promise.all([
        publisher.quit(),
        subscriber.quit(),
        requests.quit().catch(() => requests.disconnect()),
      ]);
    },
  };
}
