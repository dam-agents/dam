import { parseQualifiedModel } from "api-server-api";
import { routesByModelName } from "agent-runtime-api";
import type { HarnessConfigSnapshotRepo } from "../infrastructure/snapshot-repo.js";
import { sessionModelSupported } from "./harness-config-service.js";

const plain = (name: string): string => {
  const unbracketed = name.trim().replace(/\[1m\]$/i, "");
  const parsed = parseQualifiedModel(unbracketed, { claudePrefix: true });
  return (parsed?.upstreamId ?? unbracketed.replace(/^claude\//i, ""))
    .replace(/\[1m\]$/i, "")
    .toLowerCase();
};

/**
 * UNIT_BOUNDARY_DESCRIPTION: A pre-Model-Router runtime without a harnesses
 * list runs sessions on its harness's configured model, and the upgrade copied
 * that same model onto its schedules in qualified form; a fire omits a
 * schedule model that names the harness default so the run goes ahead as it
 * always did, and keeps any other model for the session check to refuse.
 */
export function createScheduleModelForFire(deps: {
  getCapabilities: (agentId: string) => Promise<unknown>;
  snapshotRepo: HarnessConfigSnapshotRepo;
}): (agentId: string, model: string) => Promise<string | undefined> {
  return async (agentId, model) => {
    const capabilities = await deps.getCapabilities(agentId);
    if (routesByModelName(capabilities)) return model;
    const own = (await deps.snapshotRepo.read(agentId))?.model ?? null;
    if (sessionModelSupported(capabilities))
      return own && plain(own) === plain(model) ? own : model;
    return own && plain(own) === plain(model) ? undefined : model;
  };
}
