import type { GrantScope, GrantToolAccess } from "api-server-api";
import type { ActingPrincipal } from "../../../core/escalation.js";

export interface HostAllow {
  host: string;
  port?: number;
  method: string;
  pathPattern: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: who grants Connections in one request, and what the service needs to hold the grant to what its granting principal holds. Beside the principal, `reaches` answers, for one Agent, whether its own network rules at this moment let through every request an allow rule would. */
export interface GrantCheck extends ActingPrincipal {
  reaches(agentId: string): Promise<(allow: HostAllow) => boolean>;
}

export interface HeldGrant {
  connectionId: string;
  scope: GrantScope | null;
  toolAccess: GrantToolAccess | null;
  channels: readonly string[] | null;
}

export type GrantEscalation =
  | { reason: "not-held"; connectionId: string }
  | { reason: "channel-limited"; connectionId: string };

/* UNIT_BOUNDARY_DESCRIPTION: why a bounded grant is refused, or null when every Connection in it is one the boundary Agent holds. A Connection the boundary Agent does not hold is never granted. One it holds with a Slack channel limit is the owner's to grant, because nothing would hold the sub-agent to that limit. */
export function grantEscalation(
  toGrant: readonly string[],
  boundaryHolds: ReadonlyMap<string, HeldGrant>,
): GrantEscalation | null {
  for (const connectionId of toGrant) {
    const held = boundaryHolds.get(connectionId);
    if (held === undefined) return { reason: "not-held", connectionId };
    if (held.channels !== null)
      return { reason: "channel-limited", connectionId };
  }
  return null;
}
