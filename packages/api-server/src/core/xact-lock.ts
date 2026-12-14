import { AsyncLocalStorage } from "node:async_hooks";
import { sql, type Db, type DbTx } from "db";

/* UNIT_BOUNDARY_DESCRIPTION: the process-wide budget of pool connections that lock transactions may hold. Each lock is a transaction, so holding one has already borrowed a connection from the pool, and its callback reads the pool again: as many holders as the pool has connections would wait on each other for one nobody can give. Half the pool holds a lock at a time, in the order callers asked, which keeps half of it free for the reads those callbacks make. The ceiling is that budget and nothing more: a holder that awaits a remote call keeps its slot and its connection meanwhile, and a lock taken inside a held one takes no slot but still opens a transaction of its own, so concurrent nested holders can use the bound times their depth in connections. Work started inside a lock that outlives it takes a slot of its own once that lock ends; work that started before it ended keeps waiting on no slot, so such a child can exceed the bound by one transaction. */
let lockConnections = 0;
const waitingForConnection: (() => void)[] = [];
const insideLock = new AsyncLocalStorage<{ held: boolean }>();

function handConnectionOver(): void {
  const next = waitingForConnection.shift();
  if (next) next();
  else lockConnections--;
}

async function takeConnection(poolMax: number): Promise<() => void> {
  const bound = Math.max(1, Math.floor(poolMax / 2));
  if (lockConnections < bound && waitingForConnection.length === 0)
    lockConnections++;
  else await new Promise<void>((wake) => waitingForConnection.push(wake));
  let returned = false;
  return () => {
    if (returned) return;
    returned = true;
    handConnectionOver();
  };
}

export function createXactLock(db: Db) {
  return async <T>(key: string, fn: () => Promise<T>): Promise<T> => {
    const parent = insideLock.getStore();
    const release =
      parent?.held === true
        ? () => {}
        : await takeConnection(db.$client.options.max);
    const held = { held: true };
    try {
      return await insideLock.run(held, () =>
        db.transaction(async (tx) => {
          try {
            await tx.execute(
              sql`SELECT pg_advisory_xact_lock(pg_catalog.hashtext(${key}))`,
            );
            return await fn();
          } finally {
            held.held = false;
          }
        }),
      );
    } finally {
      release();
    }
  };
}

export type XactLock = ReturnType<typeof createXactLock>;

/**
 * UNIT_BOUNDARY_DESCRIPTION: the same serialization for work that must read and
 * write inside the lock's own transaction: the caller is handed the transaction, so
 * what it reads is what its writes settle against, and what it writes lands
 * together. The lock is released with the transaction, and by Postgres when the
 * connection drops. A callback here costs the pool no more than the connection
 * the lock already holds, so it takes no part in the budget above.
 */
export function createXactTxLock(db: Db) {
  return async <T>(key: string, fn: (tx: DbTx) => Promise<T>): Promise<T> =>
    db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(pg_catalog.hashtext(${key}))`,
      );
      return fn(tx);
    });
}

export type XactTxLock = ReturnType<typeof createXactTxLock>;
