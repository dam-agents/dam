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

export interface GrantEscalation {
  reason: "not-held";
  connectionId: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: why a bounded grant is refused, or null when every Connection in it is one the boundary Agent holds and may pass on. A Connection the boundary Agent does not hold is never granted. */
export function grantEscalation(
  toGrant: readonly string[],
  boundaryHolds: ReadonlyMap<string, HeldGrant>,
): GrantEscalation | null {
  for (const connectionId of toGrant)
    if (!boundaryHolds.has(connectionId))
      return { reason: "not-held", connectionId };
  return null;
}

/* UNIT_BOUNDARY_DESCRIPTION: a grant to a sub-agent that the table refused, because its parent does not hold the Connection at the moment of the write. A sub-agent holds a Connection only as its parent holds it. */
export class ParentHoldsNoGrantError extends Error {
  constructor() {
    super("the sub-agent's parent does not hold the connection");
    this.name = "ParentHoldsNoGrantError";
  }
}
