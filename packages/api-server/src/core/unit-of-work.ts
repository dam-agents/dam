import type { Db, DbTx } from "db";

export type UnitOfWork = <T>(fn: (tx: DbTx) => Promise<T>) => Promise<T>;

export function createUnitOfWork(db: Db): UnitOfWork {
  return (fn) => db.transaction(fn);
}
