import { randomUUID } from "node:crypto";
import {
  linkSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

export const LOCK_WAIT_MS = 2000;
const LOCK_STALE_MS = 30_000;

/**
 * UNIT_BOUNDARY_DESCRIPTION: every writer of a file that has more than one holds
 * `<file>.lock` across its read-modify-write, so no writer's change is written
 * over by a copy another writer read before it. A writer that takes no lock —
 * Claude Code itself, a hand edit, a kit that predates the rule — can still be
 * overwritten between our read and our rename. A lock whose writer is gone is
 * broken, so a writer that died inside its section never blocks the file for
 * good, and one whose text names no live writer at all — a kit that took it and
 * died — is broken the same way; of two waiters that break the same stale lock,
 * the one whose rename took a newer lock puts it back.
 */
export async function withSettingsLock<T>(
  target: string,
  write: () => T | Promise<T>,
  formatTimeout: (lockPath: string, waitMs: number) => string = (
    lockPath,
    waitMs,
  ) => `${lockPath} stayed locked for ${waitMs} ms`,
): Promise<T> {
  const lockPath = `${target}.lock`;
  mkdirSync(dirname(target), { recursive: true });
  const mine = `${process.pid}:${randomUUID()}`;
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      writeFileSync(lockPath, mine, { flag: "wx" });
      break;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
    let holder: string;
    let age: number;
    try {
      holder = readFileSync(lockPath, "utf8").split(":")[0]!;
      age = Date.now() - statSync(lockPath).mtimeMs;
    } catch {
      continue;
    }
    if (age > LOCK_STALE_MS && !alive(holder)) {
      const aside = `${lockPath}.stale.${mine}`;
      try {
        renameSync(lockPath, aside);
        if (readFileSync(aside, "utf8").split(":")[0] !== holder) {
          try {
            linkSync(aside, lockPath);
          } catch {}
        }
      } catch {}
      try {
        unlinkSync(aside);
      } catch {}
      continue;
    }
    if (Date.now() >= deadline) {
      throw Object.assign(new Error(formatTimeout(lockPath, LOCK_WAIT_MS)), {
        code: "ELOCKED",
      });
    }
    await new Promise((done) => setTimeout(done, 5));
  }
  try {
    return await write();
  } finally {
    try {
      if (readFileSync(lockPath, "utf8") === mine) unlinkSync(lockPath);
    } catch {}
  }
}

function alive(holder: string): boolean {
  if (!/^[1-9]\d*$/.test(holder)) return false;
  try {
    process.kill(Number(holder), 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code !== "ESRCH";
  }
}
