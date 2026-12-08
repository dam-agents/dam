import { TRPCClientError } from "@trpc/client";
import { lstat, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  FileResultInput,
  FileWorkItem,
  SatelliteManifest,
  WorkItem,
} from "api-server-api";
import {
  createFileOps,
  type FileOpAnswer,
  type FileOps,
} from "../modules/satellite/services/file-ops.js";
import {
  createFileWorker,
  describeFilesOffline,
} from "../modules/satellite/services/file-worker.js";
import type { FileWorkerTransport } from "../modules/satellite/services/worker.js";

/**
 * TEST_OVERVIEW: The files worker, as the platform sees it. It registers a
 * manifest with no tools and a `files` block, claims File Operations beside Jobs,
 * runs up to `maxConcurrent` at once, answers each by its own id in the
 * registration it was queued for, and prints a summary a minute with counts and
 * no path. An operation past its deadline is answered without touching the
 * machine, and one that throws is one failed operation rather than a stopped
 * worker.
 */

const FAST = { baseMs: 1, capMs: 2 };

afterEach(() => {
  vi.restoreAllMocks();
});
const INCARNATION = "33333333-3333-4333-8333-333333333333";
const OPERATION = "44444444-4444-4444-8444-444444444444";

function item(patch: Partial<FileWorkItem> = {}): FileWorkItem {
  return {
    kind: "file",
    id: OPERATION,
    op: "getattr",
    path: ".",
    remainingMs: 30_000,
    deadline: Date.now() + 30_000,
    agent: { id: "agent-1a2b", name: "Builder" },
    ...patch,
  };
}

function fake(result: (request: { op: string }) => FileOpAnswer): FileOps {
  return {
    run: async (request) => result(request),
  };
}

