import { Hono } from "hono";
import type { Db } from "db";
import { createTtlMap } from "../../../core/ttl-map.js";
import type { ArtifactService } from "../../artifacts/services/artifact-service.js";
import type { KubeObject } from "../../agents/infrastructure/k8s.js";
import {
  findActiveShareById,
  incrementShareQueryCount,
  markShareDirty,
  touchShareLastUsed,
} from "../infrastructure/kb-shares-repository.js";
import { createKbShareMcpApp } from "./kb-mcp-app.js";
import { createQueryLimits } from "./limits.js";
import { createSnapshotReader } from "./snapshot-reader.js";

const AGENT_NAME_TTL_MS = 60_000;

export function composeKbShareServing(opts: {
  db: Db;
  store: Pick<ArtifactService, "get">;
  getAgent: (id: string) => Promise<KubeObject | null>;
  grepDeadlineMs: number;
}): Hono {
  const nameCache = createTtlMap<string, string>({
    ttlMs: AGENT_NAME_TTL_MS,
    evictLive: true,
  });

  async function agentName(agentId: string): Promise<string> {
    const cached = nameCache.get(agentId);
    if (cached !== undefined) return cached;
    const obj = await opts.getAgent(agentId).catch(() => null);
    const name = (obj?.spec as { name?: string } | undefined)?.name ?? agentId;
    nameCache.set(agentId, name);
    return name;
  }

  const markDirty = markShareDirty(opts.db);
  return createKbShareMcpApp({
    findActiveById: findActiveShareById(opts.db),
    touchLastUsed: touchShareLastUsed(opts.db),
    incrementQueryCount: incrementShareQueryCount(opts.db),
    markShareDirty: async (agentId) => {
      await markDirty(agentId);
    },
    reader: createSnapshotReader(opts.store),
    agentName,
    limits: createQueryLimits(),
    grepDeadlineMs: opts.grepDeadlineMs,
  });
}

export function createShareHostApp(deps: {
  viewer: { fetch: (req: Request) => Response | Promise<Response> };
  kbMcp: Hono;
  auth: Hono;
  brandIcon: Hono;
  // UNIT_BOUNDARY_DESCRIPTION: the Environments' front door, mounted at `/e`, or null when the install serves no Environments.
  environments: Hono | null;
}): { fetch: (req: Request) => Response | Promise<Response> } {
  const app = new Hono();
  app.route("/", deps.kbMcp);
  app.route("/auth", deps.auth);
  app.use("/brand/*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Content-Security-Policy", "sandbox; default-src 'none'");
  });
  app.route("/brand", deps.brandIcon);
  if (deps.environments) app.route("/e", deps.environments);
  app.all("*", (c) => deps.viewer.fetch(c.req.raw));
  return app;
}
