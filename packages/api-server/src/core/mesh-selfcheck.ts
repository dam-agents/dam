import { get as httpGet } from "node:http";
import { monitorEventLoopDelay } from "node:perf_hooks";
import type { Meter } from "@opentelemetry/api";
import type { Redis } from "ioredis";
import { getLogger } from "./logger.js";

const ROUND_MS = 15_000;
const PUBLISH_TTL_MS = 60_000;
const SIBLING_FRESH_MS = 60_000;
const DIAL_TIMEOUT_MS = 5_000;
const BROKEN_ROUNDS_FOR_READY = 4;
const BROKEN_MS_FOR_LIVE = 10 * 60_000;
const LOOP_RESOLUTION_MS = 20;
const LOOP_SAMPLE_MS = 10_000;
const LOOP_P99_MS = 2_000;
const LOOP_WINDOWS_FOR_LIVE = 3;
const KEY_PREFIX = "mesh-selfcheck";
const HEALTH_PATH = "/api/health";

export type DialOutcome =
  | { kind: "ok" }
  | { kind: "status"; status: number }
  | { kind: "error"; message: string };

export interface MeshSelfcheckSnapshot {
  enabled: boolean;
  ready: boolean;
  live: boolean;
  brokenRounds: number;
  brokenSince: string | null;
  loopP99Ms: number | null;
  loopSlowWindows: number;
}

export interface MeshSelfcheck {
  start(): void;
  runRound(): Promise<void>;
  recordEventLoopP99(p99Ms: number): void;
  snapshot(): MeshSelfcheckSnapshot;
  ready(): boolean;
  live(): boolean;
}

export interface MeshSelfcheckDeps {
  redis: Pick<Redis, "scan" | "mget" | "set">;
  name: string | undefined;
  ip: string | undefined;
  port: number;
  now: () => number;
  dial?: (url: string) => Promise<DialOutcome>;
}

interface Sibling {
  name: string;
  ip: string;
  ok: boolean;
  at: number;
}

interface Verdicts {
  ready: boolean;
  live: boolean;
}

function parseSibling(
  name: string,
  raw: string | null,
): (Sibling & { ok: boolean }) | null {
  if (raw === null) return null;
  try {
    const value = JSON.parse(raw) as Partial<Sibling>;
    if (typeof value.ip !== "string" || typeof value.at !== "number")
      return null;
    return { name, ip: value.ip, ok: value.ok === true, at: value.at };
  } catch {
    return null;
  }
}

/* UNIT_BOUNDARY_DESCRIPTION: readiness and liveness must notice an api-server
 * replica that cannot open a connection through the ambient mesh, which its own
 * event loop and its kubelet probes (they bypass the mesh) cannot show. Each
 * replica publishes whether its own round of fresh outbound connections to its
 * siblings answered, and counts itself mesh-broken only while a sibling says it
 * is well: a mesh-wide outage, or a fault in this check, leaves every replica
 * Ready instead of taking the fleet down. Only the outbound leg is checked, so
 * an inbound-only fault goes unseen. Without POD_IP and POD_NAME (a dev run, a
 * test) the check is off and both verdicts pass. */
