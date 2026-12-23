import { formatError } from "../../../core/format-error.js";
import { getLogger } from "../../../core/logger.js";

const PAUSE_MS = 30_000;

/**
 * UNIT_BOUNDARY_DESCRIPTION: Starts the usual refresh of one Agent from its
 * grants, for the egress check, which finds a gateway that still holds a
 * credential its Agent's grant no longer names. It returns at once and never
 * fails its caller. An Agent that repeats such a request starts one refresh in
 * half a minute on each replica, not one for each request.
 */
export function createGrantRefresher(deps: {
  ownerOf: (agentId: string) => Promise<string | null>;
  refresh: (
    ownerId: string,
    agentId: string,
    connectionId: string,
  ) => Promise<void>;
  now?: () => number;
}): (agentId: string, connectionId: string) => void {
  const now = deps.now ?? Date.now;
  const startedAt = new Map<string, number>();

  const refresh = async (agentId: string, connectionId: string) => {
    const ownerId = await deps.ownerOf(agentId);
    if (ownerId !== null) await deps.refresh(ownerId, agentId, connectionId);
  };

  return (agentId, connectionId) => {
    for (const [id, at] of startedAt)
      if (now() - at >= PAUSE_MS) startedAt.delete(id);
    if (startedAt.has(agentId)) return;
    startedAt.set(agentId, now());
    refresh(agentId, connectionId).catch((err: unknown) => {
      getLogger().warn(
        { agentId, connectionId, reason: formatError(err) },
        "connections.stale_gateway_refresh_failed",
      );
    });
  };
}
