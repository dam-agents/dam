import { get as httpGet } from "node:http";
import { isIP } from "node:net";
import { monitorEventLoopDelay } from "node:perf_hooks";
import type { Meter } from "@opentelemetry/api";
import type { Redis } from "ioredis";
import { getLogger } from "./logger.js";

const ROUND_MS = 15_000;
const PUBLISH_TTL_MS = 30_000;
const ROUND_DEADLINE_MS = 10_000;
const DIAL_TIMEOUT_MS = 5_000;
const BROKEN_ROUNDS_FOR_READY = 4;
const WITNESSES_FOR_BROKEN_NODES = 2;
const STALE_EVIDENCE_MS = 45_000;
const WITHDRAW_DEADLINE_MS = 2_000;
const BROKEN_MS_FOR_LIVE = 10 * 60_000;
const LOOP_RESOLUTION_MS = 20;
const LOOP_SAMPLE_MS = 10_000;
const LOOP_P99_MS = 2_000;
const LOOP_WINDOWS_FOR_LIVE = 6;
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
  lastRoundAt: string | null;
  lastRoundAgeMs: number | null;
  loopP99Ms: number | null;
  loopSlowWindows: number;
}

export interface MeshSelfcheck {
  start(): void;
  stop(): Promise<void>;
  runRound(): Promise<void>;
  recordEventLoopP99(p99Ms: number): void;
  snapshot(): MeshSelfcheckSnapshot;
  ready(): boolean;
  live(): boolean;
}

export interface MeshSelfcheckDeps {
  redis: Pick<Redis, "scan" | "mget" | "set" | "del">;
  releaseName: string;
  name: string | undefined;
  ip: string | undefined;
  node: string | undefined;
  port: number;
  now: () => number;
  dial?: (url: string) => Promise<DialOutcome>;
}

interface Sibling {
  name: string;
  ip: string;
  port: number;
  node: string | undefined;
  ok: boolean;
}

interface RoundOutcome {
  passed: boolean;
  witnessNodes: string[];
  dialed: string[];
  failures: { sibling: string; reason: string }[];
}

interface Verdicts {
  ready: boolean;
  live: boolean;
}

function parseSibling(name: string, raw: string | null): Sibling | null {
  if (raw === null) return null;
  try {
    const value = JSON.parse(raw) as {
      ip?: unknown;
      port?: unknown;
      node?: unknown;
      ok?: unknown;
    };
    if (typeof value.ip !== "string" || isIP(value.ip) === 0) return null;
    if (
      typeof value.port !== "number" ||
      !Number.isInteger(value.port) ||
      value.port < 1 ||
      value.port > 65535
    )
      return null;
    return {
      name,
      ip: value.ip,
      port: value.port,
      node: typeof value.node === "string" ? value.node : undefined,
      ok: value.ok === true,
    };
  } catch {
    return null;
  }
}

/* UNIT_BOUNDARY_DESCRIPTION: readiness and liveness must notice an api-server
 * replica that cannot open a connection through the ambient mesh, which its own
 * event loop and its kubelet probes (they bypass the mesh) cannot show. Each
 * replica publishes whether its round of fresh outbound connections to its
 * siblings answered, and counts itself mesh-broken only while it cannot reach
 * anyone AND two replicas elsewhere report themselves well: a mesh-wide outage,
 * a fault in one replica's inbound, or a fault in this check leaves the fleet
 * Ready. The witnesses must sit on two different nodes that are not this pod's
 * own, because two replicas on one impaired node can vouch for each other. With
 * fewer than three replicas, or fewer than two witness nodes, no round is ever
 * broken, so such an install is not checked at all, and an inbound-only fault
 * goes unseen at any size. A key counts as a witness while it exists, so
 * freshness is Redis's TTL and never a clock two pods could disagree about. A
 * round still in flight skips the next one, and a round that outlasts its
 * deadline or hits a Redis error fails open, so a hung client cannot hold a pod
 * out of service. No verdict for 45 s reads as healthy too, and resets the
 * streak rather than letting a gap build toward a restart. */
