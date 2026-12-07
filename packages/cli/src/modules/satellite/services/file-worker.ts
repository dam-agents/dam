import { TRPCClientError } from "@trpc/client";
import type { FileWorkItem, SatelliteManifest, WorkItem } from "api-server-api";
import {
  createBackoff,
  type Backoff,
  type BackoffOptions,
} from "../../shared/backoff.js";
import type { FileOpAnswer, FileOpRequest, FileOps } from "./file-ops.js";
import {
  describeOffline,
  SatelliteRemovedError,
  type FileWorkerTransport,
  type WorkerLog,
} from "./worker.js";

const HEARTBEAT_MS = 20_000;
const CLAIM_WAIT_MS = 25_000;
const IDLE_MS = 1000;
const BUSY_MS = 100;
const SUMMARY_MS = 60_000;
const STOP_CLAIM_WAIT_MS = 2000;
const DRAIN_GRACE_MS = 15_000;

const CREATING_OPS = new Set(["create", "mkdir", "symlink"]);
const DELETING_OPS = new Set(["unlink", "rmdir"]);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type Counters = {
  ops: number;
  bytesRead: number;
  bytesWritten: number;
  created: number;
  renamed: number;
  deleted: number;
};

function counters(): Counters {
  return {
    ops: 0,
    bytesRead: 0,
    bytesWritten: 0,
    created: 0,
    renamed: 0,
    deleted: 0,
  };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Why a files worker cannot serve, in the words of
 * whoever has to fix it. The manifest itself is the one refusal a worker can do
 * nothing about: a platform older than the file channel has no place for a
 * Satellite with no tools, and waiting does not grow one, so the message names the
 * upgrade instead of repeating a schema error.
 */
export function describeFilesOffline(err: unknown): string {
  const refused = refusedManifest(err);
  if (refused !== null) return refused;
  return describeOffline(err);
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Whether a connect was refused because the platform's
 * own manifest schema has no file tree in it — every version before the mount
 * requires at least one tool, so it answers a validation failure naming the
 * manifest's `tools` (or, in a later platform, `kind` or `files`). Any other
 * refusal is about this manifest's content and is the server's to explain. The
 * old-platform case is not worth retrying: waiting does not grow the schema.
 */
function refusedManifest(err: unknown): string | null {
  if (!(err instanceof TRPCClientError)) return null;
  const code = (err.data as { code?: string } | undefined)?.code;
  if (code !== "BAD_REQUEST" && code !== "PARSE_ERROR") return null;
  const issues = (err.data as { zodError?: { issues?: unknown } } | undefined)
    ?.zodError?.issues;
  const detail = JSON.stringify(issues ?? err.message);
  if (!/"(tools|kind|files)"/.test(detail)) return null;
  return `this platform does not support satellite files mounts yet — upgrade the platform (${err.message})`;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The files worker: one Satellite's mount served from
 * one directory on this machine. It claims File Operations beside Jobs, runs up
 * to `maxConcurrent` of them at once, and answers each on its own request — a
 * files Satellite has no Jobs, no outcomes, no MCP server, and no per-call record
 * beyond a summary line a minute with counts and no path.
 *
 * Every operation carries the instant its Agent stops waiting, and one past it is
 * answered without touching the machine, so a change never lands after the Agent
 * was told it failed. An operation that throws is one failed operation, never a
 * stopped worker.
 */
export function createFileWorker(deps: {
  name: string;
  root: string;
  writable: boolean;
  maxConcurrent: number;
  description?: string;
  host: string;
  ops: FileOps;
  transport: FileWorkerTransport;
  log: WorkerLog;
  retry?: BackoffOptions;
  summaryMs?: number;
  drainGraceMs?: number;
  guide?: string[];
}) {
  const { name, transport, log } = deps;
  const counts = counters();
  const opened = new Set<string>();
  const inFlight = new Set<string>();
  let incarnation: string | undefined;
  let connecting: Promise<{ incarnation: string }> | undefined;
  let connected = false;
  let everConnected = false;
  let draining = false;
  let stopped = false;
  let forceStopped = false;
  let drainDeadline: number | undefined;
  let stopping: Promise<void> = Promise.resolve();
  const slotWaiters = new Set<() => void>();
  const stopWaiters = new Set<() => void>();
  const forceStopWaiters = new Set<() => void>();
  let releaseStop: () => void = () => {};
  const stopSignal = new Promise<void>((resolve) => {
    releaseStop = resolve;
  });

  function armDrainDeadline(): number {
    drainDeadline ??= Date.now() + (deps.drainGraceMs ?? DRAIN_GRACE_MS);
    return drainDeadline;
  }

  function withinDrainDeadline<T>(
    work: Promise<T>,
    deadline: number,
  ): Promise<T | undefined> {
    work.catch(() => {});
    if (forceStopped) return Promise.resolve(undefined);
    const remaining = Math.max(0, deadline - Date.now());
    if (remaining === 0) return Promise.resolve(undefined);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onForceStop: (() => void) | undefined;
    const stop = new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), remaining);
      timer.unref?.();
      onForceStop = () => resolve(undefined);
      forceStopWaiters.add(onForceStop);
    });
    return Promise.race([work, stop]).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
      if (onForceStop !== undefined) forceStopWaiters.delete(onForceStop);
    });
  }

  function waitForConnectAttempt(
    settled: Promise<{ incarnation: string }>,
  ): Promise<{ incarnation: string } | undefined> {
    if (forceStopped) return Promise.resolve(undefined);
    if (draining) return withinDrainDeadline(settled, armDrainDeadline());
    return new Promise<{ incarnation: string } | undefined>(
      (resolve, reject) => {
        let done = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const finish = (
          outcome:
            | { ok: true; value: { incarnation: string } | undefined }
            | { ok: false; error: unknown },
        ): void => {
          if (done) return;
          done = true;
          if (timer !== undefined) clearTimeout(timer);
          stopWaiters.delete(onDrain);
          forceStopWaiters.delete(onForceStop);
          if (outcome.ok) resolve(outcome.value);
          else reject(outcome.error);
        };
        const onForceStop = (): void => finish({ ok: true, value: undefined });
        const onDrain = (): void => {
          const remaining = Math.max(0, armDrainDeadline() - Date.now());
          if (remaining === 0) {
            finish({ ok: true, value: undefined });
            return;
          }
          timer = setTimeout(
            () => finish({ ok: true, value: undefined }),
            remaining,
          );
          timer.unref?.();
        };
        stopWaiters.add(onDrain);
        forceStopWaiters.add(onForceStop);
        settled.then(
          (value) => finish({ ok: true, value }),
          (error: unknown) => finish({ ok: false, error }),
        );
      },
    );
  }

  const manifest = (): SatelliteManifest => ({
    name,
    kind: "files",
    ...(deps.description === undefined
      ? {}
      : { description: deps.description }),
    maxConcurrent: deps.maxConcurrent,
    tools: [],
    files: { writable: deps.writable },
  });

  function summaryLine(): void {
    if (counts.ops === 0) return;
    log.line(
      `SUMMARY ${name}: ${counts.ops} ops, ${opened.size} files opened, ` +
        `${counts.bytesRead} bytes read, ${counts.bytesWritten} bytes written, ` +
        `${counts.created} created, ${counts.renamed} renamed, ${counts.deleted} deleted`,
    );
    Object.assign(counts, counters());
    opened.clear();
  }

  function count(item: FileWorkItem, answer: FileOpAnswer): void {
    counts.ops += 1;
    if (!answer.ok) return;
    if (item.op === "read" && answer.data !== undefined) {
      counts.bytesRead += Buffer.from(answer.data, "base64").length;
      const dev = item.args?.dev;
      const ino = item.args?.ino;
      if (typeof dev === "number" && typeof ino === "number")
        opened.add(`${dev}:${ino}`);
    }
    if (item.op === "write" && item.data !== undefined)
      counts.bytesWritten += Buffer.from(item.data, "base64").length;
    if (CREATING_OPS.has(item.op)) counts.created += 1;
    if (item.op === "rename") counts.renamed += 1;
    if (DELETING_OPS.has(item.op)) counts.deleted += 1;
  }

  async function sendAnswer(
    item: FileWorkItem,
    answer: FileOpAnswer,
    at: string,
  ): Promise<void> {
    if (stopped) return;
    await transport.fileResult({
      satellite: name,
      id: item.id,
      incarnation: at,
      ...answer,
    });
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: An operation the Agent will never get an answer to
   * from this machine. It was claimed while the worker was stopping, so it is
   * answered "Host is down" through the same request the answer would have taken,
   * and the Agent's own tools stop waiting at once instead of at their deadline.
   */
  function refuseClaimed(items: readonly WorkItem[], at: string): void {
    const claimed = items.filter((item) => item.kind === "file");
    if (claimed.length === 0) return;
    log.line(
      `answered ${claimed.length} operation(s) with \"Host is down\" — this worker is stopping`,
    );
    for (const item of claimed)
      void sendAnswer(item, { ok: false, errno: "EHOSTDOWN" }, at).catch(
        (err: unknown) => {
          log.line(`could not answer a claimed operation: ${String(err)}`);
        },
      );
  }

  function startOperation(item: FileWorkItem, at: string): void {
    inFlight.add(item.id);
    const deadline = Date.now() + item.remainingMs;
    if (item.remainingMs <= 0) {
      log.line(
        `dropped an operation for ${item.agent?.name ?? item.agent?.id ?? "an agent"}: its Agent stopped waiting before it reached this machine`,
      );
      inFlight.delete(item.id);
      void sendAnswer(item, { ok: false, errno: "EIO" }, at).catch(
        (err: unknown) => {
          log.line(`could not answer an expired operation: ${String(err)}`);
        },
      );
      return;
    }
    const request: FileOpRequest = {
      op: item.op,
      deadline,
      ...(item.path === undefined ? {} : { path: item.path }),
      ...(item.args === undefined ? {} : { args: item.args }),
      ...(item.data === undefined ? {} : { data: item.data }),
    };
    void deps.ops
      .run(request)
      .catch((): FileOpAnswer => ({ ok: false, errno: "EIO" }))
      .then(async (result) => {
        count(item, result);
        await sendAnswer(item, result, at);
      })
      .catch((err: unknown) => {
        log.line(
          `could not answer an operation for ${item.agent?.name ?? item.agent?.id ?? "an agent"}: ${String(err)}`,
        );
      })
      .finally(() => {
        inFlight.delete(item.id);
        for (const wake of slotWaiters) wake();
        slotWaiters.clear();
      });
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: A claim's capacity is what the operations in flight
   * leave, so a worker whose slots are all taken cannot claim. It waits here for an
   * operation to finish instead of polling: a walk's next request is already waiting
   * at the platform, and re-checking every quarter second would put that delay into
   * every operation of a saturated worker — with two slots and two Agents walking,
   * most of them.
   */
  function slotFreed(): Promise<void> {
    return new Promise((resolve) => {
      if (inFlight.size < deps.maxConcurrent) {
        resolve();
        return;
      }
      slotWaiters.add(resolve);
    });
  }

  async function backOff(reason: string, retry: Backoff): Promise<void> {
    const delay = retry.next();
    if (!stopped)
      log.line(`${reason} — retrying in ${(delay / 1000).toFixed(1)}s`);
    await sleep(delay);
  }

  async function connect(retry: Backoff): Promise<void> {
    while (!stopped) {
      if (draining && inFlight.size === 0) return;
      try {
        const attempt = transport.connect({
          manifest: manifest(),
          host: deps.host,
          ...(incarnation === undefined ? {} : { resume: incarnation }),
        });
        attempt.catch(() => {});
        connecting = attempt;
        const settled = attempt.finally(() => {
          if (connecting === attempt) connecting = undefined;
        });
        const registered = await waitForConnectAttempt(settled);
        if (registered === undefined) return;
        incarnation = registered.incarnation;
        if (stopped || (draining && inFlight.size === 0)) return;
      } catch (err) {
        if (stopped || (draining && inFlight.size === 0)) return;
        if (err instanceof SatelliteRemovedError) {
          log.line(
            `${name} was removed on the platform — no longer claiming work; start it again to register it anew`,
          );
          draining = true;
          releaseStop();
          return;
        }
        const refused = refusedManifest(err);
        if (refused !== null) {
          stopped = true;
          releaseStop();
          throw new Error(refused);
        }
        connected = false;
        await backOff(describeFilesOffline(err), retry);
        continue;
      }
      connected = true;
      retry.reset();
      if (everConnected) {
        log.line(`reconnected as "${name}"`);
        return;
      }
      everConnected = true;
      log.line(`connected as "${name}" — files:`);
      log.line(
        `  ${deps.root} — ${deps.writable ? "read and write" : "read-only"}`,
      );
      for (const line of deps.guide ?? []) log.line(line);
      return;
    }
  }

  async function tellPlatformItIsDraining(deadline: number): Promise<void> {
    let at = incarnation;
    if (at === undefined && connecting !== undefined) {
      at = await withinDrainDeadline(connecting, deadline).then(
        (registered) => {
          if (registered !== undefined) incarnation ??= registered.incarnation;
          return registered?.incarnation;
        },
        () => undefined,
      );
    }
    if (at === undefined) return;
    try {
      await withinDrainDeadline(
        transport.drain({ satellite: name, incarnation: at }),
        deadline,
      );
    } catch (err) {
      log.line(
        `could not tell the platform this machine is draining: ${String(err)}`,
      );
    }
  }

  return {
    get inFlightCount(): number {
      return inFlight.size;
    },

    summary: summaryLine,

    async start(): Promise<void> {
      const retry = createBackoff(deps.retry);
      const heartbeat = setInterval(() => {
        if (!connected || stopped || incarnation === undefined) return;
        void transport
          .heartbeat({
            satellite: name,
            running: [],
            incarnation,
          })
          .catch((err: unknown) => {
            if (!stopped) log.line(`heartbeat failed: ${String(err)}`);
          });
      }, HEARTBEAT_MS);
      const summary = setInterval(summaryLine, deps.summaryMs ?? SUMMARY_MS);
      heartbeat.unref?.();
      summary.unref?.();

      try {
        while (!stopped) {
          if (draining) {
            if (inFlight.size === 0) break;
            await sleep(BUSY_MS);
            continue;
          }
          if (!connected) {
            await connect(retry);
            continue;
          }
          if (incarnation === undefined) continue;
          const currentIncarnation = incarnation;
          const capacity = deps.maxConcurrent - inFlight.size;
          if (capacity <= 0) {
            await Promise.race([slotFreed(), sleep(CLAIM_WAIT_MS)]);
            continue;
          }
          let items: WorkItem[];
          const claimStartedAt = Date.now();
          try {
            items = await Promise.race([
              transport.claim({
                satellite: name,
                capacity,
                waitMs: CLAIM_WAIT_MS,
                incarnation: currentIncarnation,
              }),
              stopSignal.then(() =>
                sleep(STOP_CLAIM_WAIT_MS).then((): WorkItem[] => []),
              ),
            ]);
            retry.reset();
          } catch (err) {
            if (err instanceof SatelliteRemovedError) {
              log.line(
                `${name} was removed on the platform — no longer claiming work; start it again to register it anew`,
              );
              draining = true;
              continue;
            }
            connected = false;
            await backOff(describeFilesOffline(err), retry);
            continue;
          }
          if (stopped || draining) {
            refuseClaimed(items, currentIncarnation);
            continue;
          }
          let started = 0;
          for (const item of items)
            if (item.kind === "file") {
              startOperation(item, currentIncarnation);
              started += 1;
            }
          const waited = Date.now() - claimStartedAt;
          if (started === 0 && !stopped && !draining && waited < IDLE_MS)
            await sleep(IDLE_MS - waited);
        }
      } finally {
        clearInterval(heartbeat);
        clearInterval(summary);
        await stopping;
        summaryLine();
      }
    },

    async drain(): Promise<void> {
      draining = true;
      const deadline = armDrainDeadline();
      releaseStop();
      for (const wake of stopWaiters) wake();
      stopWaiters.clear();
      log.line(
        inFlight.size === 0
          ? "draining — nothing in flight, exiting"
          : `draining — waiting for ${inFlight.size} operation(s); interrupt again to stop them`,
      );
      stopping = tellPlatformItIsDraining(deadline);
      await stopping;
    },

    forceStop(): void {
      stopped = true;
      draining = true;
      forceStopped = true;
      releaseStop();
      for (const wake of forceStopWaiters) wake();
      forceStopWaiters.clear();
      for (const wake of stopWaiters) wake();
      stopWaiters.clear();
      inFlight.clear();
    },
  };
}

export type FileWorker = ReturnType<typeof createFileWorker>;
