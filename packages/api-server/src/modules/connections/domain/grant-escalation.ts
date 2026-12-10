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

export interface RevokeRefusal {
  reason: "last-provider";
  connectionId: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: why an Agent may not take these Connections from another Agent, or null when it may. An Agent takes any Connection back, whoever granted it: taking only narrows what the other Agent reaches. The one refusal is the last model provider, since an Agent with none can be handed one it was never granted. */
export function revokeRefusal(input: {
  toRevoke: readonly string[];
  isProvider: (connectionId: string) => boolean;
  desired: ReadonlySet<string>;
}): RevokeRefusal | null {
  const lastProvider = input.toRevoke.find(input.isProvider);
  if (lastProvider !== undefined && ![...input.desired].some(input.isProvider))
    return { reason: "last-provider", connectionId: lastProvider };
  return null;
}
