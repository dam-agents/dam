import { formatError } from "../../../core/format-error.js";
import { getLogger } from "../../../core/logger.js";
import type { ManagedProviderConnections } from "../services/connections-service.js";

interface ListedAgent {
  id: string;
  owner?: string | undefined;
  spec: { environmentOf?: string | undefined };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: every new Agent holds its owner's platform
 * Connection as itself, but an Agent made before that rule holds none. This
 * pass gives each such Agent the Connection, as itself, once for each owner:
 * the owner's service marks the pass done, so an Agent whose owner takes the
 * Connection away later is not given it again. It reads the Agents as they
 * are and skips an Environment, which has no harness to call the platform
 * with. An Agent that holds the Connection already, as its owner or as
 * itself, is left as it is, so the pass never widens and never narrows what
 * an Agent does today. An owner whose pass fails is logged and tried again
 * on the next one; the others are still served.
 */
export async function grantPlatformDefaults(
  agents: () => Promise<readonly ListedAgent[]>,
  serviceFor: (
    owner: string,
  ) => Pick<ManagedProviderConnections, "grantPlatformDefaults">,
): Promise<number> {
  const byOwner = new Map<string, string[]>();
  for (const agent of await agents()) {
    if (agent.owner === undefined || agent.spec.environmentOf !== undefined)
      continue;
    byOwner.set(agent.owner, [...(byOwner.get(agent.owner) ?? []), agent.id]);
  }
  let granted = 0;
  for (const [owner, agentIds] of byOwner) {
    try {
      const done = await serviceFor(owner).grantPlatformDefaults(agentIds);
      if (done === null) continue;
      granted += done.granted;
      if (done.granted > 0 || done.failed > 0)
        getLogger().info(
          { owner, granted: done.granted, failed: done.failed },
          "connections.platform_defaults_granted",
        );
    } catch (err) {
      getLogger().error(
        { owner, reason: formatError(err) },
        "connections.platform_defaults_failed",
      );
    }
  }
  return granted;
}
