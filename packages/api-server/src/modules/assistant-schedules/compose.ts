import type { FeatureMode, SchedulesService } from "api-server-api";
import type { Db } from "db";

import { createXactLock } from "../../core/xact-lock.js";

import { createAssistantSchedulesRepository } from "./infrastructure/assistant-schedules-repository.js";
import {
  createSecurityChecks,
  type SecurityChecks,
} from "./services/assistant-schedule-service.js";

export type { SecurityChecks };

/* UNIT_BOUNDARY_DESCRIPTION: the owners whose check this replica already brought up to date. The task's text changes only with a release, and a release restarts the replica, so one pass per owner in a replica's life is enough and every later request pays nothing. */
const refreshedOwners = new Set<string>();

/**
 * UNIT_BOUNDARY_DESCRIPTION: the security check for one owner, wired to the
 * database repository and advisory lock with a per-replica refresh memo.
 */
export function composeSecurityChecksForOwner(deps: {
  db: Db;
  owner: string;
  assistantName: string;
  mode: FeatureMode;
  enabled: () => Promise<boolean>;
  assistantAgentId: () => Promise<string | null>;
  ownsAgent: (agentId: string) => Promise<boolean>;
  schedules: Pick<
    SchedulesService,
    "get" | "createRRule" | "updateRRule" | "delete"
  >;
}): SecurityChecks {
  const checks = createSecurityChecks({
    owner: deps.owner,
    repo: createAssistantSchedulesRepository(deps.db),
    assistantName: deps.assistantName,
    mode: deps.mode,
    enabled: deps.enabled,
    assistantAgentId: deps.assistantAgentId,
    ownsAgent: deps.ownsAgent,
    schedules: deps.schedules,
    lock: createXactLock(deps.db),
  });
  return {
    ...checks,
    refresh: async () => {
      if (refreshedOwners.has(deps.owner)) return;
      await checks.refresh();
      refreshedOwners.add(deps.owner);
    },
  };
}
