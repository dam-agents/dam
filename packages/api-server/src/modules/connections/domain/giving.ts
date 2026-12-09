import type { GrantScope, GrantToolAccess } from "api-server-api";
import type { Giver } from "../../../core/giving.js";

export interface HostAllow {
  host: string;
  port?: number;
  method: string;
  pathPattern: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: who gives Connections in one request, and what the service needs to hold the gift to what its giver holds. Beside the giver, `reaches` answers, for one Agent, whether its own network rules at this moment let through every request an allow rule would. */
export interface Giving extends Giver {
  reaches(agentId: string): Promise<(allow: HostAllow) => boolean>;
}

export interface HeldGrant {
  connectionId: string;
  scope: GrantScope | null;
  toolAccess: GrantToolAccess | null;
  channels: readonly string[] | null;
}

export type GiftRefusal =
  | { reason: "not-held"; connectionId: string }
  | { reason: "channel-limited"; connectionId: string };

/* UNIT_BOUNDARY_DESCRIPTION: why a bounded gift is refused, or null when every Connection in it is one the bounding Agent holds. A Connection the bounding Agent does not hold is never given. One it holds with a Slack channel limit is the owner's to give, because nothing would hold the sub-agent to that limit. */
export function giftRefusal(
  toGrant: readonly string[],
  boundHolds: ReadonlyMap<string, HeldGrant>,
): GiftRefusal | null {
  for (const connectionId of toGrant) {
    const held = boundHolds.get(connectionId);
    if (held === undefined) return { reason: "not-held", connectionId };
    if (held.channels !== null)
      return { reason: "channel-limited", connectionId };
  }
  return null;
}

export interface TakeBackRefusal {
  reason: "last-provider";
  connectionId: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: why an Agent may not take these Connections from another Agent, or null when it may. An Agent takes any Connection back, whoever gave it: taking only narrows what the other Agent reaches. The one refusal is the last model provider, since an Agent with none can be handed one it was never given. */
export function takeBackRefusal(input: {
  toRevoke: readonly string[];
  isProvider: (connectionId: string) => boolean;
  desired: ReadonlySet<string>;
}): TakeBackRefusal | null {
  const lastProvider = input.toRevoke.find(input.isProvider);
  if (lastProvider !== undefined && ![...input.desired].some(input.isProvider))
    return { reason: "last-provider", connectionId: lastProvider };
  return null;
}
