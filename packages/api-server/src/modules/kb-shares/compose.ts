import type { Db } from "db";
import type {
  AgentsService,
  KbSharesService,
  KbShareView,
} from "api-server-api";
import {
  MAX_FILES,
  PER_FILE_MAX_BYTES,
  TOTAL_MAX_BYTES,
} from "agent-runtime-api/kb-snapshot";
import type { ArtifactService } from "../artifacts/services/artifact-service.js";
import { createAgentsRuntimeRepo } from "../runtime-delivery/infrastructure/outbox-repo.js";
import { kbShareRowId, secretsEqual } from "./domain/share-string.js";
import { createKbPublishPodClient } from "./infrastructure/kb-publish-client.js";
import {
  claimPublish,
  clearSnapshotPointer,
  findActiveShareByAgent,
  findActiveShareById,
  finishPublishFailure,
  finishPublishSuccess,
  findLatestShareByAgent,
  listActiveShareAgentIds,
  listActiveSharesByOwner,
  listDirtyActiveShares,
  releasePublishClaim,
  revokeShareByAgent,
  updateShareRoots,
  updateShareSecret,
} from "./infrastructure/kb-shares-repository.js";
import {
  startKbShareSyncSaga,
  type KbShareSyncSaga,
} from "./sagas/auto-refresh.js";
import { createKbSharesService } from "./services/kb-shares-service.js";
import {
  createKbShareFlushNudge,
  type KbShareFlushNudge,
} from "./services/publish-nudge.js";
import {
  createKbSharePublishGate,
  type KbSharePublishGate,
  type KbSharePublishLimits,
} from "./services/publish-service.js";

export type KbShareStorePort = Pick<
  ArtifactService,
  "put" | "get" | "delete" | "stat" | "createUploadUrl"
>;

function resolveLimits(
  partial?: Partial<KbSharePublishLimits>,
): KbSharePublishLimits {
  return {
    perFileMaxBytes: partial?.perFileMaxBytes ?? PER_FILE_MAX_BYTES,
    totalMaxBytes: partial?.totalMaxBytes ?? TOTAL_MAX_BYTES,
    maxFiles: partial?.maxFiles ?? MAX_FILES,
  };
}

export function composeKbPublishGate(opts: {
  db: Db;
  store: KbShareStorePort;
  publishLimits?: Partial<KbSharePublishLimits>;
}): KbSharePublishGate {
  return createKbSharePublishGate({
    repo: {
      claimPublish: claimPublish(opts.db),
      finishPublishSuccess: finishPublishSuccess(opts.db),
      finishPublishFailure: finishPublishFailure(opts.db),
      releasePublishClaim: releasePublishClaim(opts.db),
      clearSnapshotPointer: clearSnapshotPointer(opts.db),
    },
    findActiveByAgent: findActiveShareByAgent(opts.db),
    store: opts.store,
    limits: resolveLimits(opts.publishLimits),
  });
}

function composeNudge(opts: {
  db: Db;
  namespace: string;
  ensureReady: (agentId: string) => Promise<void>;
  publishLimits?: Partial<KbSharePublishLimits>;
}): KbShareFlushNudge {
  const runtimeRepo = createAgentsRuntimeRepo(opts.db);
  return createKbShareFlushNudge({
    findActiveByAgent: findActiveShareByAgent(opts.db),
    ensureReady: opts.ensureReady,
    getRuntimeCapabilities: (agentId) =>
      runtimeRepo.get(agentId).then((r) => r?.runtimeCapabilities ?? null),
    pod: createKbPublishPodClient(opts.namespace),
    repo: {
      claimPublish: claimPublish(opts.db),
      finishPublishFailure: finishPublishFailure(opts.db),
    },
    limits: resolveLimits(opts.publishLimits),
    log: (message) => process.stderr.write(`[kb-share-nudge] ${message}\n`),
  });
}

