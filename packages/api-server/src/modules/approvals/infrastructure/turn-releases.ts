import type { Redis } from "ioredis";
import type {
  StoredTurnRelease,
  TurnReleases,
} from "../services/held-verdict.js";

const KEY_PREFIX = "turn-releases:";

function storedOf(raw: string): StoredTurnRelease | null {
  try {
    const parsed = JSON.parse(raw) as Partial<StoredTurnRelease>;
    if (
      typeof parsed.turnStartedAt !== "number" ||
      typeof parsed.releasedAt !== "number" ||
      !Array.isArray(parsed.sessionIds)
    )
      return null;
    return {
      turnStartedAt: parsed.turnStartedAt,
      releasedAt: parsed.releasedAt,
      sessionIds: parsed.sessionIds.filter(
        (id): id is string => typeof id === "string",
      ),
    };
  } catch {
    return null;
  }
}

// UNIT_BOUNDARY_DESCRIPTION: the kept "Don't wait" releases in Redis, as one sorted set per agent: each release is a member scored by when it was kept. Every write drops the releases older than a hold window and keeps the key for a hold window, so an agent nobody released for that long leaves no key behind; a read returns only the releases of the last hold window.
export function createTurnReleases(redis: Redis, holdMs: number): TurnReleases {
  const keyOf = (agentId: string) => `${KEY_PREFIX}${agentId}`;
  return {
    async keep(agentId, release) {
      const key = keyOf(agentId);
      await redis
        .multi()
        .zadd(key, release.releasedAt, JSON.stringify(release))
        .zremrangebyscore(key, "-inf", Date.now() - holdMs)
        .pexpire(key, holdMs)
        .exec();
    },

    async recent(agentId) {
      const raw = await redis.zrangebyscore(
        keyOf(agentId),
        Date.now() - holdMs,
        "+inf",
      );
      return raw.flatMap((entry) => {
        const release = storedOf(entry);
        return release ? [release] : [];
      });
    },
  };
}
