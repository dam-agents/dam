import { Transform } from "node:stream";

export const TRANSFER_WAIT_MS = 5 * 60_000;

const PACING_SLACK_MS = 25;

export interface TransferBudgetOptions {
  bytesPerSecond: number;
  maxConcurrent: number;
  maxPerHolder: number;
  waitMs: number;
}

export interface TransferLease {
  release(): void;
}

export interface TransferBudget {
  acquire(holder: string): Promise<TransferLease | null>;
  pace(): Transform;
}

interface Waiter {
  holder: string;
  grant: () => void;
}

// UNIT_BOUNDARY_DESCRIPTION: what file transfers may cost one api-server replica, which every session stream shares. All transfers take their bytes from one rate, chunk by chunk, so many of them slow each other down and never the sessions. A transfer first takes a lease: only so many run at once, and only so many for one holder, so one person's paused downloads cannot keep everyone else's out. A transfer over either limit waits for its turn, and gets null when none comes in time.
export function createTransferBudget(
  opts: TransferBudgetOptions,
): TransferBudget {
  const held = new Map<string, number>();
  let running = 0;
  let waiting: Waiter[] = [];
  let paidUntil = 0;

  const admits = (holder: string) =>
    running < opts.maxConcurrent && (held.get(holder) ?? 0) < opts.maxPerHolder;

  function take(holder: string): TransferLease {
    running++;
    held.set(holder, (held.get(holder) ?? 0) + 1);
    let released = false;
    return {
      release() {
        if (released) return;
        released = true;
        running--;
        const left = (held.get(holder) ?? 1) - 1;
        if (left > 0) held.set(holder, left);
        else held.delete(holder);
        waiting.find((w) => admits(w.holder))?.grant();
      },
    };
  }

  function owedMs(bytes: number): number {
    const now = performance.now();
    paidUntil = Math.max(paidUntil, now) + (bytes / opts.bytesPerSecond) * 1000;
    return paidUntil - now;
  }

  return {
    acquire(holder) {
      if (admits(holder)) return Promise.resolve(take(holder));
      return new Promise((resolve) => {
        const settle = (lease: TransferLease | null) => {
          clearTimeout(timer);
          waiting = waiting.filter((w) => w !== waiter);
          resolve(lease);
        };
        const waiter: Waiter = { holder, grant: () => settle(take(holder)) };
        const timer = setTimeout(() => settle(null), opts.waitMs);
        timer.unref();
        waiting.push(waiter);
      });
    },

    pace() {
      let timer: NodeJS.Timeout | undefined;
      return new Transform({
        transform(chunk: Buffer, _encoding, done) {
          const owed = owedMs(chunk.length);
          if (owed <= PACING_SLACK_MS) return done(null, chunk);
          timer = setTimeout(() => done(null, chunk), owed);
        },
        destroy(err, done) {
          clearTimeout(timer);
          done(err);
        },
      });
    },
  };
}
