import type { Redis } from "ioredis";
import { createTtlMap } from "./ttl-map.js";

export interface TtlStore<T> {
  set(key: string, value: T): Promise<void>;
  peek(key: string): Promise<T | null>;
  consume(key: string): Promise<T | null>;
  delete(key: string): Promise<void>;
}

export function createRedisTtlStore<T>(
  redis: Redis,
  prefix: string,
  ttlMs: number,
): TtlStore<T> {
  const k = (key: string) => `${prefix}:${key}`;
  return {
    async set(key, value) {
      await redis.set(k(key), JSON.stringify(value), "PX", ttlMs);
    },
    async peek(key) {
      const raw = await redis.get(k(key));
      return raw === null ? null : (JSON.parse(raw) as T);
    },
    async consume(key) {
      const raw = await redis.getdel(k(key));
      return raw === null ? null : (JSON.parse(raw) as T);
    },
    async delete(key) {
      await redis.del(k(key));
    },
  };
}

export function createMemoryTtlStore<T>(
  ttlMs: number,
  now: () => number = () => Date.now(),
): TtlStore<T> {
  const entries = createTtlMap<string, T>({
    ttlMs,
    now,
    inclusiveExpiry: true,
  });
  return {
    async set(key, value) {
      entries.set(key, value);
    },
    async peek(key) {
      return entries.get(key) ?? null;
    },
    async consume(key) {
      const value = entries.get(key);
      entries.delete(key);
      return value ?? null;
    },
    async delete(key) {
      entries.delete(key);
    },
  };
}