describe("the files worker", () => {
  /**
   * TEST_SCENARIO: A files Satellite offers one directory and no tools, and the
   * worker that serves it answers an operation by the id it was claimed under,
   * naming the registration it serves so the platform can tell it from another
   * machine's.
   */
  it("registers a mount and answers each operation in the registration it was queued for", async () => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "dam-files-worker-")),
    );
    try {
      const results: FileResultInput[] = [];
      const manifests: SatelliteManifest[] = [];
      const lines: string[] = [];
      let finish: () => void = () => {};
      const answered = new Promise<void>((resolve) => {
        finish = resolve;
      });
      let release: () => void = () => {};
      let claims = 0;
      const transport: FileWorkerTransport = {
        connect: async ({ manifest }) => {
          manifests.push(manifest);
          return { incarnation: INCARNATION };
        },
        claim: async () => {
          if (claims++ === 0) return [item()];
          return new Promise<WorkItem[]>((resolve) => {
            release = () => resolve([]);
          });
        },
        heartbeat: async () => {},
        drain: async () => release(),
        fileResult: async (input) => {
          results.push(input);
          finish();
        },
      };
      const worker = createFileWorker({
        name: "lab",
        root,
        writable: true,
        maxConcurrent: 2,
        host: "machine",
        ops: createFileOps({ root, writable: true }),
        transport,
        log: { line: (line) => lines.push(line) },
        retry: FAST,
      });

      const running = worker.start();
      await answered;
      await worker.drain();
      await running;

      expect(manifests[0]).toEqual({
        name: "lab",
        kind: "files",
        maxConcurrent: 2,
        tools: [],
        files: { writable: true },
      });
      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({
        satellite: "lab",
        id: OPERATION,
        incarnation: INCARNATION,
        ok: true,
      });
      expect(lines).toContain('connected as "lab" — files:');
      expect(lines).toContain(`  ${root} — read and write`);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  /**
   * TEST_SCENARIO: An operation carries the instant its Agent stops waiting, as a
   * duration the machine counts down itself. One that reaches the machine with none
   * of it left is answered EIO without touching the machine, so a change never lands
   * after the Agent was told it failed.
   */
  it("answers EIO for an operation past its deadline and touches nothing", async () => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "dam-files-worker-")),
    );
    try {
      const results: FileResultInput[] = [];
      const lines: string[] = [];
      let finish: () => void = () => {};
      const answered = new Promise<void>((resolve) => {
        finish = resolve;
      });
      let release: () => void = () => {};
      let claims = 0;
      const transport: FileWorkerTransport = {
        connect: async () => ({ incarnation: INCARNATION }),
        claim: async () => {
          if (claims++ === 0)
            return [
              item({
                op: "create",
                path: "late.txt",
                args: { mode: 0o644, exclusive: true },
                remainingMs: 0,
              }),
            ];
          return new Promise<WorkItem[]>((resolve) => {
            release = () => resolve([]);
          });
        },
        heartbeat: async () => {},
        drain: async () => release(),
        fileResult: async (input) => {
          results.push(input);
          finish();
        },
      };
      const worker = createFileWorker({
        name: "lab",
        root,
        writable: true,
        maxConcurrent: 1,
        host: "machine",
        ops: createFileOps({ root, writable: true }),
        transport,
        log: { line: (line) => lines.push(line) },
        retry: FAST,
      });

      const running = worker.start();
      await answered;
      await worker.drain();
      await running;

      expect(results[0]).toMatchObject({ ok: false, errno: "EIO" });
      await expect(lstat(join(root, "late.txt"))).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  /**
   * TEST_SCENARIO: The platform's epoch and the machine's clock need not agree, and a
   * machine whose clock is a day ahead must not throw away work that still has time.
   * The wait is what the claim carried as a duration, counted down here, so the
   * operation runs and its deadline is this machine's own.
   */
  it("counts the wait down on this machine's clock, not the platform's", async () => {
    const day = 24 * 60 * 60 * 1000;
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + day);
    const seen: number[] = [];
    const results: FileResultInput[] = [];
    let finish: () => void = () => {};
    const answered = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let release: () => void = () => {};
    let claims = 0;
    const transport: FileWorkerTransport = {
      connect: async () => ({ incarnation: INCARNATION }),
      claim: async () => {
        if (claims++ === 0)
          return [item({ remainingMs: 30_000, deadline: Date.now() - day })];
        return new Promise<WorkItem[]>((resolve) => {
          release = () => resolve([]);
        });
      },
      heartbeat: async () => {},
      drain: async () => release(),
      fileResult: async (input) => {
        results.push(input);
        finish();
      },
    };
    const worker = createFileWorker({
      name: "lab",
      root: "/srv/lab",
      writable: false,
      maxConcurrent: 1,
      host: "machine",
      ops: {
        run: async (request) => {
          seen.push(request.deadline - Date.now());
          return { ok: true, result: {} };
        },
      },
      transport,
      log: { line: () => {} },
      retry: FAST,
    });

    const running = worker.start();
    await answered;
    await worker.drain();
    await running;

    expect(results[0]).toMatchObject({ ok: true });
    expect(seen[0]).toBeGreaterThan(29_000);
    expect(seen[0]).toBeLessThanOrEqual(30_000);
  });

  /**
   * TEST_SCENARIO: `--max-concurrent` counts operations in flight on a files
   * worker: while the slots are taken the worker does not claim, and the next
   * claim offers the capacity that is left.
   */
  it("claims with the capacity its in-flight operations leave", async () => {
    const capacities: number[] = [];
    const results: FileResultInput[] = [];
    const gates: (() => void)[] = [];
    let release: () => void = () => {};
    let finish: () => void = () => {};
    const answered = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const transport: FileWorkerTransport = {
      connect: async () => ({ incarnation: INCARNATION }),
      claim: async ({ capacity }) => {
        capacities.push(capacity);
        if (capacities.length === 1)
          return [item({ id: "77777777-7777-4777-8777-777777777777" })];
        if (capacities.length === 2)
          return [item({ id: "88888888-8888-4888-8888-888888888888" })];
        return new Promise<WorkItem[]>((resolve) => {
          release = () => resolve([]);
        });
      },
      heartbeat: async () => {},
      drain: async () => release(),
      fileResult: async (input) => {
        results.push(input);
        if (results.length === 2) finish();
      },
    };
    const worker = createFileWorker({
      name: "lab",
      root: "/srv/lab",
      writable: true,
      maxConcurrent: 2,
      host: "machine",
      ops: {
        run: () =>
          new Promise<FileOpAnswer>((resolve) => {
            gates.push(() => resolve({ ok: true }));
          }),
      },
      transport,
      log: { line: () => {} },
      retry: FAST,
    });

    const running = worker.start();
    await vi.waitFor(() => expect(capacities).toHaveLength(2));
    expect(capacities).toEqual([2, 1]);
    for (const open of gates) open();
    await answered;
    await worker.drain();
    await running;
    expect(capacities).not.toContain(0);
  });

  /**
   * TEST_SCENARIO: AC-12 at the worker. The client prints one summary per minute
   * from its own counters: operations, files opened by identity, bytes and the
   * entries it created, renamed and deleted — and never a path.
   */
  it("summarizes a minute with counts and no path", async () => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "dam-files-worker-")),
    );
    try {
      const lines: string[] = [];
      const results: FileResultInput[] = [];
      const queued: FileWorkItem[] = [
        item({
          id: OPERATION,
          op: "read",
          path: "secret/a.txt",
          args: { offset: 0, size: 4, dev: 7, ino: 9 },
        }),
        item({
          id: "55555555-5555-4555-8555-555555555555",
          op: "write",
          path: "secret/a.txt",
          args: { offset: 0, dev: 7, ino: 9 },
          data: Buffer.from("ab").toString("base64"),
        }),
        item({
          id: "66666666-6666-4666-8666-666666666666",
          op: "unlink",
          path: "secret/a.txt",
        }),
      ];
      let finish: () => void = () => {};
      const answered = new Promise<void>((resolve) => {
        finish = resolve;
      });
      let release: () => void = () => {};
      let taken = false;
      const transport: FileWorkerTransport = {
        connect: async () => ({ incarnation: INCARNATION }),
        claim: async () => {
          if (!taken) {
            taken = true;
            return queued;
          }
          return new Promise<WorkItem[]>((resolve) => {
            release = () => resolve([]);
          });
        },
        heartbeat: async () => {},
        drain: async () => release(),
        fileResult: async (input) => {
          results.push(input);
          if (results.length === queued.length) finish();
        },
      };
      const worker = createFileWorker({
        name: "lab",
        root,
        writable: true,
        maxConcurrent: 4,
        host: "machine",
        ops: fake((request) =>
          request.op === "read"
            ? { ok: true, data: Buffer.from("data").toString("base64") }
            : { ok: true, result: {} },
        ),
        transport,
        log: { line: (line) => lines.push(line) },
        retry: FAST,
      });

      const running = worker.start();
      await answered;
      worker.summary();
      await worker.drain();
      await running;

      const summary = lines.find((line) => line.startsWith("SUMMARY lab:"));
      expect(summary).toBe(
        "SUMMARY lab: 3 ops, 1 files opened, 4 bytes read, 2 bytes written, 0 created, 0 renamed, 1 deleted",
      );
      expect(summary).not.toContain("a.txt");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  /**
   * TEST_SCENARIO: An operation claimed in the moment the worker is told to stop is
   * answered "Host is down" through the same request its answer would have taken, so
   * the Agent's tools stop waiting at once instead of at their deadline.
   */
  it("answers an operation claimed while stopping with Host is down", async () => {
    const results: FileResultInput[] = [];
    const lines: string[] = [];
    let started = false;
    let release: (items: WorkItem[]) => void = () => {};
    const transport: FileWorkerTransport = {
      connect: async () => ({ incarnation: INCARNATION }),
      claim: () => {
        started = true;
        return new Promise<WorkItem[]>((resolve) => {
          release = resolve;
        });
      },
      heartbeat: async () => {},
      drain: async () => {},
      fileResult: async (input) => {
        results.push(input);
      },
    };
    const worker = createFileWorker({
      name: "lab",
      root: "/srv/lab",
      writable: false,
      maxConcurrent: 1,
      host: "machine",
      ops: { run: async () => ({ ok: true, result: {} }) },
      transport,
      log: { line: (line) => lines.push(line) },
      retry: FAST,
    });

    const running = worker.start();
    await vi.waitFor(() => expect(started).toBe(true));
    void worker.drain();
    release([item()]);
    await running;

    expect(results[0]).toMatchObject({ ok: false, errno: "EHOSTDOWN" });
    expect(lines.some((line) => line.includes("Host is down"))).toBe(true);
  });

  /**
   * TEST_SCENARIO: Something unexpected is one failed operation: the worker
   * answers EIO for it and keeps serving, because a stopped service costs every
   * Agent its mount.
   */
  it("answers EIO when an operation throws and keeps the worker running", async () => {
    const results: FileResultInput[] = [];
    let finish: () => void = () => {};
    const answered = new Promise<void>((resolve) => {
      finish = resolve;
    });
    let release: () => void = () => {};
    let claims = 0;
    const transport: FileWorkerTransport = {
      connect: async () => ({ incarnation: INCARNATION }),
      claim: async () => {
        if (claims++ === 0) return [item()];
        return new Promise<WorkItem[]>((resolve) => {
          release = () => resolve([]);
        });
      },
      heartbeat: async () => {},
      drain: async () => release(),
      fileResult: async (input) => {
        results.push(input);
        finish();
      },
    };
    const worker = createFileWorker({
      name: "lab",
      root: "/srv/lab",
      writable: false,
      maxConcurrent: 1,
      host: "machine",
      ops: {
        run: async () => {
          throw new Error("the disk went away");
        },
      },
      transport,
      log: { line: () => {} },
      retry: FAST,
    });

    const running = worker.start();
    await answered;
    await vi.waitFor(() => expect(worker.inFlightCount).toBe(0));
    await worker.drain();
    await running;

    expect(results[0]).toMatchObject({ ok: false, errno: "EIO" });
  });
});

