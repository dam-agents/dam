import { canonicalEgressHost, PLATFORM_REFUSAL_HEADER } from "api-server-api";
import type { OutOfBounds, RequestBound } from "./request-bounds.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: Holds what the gateway sends to what the database
 * grants. The gateway names, on each request, the Connection credentials it is
 * about to inject: each by its Connection and the key of its Secret. A request
 * stays within the bound only when each is the credential the Agent's grant of
 * that Connection names now, so one a gateway still holds after its grant
 * changed is never sent. Such a refusal also starts the usual refresh of that
 * gateway, which writes what the grants say and nothing else, so an Agent a
 * refresh missed recovers with its next request. A gateway that names nothing
 * was rendered before it could: a sub-agent is then refused, since what its
 * gateway holds may be more than its parent does, and every other Agent passes.
 */
export function heldCredentialsBound(deps: {
  /* UNIT_BOUNDARY_DESCRIPTION: the key of the credential each grant of an Agent names, by Connection; null names the Connection's own Secret. */
  heldKeysOf: (agentId: string) => Promise<ReadonlyMap<string, string | null>>;
  /* UNIT_BOUNDARY_DESCRIPTION: the stored parent of a sub-agent; null for every other Agent. */
  parentOf: (agentId: string) => Promise<string | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: starts a refresh of an Agent's gateway from its grants, and returns at once. */
  refresh: (agentId: string, connectionId: string) => void;
}): RequestBound {
  return async ({ agentId, host, injects }) => {
    if (injects === undefined || injects === null)
      return (await deps.parentOf(agentId)) === null
        ? null
        : outside(host, "credentials-unsent");
    if (injects.length === 0) return null;
    const held = await deps.heldKeysOf(agentId);
    const stale = injects.find(
      ({ connectionId, key }) =>
        !held.has(connectionId) || held.get(connectionId) !== key,
    );
    if (stale === undefined) return null;
    const { connectionId } = stale;
    deps.refresh(agentId, connectionId);
    return outside(
      host,
      held.has(connectionId) ? "credential-stale" : "credential-unheld",
      { connection: connectionId },
    );
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the answer asks for a retry, as every refusal of a gateway that has not reloaded yet does. */
function outside(
  host: string,
  reason: "credential-stale" | "credential-unheld" | "credentials-unsent",
  detail: OutOfBounds["detail"] = {},
): OutOfBounds {
  return {
    basis: "credential",
    reason,
    detail,
    response: {
      status: 503,
      headers: {
        "content-type": "text/plain",
        [PLATFORM_REFUSAL_HEADER]: "egress",
        "retry-after": "5",
      },
      body: `Refused by the platform's egress gateway, not by ${canonicalEgressHost(host)}: the gateway has not taken up a change of this agent's connections yet, so it did not send this request with the credential it still holds. Retry in a few seconds.`,
    },
  };
}
