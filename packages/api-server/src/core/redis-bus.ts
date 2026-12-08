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

  interface ChannelState {
    listeners: Set<BusListener>;
    attachCallbacks: Set<() => void>;
    attached: boolean;
    attempt?: object;
    retryTimer?: ReturnType<typeof setTimeout>;
  }

  const channels = new Map<string, ChannelState>();
  const SUBSCRIBE_RETRY_MS = 3_000;

  let everReady = false;
  subscriber.on("close", () => {
    for (const entry of channels.values()) entry.attached = false;
  });
  subscriber.on("ready", () => {
    if (!everReady) {
      everReady = true;
      return;
    }
    for (const [channel, entry] of channels) ensureSubscribed(channel, entry);
  });

  subscriber.on("message", (channel, payload) => {
    const entry = channels.get(channel);
    if (!entry) return;
    for (const fn of entry.listeners) {
      try {
        fn(payload);
      } catch {}
    }
  });

  function ensureSubscribed(channel: string, entry: ChannelState): void {
    const attempt = {};
    entry.attempt = attempt;
    const latest = () =>
      channels.get(channel) === entry && entry.attempt === attempt;
    void subscriber.subscribe(channel).then(
      () => {
        if (!latest()) return;
        entry.attached = true;
        for (const fn of entry.attachCallbacks) {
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
        if (entry.retryTimer) return;
        const timer = setTimeout(() => {
          entry.retryTimer = undefined;
          if (channels.get(channel) === entry) ensureSubscribed(channel, entry);
        }, SUBSCRIBE_RETRY_MS);
        if (typeof timer.unref === "function") timer.unref();
        entry.retryTimer = timer;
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
      let entry = channels.get(channel);
      const firstListener = entry === undefined;
      if (!entry) {
        entry = {
          listeners: new Set(),
          attachCallbacks: new Set(),
          attached: false,
        };
        channels.set(channel, entry);
      }
      entry.listeners.add(listener);
      if (onAttached) {
        entry.attachCallbacks.add(onAttached);
        if (entry.attached) onAttached();
      }
      if (firstListener) ensureSubscribed(channel, entry);

      return () => {
        if (channels.get(channel) !== entry) return;
        entry.listeners.delete(listener);
        if (onAttached) entry.attachCallbacks.delete(onAttached);
        if (entry.listeners.size === 0) {
          channels.delete(channel);
          clearTimeout(entry.retryTimer);
          void subscriber.unsubscribe(channel).catch(() => {});
        }
      };
    },

    async close() {
      for (const entry of channels.values()) clearTimeout(entry.retryTimer);
      channels.clear();
      await Promise.all([
        publisher.quit(),
        subscriber.quit(),
        requests.quit().catch(() => requests.disconnect()),
      ]);
    },
  };
}