describe("the worker's pace", () => {
  /**
   * TEST_SCENARIO: A claim carries only the capacity the operations in flight
   * leave, so with every slot taken the worker must wait for one to finish. Polling
   * for a free slot put that poll into every operation of a saturated worker — two
   * slots and two Agents walking spent a quarter second per file that way — so the
   * next claim starts the moment an answer leaves.
   */
  it("claims the next operation as soon as a slot frees", async () => {
    let answeredAt = 0;
    let claimedAgainAt = 0;
    let releaseOp: (() => void) | null = null;
    let releaseClaim: () => void = () => {};
    let claims = 0;
    let finish: () => void = () => {};
    const settled = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const transport: FileWorkerTransport = {
      connect: async () => ({ incarnation: INCARNATION }),
      claim: async () => {
        claims += 1;
        if (claims === 1) return [item()];
        claimedAgainAt = Date.now();
        return new Promise<WorkItem[]>((resolve) => {
          releaseClaim = () => resolve([]);
        });
      },
      heartbeat: async () => {},
      drain: async () => releaseClaim(),
      fileResult: async () => {
        answeredAt = Date.now();
        finish();
      },
    };
    const worker = createFileWorker({
      name: "lab",
      root: "/srv/lab",
      writable: false,
      maxConcurrent: 1,
      host: "machine",
      ops: {
        run: () =>
          new Promise<FileOpAnswer>((resolve) => {
            releaseOp = () => resolve({ ok: true, result: {} });
          }),
      },
      transport,
      log: { line: () => {} },
      retry: FAST,
    });

    const running = worker.start();
    await vi.waitFor(() => expect(releaseOp).not.toBeNull());
    releaseOp!();
    await settled;
    await vi.waitFor(() => expect(claimedAgainAt).toBeGreaterThan(0), {
      timeout: 200,
    });
    expect(claimedAgainAt - answeredAt).toBeLessThan(200);
    await worker.drain();
    await running;
  });

  /**
   * TEST_SCENARIO: A claim is a long poll, and one that waited out most of its
   * window already served as the worker's idle time. Adding a further pause would
   * leave the next operation waiting at the platform for no reason.
   */
  it("does not pause again after a claim that already waited", async () => {
    let returnedAt = 0;
    let claimedAgainAt = 0;
    let releaseClaim: () => void = () => {};
    let claims = 0;
    const transport: FileWorkerTransport = {
      connect: async () => ({ incarnation: INCARNATION }),
      claim: async () => {
        claims += 1;
        if (claims === 1) {
          await new Promise((resolve) => setTimeout(resolve, 1200));
          returnedAt = Date.now();
          return [];
        }
        claimedAgainAt = Date.now();
        return new Promise<WorkItem[]>((resolve) => {
          releaseClaim = () => resolve([]);
        });
      },
      heartbeat: async () => {},
      drain: async () => releaseClaim(),
      fileResult: async () => {},
    };
    const worker = createFileWorker({
      name: "lab",
      root: "/srv/lab",
      writable: false,
      maxConcurrent: 4,
      host: "machine",
      ops: { run: async () => ({ ok: true }) },
      transport,
      log: { line: () => {} },
      retry: FAST,
    });

    const running = worker.start();
    await vi.waitFor(() => expect(claimedAgainAt).toBeGreaterThan(0), {
      timeout: 4000,
    });
    expect(claimedAgainAt - returnedAt).toBeLessThan(300);
    await worker.drain();
    await running;
  });
});