interface ComposeShareServiceOpts {
  owner: string;
  db: Db;
  agents: Pick<AgentsService, "get">;
  namespace: string;
  store: KbShareStorePort;
  ensureReady: (agentId: string) => Promise<void>;
  publishLimits?: Partial<KbSharePublishLimits>;
  logActor?: "user" | "agent";
}

function composeShareService(opts: ComposeShareServiceOpts): KbSharesService {
  const gate = composeKbPublishGate(opts);
  const nudge = composeNudge(opts);
  return createKbSharesService({
    owner: opts.owner,
    agents: opts.agents,
    findActiveByAgent: findActiveShareByAgent(opts.db),
    listActiveByOwner: listActiveSharesByOwner(opts.db),
    updateSecret: updateShareSecret(opts.db),
    updateRoots: updateShareRoots(opts.db),
    revokeByAgent: revokeShareByAgent(opts.db),
    purgeShareObjects: (row) => gate.purgeShareObjects(row),
    requestFlush: (agentId) => nudge.requestFlush(agentId),
    unconfigurePod: (agentId) => nudge.unconfigure(agentId),
    ...(opts.logActor ? { logActor: opts.logActor } : {}),
  });
}

export function composeKbSharesForOwner(
  opts: Omit<ComposeShareServiceOpts, "logActor">,
): { kbShares: KbSharesService } {
  return { kbShares: composeShareService(opts) };
}

export interface KbShareAgentOps {
  share(agentId: string): Promise<KbShareView>;
  refresh(agentId: string): Promise<KbShareView>;
  status(agentId: string): Promise<KbShareView | null>;
}

export function kbShareAgentOps(
  service: Pick<KbSharesService, "status" | "create" | "refresh">,
): KbShareAgentOps {
  return {
    async share(agentId) {
      const existing = await service.status(agentId);
      if (existing) return existing;
      return service.create({ agentId });
    },
    refresh: (agentId) => service.refresh({ agentId }),
    status: (agentId) => service.status(agentId),
  };
}

export function composeKbShareAgentOps(
  opts: Omit<ComposeShareServiceOpts, "logActor">,
): KbShareAgentOps {
  return kbShareAgentOps(composeShareService({ ...opts, logActor: "agent" }));
}

export function createKbShareResolver(db: Db): (
  shareId: string,
  presentedSecret: string | null,
) => Promise<{
  agentId: string;
  name: string | null;
  reachable: boolean;
} | null> {
  const findActiveById = findActiveShareById(db);
  return async (shareId, presentedSecret) => {
    const row = await findActiveById(kbShareRowId(shareId));
    if (!row) return null;
    return {
      agentId: row.agentId,
      name: row.publicName,
      reachable:
        presentedSecret !== null && secretsEqual(row.secret, presentedSecret),
    };
  };
}

export function startKbShareSync(opts: {
  db: Db;
  namespace: string;
}): KbShareSyncSaga {
  const nudge = composeNudge({
    db: opts.db,
    namespace: opts.namespace,
    ensureReady: async () => {},
  });
  return startKbShareSyncSaga({
    listDirtyActive: listDirtyActiveShares(opts.db),
    attemptSync: (agentId) => nudge.attemptSync(agentId),
  });
}

export function findKbShareOwnerByAgent(
  db: Db,
): (agentId: string) => Promise<string | null> {
  const find = findLatestShareByAgent(db);
  return async (agentId) => (await find(agentId))?.owner ?? null;
}

export function listKbShareAgentIds(db: Db): Promise<string[]> {
  return listActiveShareAgentIds(db)();
}

export function createKbShareAgentCleanup(opts: {
  db: Db;
  store: KbShareStorePort;
}): (agentId: string) => Promise<void> {
  const revoke = revokeShareByAgent(opts.db);
  const gate = composeKbPublishGate({ db: opts.db, store: opts.store });
  return async (agentId) => {
    const revoked = await revoke(agentId);
    if (revoked) await gate.purgeShareObjects(revoked);
  };
}