export function createMeshSelfcheck(deps: MeshSelfcheckDeps): MeshSelfcheck {
  const name = deps.name ?? "";
  const ip = deps.ip ?? "";
  const node = deps.node;
  const enabled = deps.name !== undefined && deps.ip !== undefined;
  const key = `${deps.releaseName}:mesh-selfcheck:${name}`;
  const dial = deps.dial ?? dialHealth;
  let brokenRounds = 0;
  let brokenSinceMs: number | null = null;
  let lastRoundAt: number | null = null;
  let loopP99Ms: number | null = null;
  let loopSlowWindows = 0;
  let inFlight: Promise<void> | null = null;
  let stopped = false;
  let roundTimer: ReturnType<typeof setInterval> | undefined;
  let loopTimer: ReturnType<typeof setInterval> | undefined;

  const stale = () =>
    lastRoundAt === null || deps.now() - lastRoundAt > STALE_EVIDENCE_MS;

  const ready = () => stale() || brokenRounds < BROKEN_ROUNDS_FOR_READY;

  const live = () =>
    loopSlowWindows < LOOP_WINDOWS_FOR_LIVE &&
    (stale() ||
      brokenSinceMs === null ||
      deps.now() - brokenSinceMs < BROKEN_MS_FOR_LIVE);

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

  const readSiblings = async (): Promise<Sibling[]> => {
    let found: string[] = [];
    let cursor = "0";
    do {
      const [next, keys] = await deps.redis.scan(
        cursor,
        "MATCH",
        `${deps.releaseName}:mesh-selfcheck:*`,
        "COUNT",
        100,
      );
      cursor = next;
      found = found.concat(keys);
    } while (cursor !== "0");
    const others = [...new Set(found)].filter((k) => k !== key);
    if (others.length === 0) return [];
    const values = await deps.redis.mget(...others);
    return others.flatMap((k, i) => {
      const sibling = parseSibling(
        k.slice(`${deps.releaseName}:mesh-selfcheck:`.length),
        values[i],
      );
      return sibling === null ? [] : [sibling];
    });
  };

  const dialTarget = async (url: string): Promise<DialOutcome> => {
    try {
      return await dial(url);
    } catch (err) {
      return { kind: "error", message: String(err) };
    }
  };

  const computeRound = async (
    mayPublish: () => boolean,
  ): Promise<RoundOutcome> => {
    const siblings = await readSiblings();
    const dialed = siblings.filter((s) => s.ip !== ip);
    const attempts = await Promise.all(
      dialed.map(async (sibling) => ({
        sibling: sibling.name,
        outcome: await dialTarget(
          `http://${sibling.ip.includes(":") ? `[${sibling.ip}]` : sibling.ip}:${sibling.port}${HEALTH_PATH}`,
        ),
      })),
    );
    const passed =
      attempts.every((a) => a.outcome.kind === "status") ||
      attempts.some((a) => a.outcome.kind === "ok");
    if (mayPublish())
      await deps.redis.set(
        key,
        JSON.stringify({
          ip,
          port: deps.port,
          node,
          ok: passed,
          at: deps.now(),
        }),
        "PX",
        PUBLISH_TTL_MS,
      );
    const witnessNodes =
      node === undefined
        ? []
        : [
            ...new Set(
              siblings.flatMap((s) =>
                s.ok && s.node !== undefined && s.node !== node ? [s.node] : [],
              ),
            ),
          ];
    return {
      passed,
      witnessNodes,
      dialed: dialed.map((s) => s.name),
      failures: attempts.flatMap((a) =>
        a.outcome.kind === "ok"
          ? []
          : [
              {
                sibling: a.sibling,
                reason:
                  a.outcome.kind === "status"
                    ? `status ${a.outcome.status}`
                    : a.outcome.message,
              },
            ],
      ),
    };
  };

  const applyRound = (outcome: RoundOutcome | null): void => {
    const before = verdicts();
    if (outcome === null) {
      brokenRounds = 0;
      brokenSinceMs = null;
    } else {
      lastRoundAt = deps.now();
      if (
        outcome.passed ||
        outcome.witnessNodes.length < WITNESSES_FOR_BROKEN_NODES
      ) {
        brokenRounds = 0;
        brokenSinceMs = null;
      } else {
        brokenRounds += 1;
        brokenSinceMs ??= deps.now();
      }
    }
    logChange(before, {
      brokenRounds,
      brokenSince:
        brokenSinceMs === null ? null : new Date(brokenSinceMs).toISOString(),
      lastRoundAt:
        lastRoundAt === null ? null : new Date(lastRoundAt).toISOString(),
      witnessNodes: outcome?.witnessNodes ?? [],
      dialed: outcome?.dialed ?? [],
      failures: outcome?.failures ?? [],
    });
  };

  const runRound = async (): Promise<void> => {
    if (!enabled || inFlight !== null) return;
    let abandoned = false;
    if (stale()) {
      brokenRounds = 0;
      brokenSinceMs = null;
    }
    const round = (async () => {
      let outcome: RoundOutcome | null = null;
      try {
        outcome = await computeRound(() => !abandoned && !stopped);
      } catch (err) {
        getLogger().warn(
          { event: "mesh.selfcheck", reason: String(err) },
          "mesh.selfcheck: Redis did not answer, so this round fails open",
        );
      }
      if (!abandoned) applyRound(outcome);
    })();
    inFlight = round.finally(() => {
      inFlight = null;
    });
    await new Promise<void>((resolve, reject) => {
      const deadline = setTimeout(
        () => reject(new Error("round deadline")),
        ROUND_DEADLINE_MS,
      );
      round.then(
        () => {
          clearTimeout(deadline);
          resolve();
        },
        (err: unknown) => {
          clearTimeout(deadline);
          reject(err);
        },
      );
    }).catch((err: unknown) => {
      abandoned = true;
      applyRound(null);
      getLogger().warn(
        { event: "mesh.selfcheck", reason: String(err) },
        "mesh.selfcheck: this round did not finish in time, so it fails open",
      );
    });
  };

  const recordEventLoopP99 = (p99Ms: number): void => {
    const before = verdicts();
    loopP99Ms = Math.round(p99Ms);
    loopSlowWindows = p99Ms > LOOP_P99_MS ? loopSlowWindows + 1 : 0;
    logChange(before, { loopP99Ms, loopSlowWindows });
  };

  const start = (): void => {
    if (!enabled || roundTimer !== undefined) return;
    stopped = false;
    const fire = () =>
      void runRound().catch((err: unknown) =>
        getLogger().warn(
          { event: "mesh.selfcheck", reason: String(err) },
          "mesh.selfcheck: a round threw",
        ),
      );
    fire();
    roundTimer = setInterval(fire, ROUND_MS);
    roundTimer.unref();
    const histogram = monitorEventLoopDelay({ resolution: LOOP_RESOLUTION_MS });
    histogram.enable();
    loopTimer = setInterval(() => {
      recordEventLoopP99(histogram.percentile(99) / 1e6);
      histogram.reset();
    }, LOOP_SAMPLE_MS);
    loopTimer.unref();
  };

  const stop = async (): Promise<void> => {
    if (!enabled) return;
    stopped = true;
    clearInterval(roundTimer);
    clearInterval(loopTimer);
    roundTimer = undefined;
    loopTimer = undefined;
    await Promise.race([
      deps.redis.del(key).catch((err: unknown) => {
        getLogger().warn(
          { event: "mesh.selfcheck", reason: String(err) },
          "mesh.selfcheck: this replica could not withdraw its state from Redis",
        );
      }),
      new Promise<void>((resolve) => {
        setTimeout(resolve, WITHDRAW_DEADLINE_MS).unref();
      }),
    ]);
  };

  return {
    start,
    stop,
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
      lastRoundAt:
        lastRoundAt === null ? null : new Date(lastRoundAt).toISOString(),
      lastRoundAgeMs: lastRoundAt === null ? null : deps.now() - lastRoundAt,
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
  const lastRoundAge = meter.createObservableGauge(
    "platform.apiserver.mesh_selfcheck.last_round_age_ms",
    { description: "Milliseconds since this replica's last completed round" },
  );
  meter.addBatchObservableCallback(
    (result) => {
      const state = snapshot();
      result.observe(broken, state.brokenRounds > 0 ? 1 : 0);
      if (state.loopP99Ms !== null) result.observe(loopP99, state.loopP99Ms);
      if (state.enabled && state.lastRoundAgeMs !== null)
        result.observe(lastRoundAge, state.lastRoundAgeMs);
    },
    [broken, loopP99, lastRoundAge],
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