describe("a files worker on a platform that predates the mount", () => {
  /**
   * TEST_SCENARIO: AC-14's other half. The platform's manifest schema requires at
   * least one tool, so it refuses a file tree by naming the manifest's `tools`. That
   * is not a manifest to fix but a platform to upgrade, so the worker prints the
   * upgrade and stops instead of retrying a schema that will never accept it.
   */
  it("stops with the upgrade message when the platform's schema has no file tree", async () => {
    const refusal = Object.assign(
      new TRPCClientError("manifest rejected") as TRPCClientError<never>,
      {
        data: {
          code: "BAD_REQUEST",
          zodError: {
            issues: [
              {
                code: "too_small",
                path: ["manifest", "tools"],
                message: "Array must contain at least 1 element(s)",
              },
            ],
          },
        },
      },
    );
    let connects = 0;
    const transport: FileWorkerTransport = {
      connect: async () => {
        connects += 1;
        throw refusal;
      },
      claim: async () => [],
      heartbeat: async () => {},
      drain: async () => {},
      fileResult: async () => {},
    };
    const worker = createFileWorker({
      name: "lab",
      root: "/srv/lab",
      writable: false,
      maxConcurrent: 1,
      host: "machine",
      ops: { run: async () => ({ ok: true }) },
      transport,
      log: { line: () => {} },
      retry: FAST,
    });

    await expect(worker.start()).rejects.toThrow(
      /this platform does not support satellite files mounts yet — upgrade the platform/,
    );
    expect(connects).toBe(1);
    expect(describeFilesOffline(refusal)).toContain(
      "this platform does not support satellite files mounts yet — upgrade the platform",
    );
  });

  /**
   * TEST_SCENARIO: A refusal about this manifest's own content is not an old
   * platform, and the user needs the server's words rather than a wrong upgrade
   * suggestion: the reason carries them through unchanged.
   */
  it("surfaces the server's own words for a manifest it refused", () => {
    const refusal = Object.assign(
      new TRPCClientError("manifest rejected") as TRPCClientError<never>,
      {
        data: {
          code: "BAD_REQUEST",
          zodError: {
            issues: [{ code: "too_big", path: ["manifest", "description"] }],
          },
        },
      },
    );
    const reason = describeFilesOffline(refusal);
    expect(reason).toContain("manifest rejected");
    expect(reason).not.toContain("does not support satellite files mounts yet");
    expect(describeFilesOffline(new Error("socket hang up"))).toContain(
      "offline:",
    );
  });

  /**
   * TEST_SCENARIO: A stop arrives while the initial connect is still in flight
   * and the server returns its incarnation within the shutdown grace. The files
   * worker drains fenced with that incarnation and exits without claiming.
   */
  it("drains fenced when a stop arrives while the initial connect is in flight", async () => {
    let finishConnect: (value: { incarnation: string }) => void = () => {};
    let connectStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      connectStarted = resolve;
    });
    const claims: unknown[] = [];
    const drains: { satellite: string; incarnation: string }[] = [];
    const transport: FileWorkerTransport = {
      connect: () => {
        connectStarted();
        return new Promise((resolve) => {
          finishConnect = resolve;
        });
      },
      claim: async (input) => {
        claims.push(input);
        return [];
      },
      heartbeat: async () => {},
      drain: async (input) => {
        drains.push(input);
      },
      fileResult: async () => {},
    };
    const worker = createFileWorker({
      name: "lab",
      root: "/srv/lab",
      writable: false,
      maxConcurrent: 1,
      host: "machine",
      ops: { run: async () => ({ ok: true }) },
      transport,
      log: { line: () => {} },
      retry: FAST,
      drainGraceMs: 200,
    });

    const running = worker.start();
    await started;
    const draining = worker.drain();
    finishConnect({ incarnation: INCARNATION });
    await draining;
    await running;

    expect(drains).toEqual([{ satellite: "lab", incarnation: INCARNATION }]);
    expect(claims).toEqual([]);
  });

  /**
   * TEST_SCENARIO: A stop arrives while the initial connect never answers.
   * After the bounded shutdown grace expires, the files worker exits without
   * issuing an unfenced drain.
   */
  it("stops after the shutdown grace when the initial connect never answers", async () => {
    const drains: { satellite: string; incarnation: string }[] = [];
    const transport: FileWorkerTransport = {
      connect: () => new Promise<never>(() => {}),
      claim: async () => [],
      heartbeat: async () => {},
      drain: async (input) => {
        drains.push(input);
      },
      fileResult: async () => {},
    };
    const worker = createFileWorker({
      name: "lab",
      root: "/srv/lab",
      writable: false,
      maxConcurrent: 1,
      host: "machine",
      ops: { run: async () => ({ ok: true }) },
      transport,
      log: { line: () => {} },
      retry: FAST,
      drainGraceMs: 100,
    });

    const running = worker.start();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await worker.drain();
    const outcome = await Promise.race([
      running.then(() => "stopped"),
      new Promise((resolve) => setTimeout(() => resolve("hung"), 3000)),
    ]);

    expect(outcome).toBe("stopped");
    expect(drains).toEqual([]);
  });
});

