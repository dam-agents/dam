import { describe, it, expect } from "vitest";
import type { Db, DbTx } from "db";

import { createXactLock } from "../../core/xact-lock.js";
import {
  findSlackInstall,
  type SlackInstall,
} from "../../modules/channels/infrastructure/slack-installs-repository.js";

/**
 * TEST_OVERVIEW: What a lock holder costs the connection pool.
 *
 * An advisory lock lives in a transaction, so holding one has already borrowed
 * a pool connection, and the work inside it reads the pool again. As many
 * holders as the pool has connections then wait on each other forever, so a
 * lock takes a share of the pool first and leaves the rest of it to those
 * reads. The lock a caller takes inside one it already holds keeps its own
 * transaction, and only its slot is spared.
 */

class Pool {
  private held = 0;
  private openLocks = 0;
  maxOpenLocks = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(readonly max: number) {}

  async hold(kind: "lock" | "read"): Promise<() => void> {
    if (this.held >= this.max)
      await new Promise<void>((wake) => this.waiting.push(wake));
    if (kind === "lock")
      this.maxOpenLocks = Math.max(this.maxOpenLocks, ++this.openLocks);
    this.held++;
    let free = false;
    return () => {
      if (free) return;
      free = true;
      this.held--;
      if (kind === "lock") this.openLocks--;
      this.waiting.shift()?.();
    };
  }
}

const installRow = (teamId: string): SlackInstall => ({
  teamId,
  teamName: teamId,
  enterpriseId: null,
  secretPath: `slack-install-${teamId}`,
  secretField: "botToken",
  installedBy: null,
  credentialState: "active",
});

function selectChain(read: () => unknown[] | Promise<unknown[]>) {
  const chain = {
    from: () => chain,
    where: () => chain,
    limit: () => read(),
  };
  return chain;
}

function advisoryKey(statement: unknown): string {
  const chunks = (statement as { queryChunks?: unknown[] }).queryChunks ?? [];
  const named = chunks.find((chunk) => typeof chunk === "string");
  return typeof named === "string" ? named : "";
}

function installsDb(pool: Pool, teamId: string): Db {
  const row = installRow(teamId);
  const takenByKey = new Map<string, Promise<void>>();
  const onPool = async <T>(
    kind: "lock" | "read",
    read: () => T,
  ): Promise<Awaited<T>> => {
    const free = await pool.hold(kind);
    try {
      return await read();
    } finally {
      free();
    }
  };
  const takeKey = async (key: string): Promise<() => void> => {
    const previous = takenByKey.get(key) ?? Promise.resolve();
    let release: () => void = () => {};
    const mine = new Promise<void>((resume) => {
      release = resume;
    });
    takenByKey.set(
      key,
      previous.then(() => mine),
    );
    await previous;
    return release;
  };
  return {
    $client: { options: { max: pool.max } },
    select: () => selectChain(() => onPool("read", () => [row])),
    transaction: <T>(work: (tx: DbTx) => Promise<T>): Promise<T> =>
      onPool("lock", async () => {
        const mineKeys = new Set<string>();
        const held: (() => void)[] = [];
        const tx = {
          execute: async (statement: unknown) => {
            const key = advisoryKey(statement);
            if (key === "" || mineKeys.has(key)) return [];
            mineKeys.add(key);
            held.push(await takeKey(key));
            return [];
          },
          select: () => selectChain(() => [row]),
        } as unknown as DbTx;
        try {
          return await work(tx);
        } finally {
          for (const release of held) release();
        }
      }),
  } as unknown as Db;
}

describe("a lock holder's read", () => {
  // TEST_SCENARIO: four callers lock four different keys at once and read the pool inside their lock, on a pool of two connections. Each lock may hold one of them, so the four reads must still find room.
  it(
    "keeps a pool of two free for four callers that read inside their lock",
    { timeout: 5000 },
    async () => {
      const pool = new Pool(2);
      const db = installsDb(pool, "T-SHARED");
      const lock = createXactLock(db);
      const keys = ["T-ONE", "T-TWO", "T-THREE", "T-FOUR"];

      const found = await Promise.all(
        keys.map((key) => lock(key, () => findSlackInstall(db)(key))),
      );

      expect(pool.maxOpenLocks).toBe(1);
      expect(found.map((row) => row?.teamId)).toEqual(
        keys.map(() => "T-SHARED"),
      );
    },
  );

  // TEST_SCENARIO: a callback starts two locks of the same key at once, as a parent's row and a child's are written under the parent's lock. Each takes its own transaction, so the second still waits for the first.
  it(
    "keeps two locks of one key inside a lock excluding each other",
    { timeout: 5000 },
    async () => {
      const pool = new Pool(4);
      const db = installsDb(pool, "T-SHARED");
      const lock = createXactLock(db);
      let running = 0;
      let mostAtOnce = 0;
      const child = () =>
        lock("T-SHARED", async () => {
          mostAtOnce = Math.max(mostAtOnce, ++running);
          await Promise.resolve();
          running--;
        });

      await lock("T-ONE", () => Promise.all([child(), child()]));

      expect(mostAtOnce).toBe(1);
      expect(pool.maxOpenLocks).toBe(3);
    },
  );

  // TEST_SCENARIO: work a callback starts and does not wait for takes a lock after the callback's lock has ended, as an unwaited notification does. It must take a slot of its own rather than run on the budget its parent held.
  it(
    "gives work started inside a lock its own slot once that lock ends",
    { timeout: 5000 },
    async () => {
      const pool = new Pool(2);
      const db = installsDb(pool, "T-SHARED");
      const lock = createXactLock(db);
      let release: () => void = () => {};
      const onceUnlocked = new Promise<void>((resume) => {
        release = resume;
      });
      let child: Promise<unknown> = Promise.resolve();

      await lock("T-ONE", async () => {
        child = (async () => {
          await onceUnlocked;
          return lock("T-TWO", () => findSlackInstall(db)("T-TWO"));
        })();
        void child;
      });
      release();
      const other = lock("T-THREE", () => findSlackInstall(db)("T-THREE"));

      await expect(child).resolves.toMatchObject({ teamId: "T-SHARED" });
      await expect(other).resolves.toMatchObject({ teamId: "T-SHARED" });
      expect(pool.maxOpenLocks).toBe(1);
    },
  );
});
