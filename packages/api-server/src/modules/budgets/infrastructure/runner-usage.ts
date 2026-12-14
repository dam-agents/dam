import { z } from "zod";
import { createTtlMap } from "../../../core/ttl-map.js";
import type { K8sClient } from "../../agents/infrastructure/k8s.js";
import {
  callRunner,
  listRunnerEndpoints,
  runnerEndpointOf,
} from "../../agents/infrastructure/runner-endpoint.js";
import type { RunnerUsage } from "../domain/vm-usage.js";

const CACHE_MS = 10_000;

const runnerUsageSchema = z.object({
  storage: z.object({
    usedBytes: z.number().nonnegative(),
    usableBytes: z.number().nonnegative(),
  }),
  memory: z.object({
    limitMiB: z.number().nonnegative(),
    committedMiB: z.number().nonnegative(),
  }),
  cpu: z
    .object({
      limitMilli: z.number().nonnegative(),
      usedMilli: z.number().nonnegative(),
      throttledPercent: z.number().nonnegative(),
      pressurePercent: z.number().nonnegative().optional(),
    })
    .optional(),
  machines: z.array(
    z.object({
      id: z.string(),
      state: z.string(),
      usedMiB: z.number().nonnegative().default(0),
      diskGiB: z.number().nonnegative().default(0),
      diskUsedBytes: z.number().nonnegative().default(0),
      cpuMilli: z.number().nonnegative().default(0),
      homeFull: z.boolean().default(false),
    }),
  ),
});

const cache = createTtlMap<string, { usage: RunnerUsage | null }>({
  ttlMs: CACHE_MS,
  evictLive: true,
});

// UNIT_BOUNDARY_DESCRIPTION: what the owner's runner says it uses, or null when the owner has no runner, its Secret is not written yet, or the runner cannot be read in time. Every caller treats null as unknown and refuses nothing on it, because the runner refuses a machine it has no room for on its own. One read serves an owner for CACHE_MS, so the home dashboard and a burst of creates cost one runner call; an absent runner is cached too, as an answer rather than a miss.
export async function readRunnerUsage(
  k8s: K8sClient,
  owner: string,
): Promise<RunnerUsage | null> {
  const hit = cache.get(owner);
  if (hit !== undefined) return hit.usage;
  const usage = await fetchUsage(k8s, owner).catch(() => null);
  cache.set(owner, { usage });
  return usage;
}

// UNIT_BOUNDARY_DESCRIPTION: the owners whose runner can be read for usage, one per usage Secret. A runner outside the cluster serves every owner from one Secret with no owner on it, so it names nobody.
export async function listRunnerUsageOwners(k8s: K8sClient): Promise<string[]> {
  const runners = await listRunnerEndpoints(k8s);
  return runners.flatMap(({ owner }) => (owner ? [owner] : []));
}

async function fetchUsage(
  k8s: K8sClient,
  owner: string,
): Promise<RunnerUsage | null> {
  const runner = await runnerEndpointOf(k8s, owner);
  if (!runner?.url || !runner.ca || !runner.usageCapability) return null;
  const body = await callRunner(runner, {
    method: "GET",
    path: "/usage",
    bearer: runner.usageCapability,
  });
  return parseRunnerUsage(JSON.parse(body), new Date());
}

export function parseRunnerUsage(
  body: unknown,
  observedAt: Date,
): RunnerUsage | null {
  const parsed = runnerUsageSchema.safeParse(body);
  return parsed.success
    ? { ...parsed.data, observedAt: observedAt.toISOString() }
    : null;
}