describe("shutdown cutoffs", () => {
  /**
   * TEST_SCENARIO: Settled claims unsubscribe from the worker's shutdown cutoff
   * as soon as they complete, so after many claims draining notifies only the
   * current claim and schedules at most one claim-cutoff timer.
   */
  it("leaves no accumulated shutdown listeners or timers after settled claims", async () => {
    const settledCount = 100;
    const addSpy = vi.spyOn(AbortSignal.prototype, "addEventListener");
    const removeSpy = vi.spyOn(AbortSignal.prototype, "removeEventListener");
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout");
    let claims = 0;
    let releasePending: () => void = () => {};
    let pendingStarted: () => void = () => {};
    const onPending = new Promise<void>((resolve) => {
      pendingStarted = resolve;
    });
    const transport: FileWorkerTransport = {
      connect: async () => ({ incarnation: INCARNATION }),
      claim: async () => {
        claims += 1;
        if (claims <= settledCount) {
          return [item({ id: `op-${claims}` })];
        }
        pendingStarted();
        return new Promise<WorkItem[]>((resolve) => {
          releasePending = () => resolve([]);
        });
      },
      heartbeat: async () => {},
      drain: async () => releasePending(),
      fileResult: async () => {},
    };
    const worker = createFileWorker({
      name: "lab",
      root: "/srv/lab",
      writable: false,
      maxConcurrent: 4,
      host: "machine",
      ops: { run: async () => ({ ok: true }) },
      transport,
      log: { line: () => {} },
      retry: FAST,
    });

    const running = worker.start();
    await onPending;

    const addedBeforeDrain = addSpy.mock.calls.filter(
      ([type]) => type === "abort",
    ).length;
    const removedBeforeDrain = removeSpy.mock.calls.filter(
      ([type]) => type === "abort",
    ).length;
    expect(addedBeforeDrain - removedBeforeDrain).toBe(1);

    await worker.drain();
    await running;

    const addedAfterDrain = addSpy.mock.calls.filter(
      ([type]) => type === "abort",
    ).length;
    const removedAfterDrain = removeSpy.mock.calls.filter(
      ([type]) => type === "abort",
    ).length;
    expect(addedAfterDrain - removedAfterDrain).toBe(0);

    const claimCutoffTimers = timeoutSpy.mock.calls.filter(
      ([, delay]) => delay === 2000,
    ).length;
    expect(claimCutoffTimers).toBe(1);
  });

  /**
   * TEST_SCENARIO: A second interrupt during drain forces an immediate stop even
   * while registration or fenced drain is still unanswered, without waiting for
   * the drain grace period to elapse.
   */
  it("releases immediately on forceStop while initial connect is pending", async () => {
    let connectStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      connectStarted = resolve;
    });
    const transport: FileWorkerTransport = {
      connect: () => {
        connectStarted();
        return new Promise<never>(() => {});
      },
      claim: async () => [],
      heartbeat: async () => {},
      drain: () => new Promise<never>(() => {}),
      fileResult: async () => {},
    };
    const worker = createFileWorker({
      name: "lab",
      root: "/srv/lab",
      writable: false,
      maxConcurrent: 1,
      host: "machine",
      ops: { run: async () => ({ ok: true }) },
      transport,
      log: { line: () => {} },
      retry: FAST,
      drainGraceMs: 5000,
    });

    const running = worker.start();
    await started;
    const draining = worker.drain();
    const forcedAt = Date.now();
    worker.forceStop();
    await Promise.all([draining, running]);

    expect(Date.now() - forcedAt).toBeLessThan(500);
  });

  /**
   * TEST_SCENARIO: When a late initial connect returns its incarnation partway
   * through the drain grace period, the fenced drain call shares only the
   * remaining grace budget instead of starting a fresh grace window.
   */
  it("gives fenced drain only the remaining grace budget after a late connect", async () => {
    vi.useFakeTimers();
    try {
      let finishConnect: (value: { incarnation: string }) => void = () => {};
      let connectStarted: () => void = () => {};
      const started = new Promise<void>((resolve) => {
        connectStarted = resolve;
      });
      const drains: { satellite: string; incarnation: string }[] = [];
      const transport: FileWorkerTransport = {
        connect: () => {
          connectStarted();
          return new Promise((resolve) => {
            finishConnect = resolve;
          });
        },
        claim: async () => [],
        heartbeat: async () => {},
        drain: (input) => {
          drains.push(input);
          return new Promise<never>(() => {});
        },
        fileResult: async () => {},
      };
      const worker = createFileWorker({
        name: "lab",
        root: "/srv/lab",
        writable: false,
        maxConcurrent: 1,
        host: "machine",
        ops: { run: async () => ({ ok: true }) },
        transport,
        log: { line: () => {} },
        retry: FAST,
        drainGraceMs: 160,
      });

      let stopped = false;
      const running = worker.start().then(() => {
        stopped = true;
      });
      await started;
      let drainSettled = false;
      const draining = worker.drain().then(() => {
        drainSettled = true;
      });

      await vi.advanceTimersByTimeAsync(90);
      finishConnect({ incarnation: INCARNATION });
      await vi.advanceTimersByTimeAsync(69);
      expect(drains).toEqual([{ satellite: "lab", incarnation: INCARNATION }]);
      expect(drainSettled).toBe(false);
      expect(stopped).toBe(false);

      await vi.advanceTimersByTimeAsync(1);
      await Promise.all([draining, running]);
      expect(drainSettled).toBe(true);
      expect(stopped).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