export function createMeshSelfcheck(deps: MeshSelfcheckDeps): MeshSelfcheck {
  const name = deps.name ?? "";
  const ip = deps.ip ?? "";
  const enabled = deps.name !== undefined && deps.ip !== undefined;
  const key = `${KEY_PREFIX}:${name}`;
  const dial = deps.dial ?? dialHealth;
  let brokenRounds = 0;
  let brokenSinceMs: number | null = null;
  let loopP99Ms: number | null = null;
  let loopSlowWindows = 0;

  const ready = () => brokenRounds < BROKEN_ROUNDS_FOR_READY;
  const live = () =>
    (brokenSinceMs === null ||
      deps.now() - brokenSinceMs < BROKEN_MS_FOR_LIVE) &&
    loopSlowWindows < LOOP_WINDOWS_FOR_LIVE;

  const verdicts = (): Verdicts => ({ ready: ready(), live: live() });

  const logChange = (
    before: Verdicts,
    fields: Record<string, unknown>,
  ): void => {
    const after = verdicts();
    const logger = getLogger();
    for (const signal of ["ready", "live"] as const) {
      if (before[signal] === after[signal]) continue;
      const entry = {
        event: "mesh.selfcheck",
        signal,
        value: after[signal],
        ...fields,
      };
      const message = `mesh.selfcheck: ${signal} is now ${after[signal]}`;
      if (after[signal]) logger.info(entry, message);
      else logger.warn(entry, message);
    }
  };

  const readSiblings = async (): Promise<Sibling[] | null> => {
    let found: string[] = [];
    let cursor = "0";
    do {
      const [next, keys] = await deps.redis.scan(
        cursor,
        "MATCH",
        `${KEY_PREFIX}:*`,
        "COUNT",
        100,
      );
      cursor = next;
      found = found.concat(keys);
    } while (cursor !== "0");
    const others = found.filter((k) => k !== key);
    if (others.length === 0) return [];
    const values = await deps.redis.mget(...others);
    return others.flatMap((k, i) => {
      const sibling = parseSibling(k.slice(KEY_PREFIX.length + 1), values[i]);
      return sibling === null ? [] : [sibling];
    });
  };

  const runRound = async (): Promise<void> => {
    if (!enabled) return;
    const at = deps.now();
    const before = verdicts();
    let siblings: Sibling[] | null;
    try {
      siblings = await readSiblings();
    } catch (err) {
      siblings = null;
      getLogger().warn(
        { event: "mesh.selfcheck", reason: String(err) },
        "mesh.selfcheck: Redis did not answer, so this round passes",
      );
    }
    const dialed = (siblings ?? []).filter((s) => s.ip !== ip);
    const attempts = await Promise.all(
      dialed.map(async (sibling) => ({
        name: sibling.name,
        outcome: await dial(
          `http://${sibling.ip.includes(":") ? `[${sibling.ip}]` : sibling.ip}:${deps.port}${HEALTH_PATH}`,
        ),
      })),
    );
    const failed = attempts.filter((a) => a.outcome.kind !== "ok");
    const passed =
      siblings === null ||
      attempts.every((a) => a.outcome.kind === "status") ||
      attempts.some((a) => a.outcome.kind === "ok");
    const siblingOk = (siblings ?? []).some(
      (s) => s.ok && at - s.at <= SIBLING_FRESH_MS,
    );
    if (passed || !siblingOk) {
      brokenRounds = 0;
      brokenSinceMs = null;
    } else {
      brokenRounds += 1;
      brokenSinceMs ??= at;
    }
    try {
      await deps.redis.set(
        key,
        JSON.stringify({ ip, ok: passed, at }),
        "PX",
        PUBLISH_TTL_MS,
      );
    } catch (err) {
      getLogger().warn(
        { event: "mesh.selfcheck", reason: String(err) },
        "mesh.selfcheck: this replica could not publish its state to Redis",
      );
    }
    logChange(before, {
      brokenRounds,
      brokenSince:
        brokenSinceMs === null ? null : new Date(brokenSinceMs).toISOString(),
      siblings: dialed.map((s) => s.name),
      failures: failed.map((a) => ({
        sibling: a.name,
        reason:
          a.outcome.kind === "status"
            ? `status ${a.outcome.status}`
            : a.outcome.kind === "error"
              ? a.outcome.message
              : "",
      })),
    });
  };

  const recordEventLoopP99 = (p99Ms: number): void => {
    const before = verdicts();
    loopP99Ms = Math.round(p99Ms);
    loopSlowWindows = p99Ms > LOOP_P99_MS ? loopSlowWindows + 1 : 0;
    logChange(before, { loopP99Ms, loopSlowWindows });
  };

  const start = (): void => {
    if (!enabled) return;
    void runRound();
    setInterval(() => void runRound(), ROUND_MS).unref();
    const histogram = monitorEventLoopDelay({ resolution: LOOP_RESOLUTION_MS });
    histogram.enable();
    setInterval(() => {
      recordEventLoopP99(histogram.percentile(99) / 1e6);
      histogram.reset();
    }, LOOP_SAMPLE_MS).unref();
  };

  return {
    start,
    runRound,
    recordEventLoopP99,
    ready,
    live,
    snapshot: () => ({
      enabled,
      ...verdicts(),
      brokenRounds,
      brokenSince:
        brokenSinceMs === null ? null : new Date(brokenSinceMs).toISOString(),
      loopP99Ms,
      loopSlowWindows,
    }),
  };
}

export function registerMeshSelfcheckMetrics(
  meter: Meter,
  snapshot: () => MeshSelfcheckSnapshot,
): void {
  const broken = meter.createObservableGauge(
    "platform.apiserver.mesh_selfcheck.broken",
    {
      description: "1 while this replica's latest mesh self-check round failed",
    },
  );
  const loopP99 = meter.createObservableGauge(
    "platform.apiserver.mesh_selfcheck.loop_p99_ms",
    { description: "Event loop delay p99 over the last sampling window" },
  );
  meter.addBatchObservableCallback(
    (result) => {
      const state = snapshot();
      result.observe(broken, state.brokenRounds > 0 ? 1 : 0);
      if (state.loopP99Ms !== null) result.observe(loopP99, state.loopP99Ms);
    },
    [broken, loopP99],
  );
}

function dialHealth(url: string): Promise<DialOutcome> {
  return new Promise((resolve) => {
    const req = httpGet(
      url,
      { agent: false, timeout: DIAL_TIMEOUT_MS },
      (res) => {
        res.resume();
        const status = res.statusCode ?? 0;
        resolve(
          status >= 200 && status < 300
            ? { kind: "ok" }
            : { kind: "status", status },
        );
      },
    );
    req.on("timeout", () => req.destroy(new Error("timed out")));
    req.on("error", (err) => resolve({ kind: "error", message: err.message }));
    req.end();
  });
}
