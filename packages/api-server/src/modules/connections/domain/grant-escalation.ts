import type { Connection, GrantScope, GrantToolAccess } from "api-server-api";
import { isSlackConnection } from "./slack-connection.js";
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
  | { reason: "slack"; connectionId: string };

/* UNIT_BOUNDARY_DESCRIPTION: why a bounded grant is refused, or null when every Connection in it is one the boundary Agent holds and may pass on. A Connection the boundary Agent does not hold, or that this request cannot read, is never granted. A Slack Connection is the owner's to grant, never a parent's: a Slack channel limit holds only the Agent whose grant carries it, so nothing would hold the sub-agent to the parent's channels. */
export function grantEscalation(
  toGrant: readonly string[],
  boundaryHolds: ReadonlyMap<string, HeldGrant>,
  connectionOf: (connectionId: string) => Connection | undefined,
): GrantEscalation | null {
  for (const connectionId of toGrant) {
    const connection = connectionOf(connectionId);
    if (!boundaryHolds.has(connectionId) || connection === undefined)
      return { reason: "not-held", connectionId };
    if (isSlackConnection(connection)) return { reason: "slack", connectionId };
  }
  return null;
}
