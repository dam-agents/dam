import {
  canonicalEgressHost,
  hostMatchCandidates,
  PLATFORM_REFUSAL_HEADER,
} from "api-server-api";
import type {
  DeniedResponse,
  EgressRuleMatcher,
  ProviderScopes,
} from "./ext-authz-gate.js";
import type { GateRequest, RequestBound } from "./request-bounds.js";

/* UNIT_BOUNDARY_DESCRIPTION: what the gateway sends for a method or a path it did not read: a request it passed on without opening, of which it saw only the host and the port. */
const UNREAD = "*";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The bound that keeps a sub-agent's network reach
 * within its parent's. A sub-agent's rules stay its own; nothing is copied or
 * kept in step. Each of its requests is within the bound only when its
 * parent's rules, read at that moment, let the same request through, so no
 * rule or approval on the sub-agent opens what the parent cannot reach. An
 * Agent with no parent has no such bound.
 */
export function parentRulesBound(deps: {
  /* UNIT_BOUNDARY_DESCRIPTION: the stored parent of a sub-agent, an App included; null for every other Agent. */
  parentOf: (agentId: string) => Promise<string | null>;
  ruleMatcher: EgressRuleMatcher;
  providerScopes: ProviderScopes;
  /* UNIT_BOUNDARY_DESCRIPTION: every active network rule of one Agent, read to learn whether any of them reads a method or a path on a host. */
  rulesOf: (
    agentId: string,
  ) => Promise<
    readonly { host: string; method: string; pathPattern: string }[]
  >;
  platformAllowedAuthorities: readonly string[];
}): RequestBound {
  /* UNIT_BOUNDARY_DESCRIPTION: whether an Agent has a rule on this host that reads a method or a path. Its own gateway then opens every request to the host, so a request nobody opened cannot be held to those rules. */
  const readsRequestsTo = async (agentId: string, host: string) => {
    const speaksFor = hostMatchCandidates(host);
    return (await deps.rulesOf(agentId)).some(
      (rule) =>
        speaksFor.includes(canonicalEgressHost(rule.host)) &&
        (rule.method !== UNREAD || rule.pathPattern !== UNREAD),
    );
  };

  /* UNIT_BOUNDARY_DESCRIPTION: whether the parent's own standing access lets one request through: an address of the platform itself, a host of a model provider the parent holds, or a rule of the parent that allows it. A request the gateway did not open passes on a rule only when the parent allows the whole host, with no rule of its own that reads a method or a path there. */
  const letsThrough = async (parentId: string, request: GateRequest) => {
    const host = canonicalEgressHost(request.host);
    const { port, tls, method, path } = request;
    if (deps.platformAllowedAuthorities.includes(`${host}:${port}`))
      return true;
    const rule = await deps.ruleMatcher.match(
      parentId,
      host,
      port,
      tls,
      method,
      path,
    );
    const unread = method === UNREAD || path === UNREAD;
    if (
      rule?.verdict === "allow" &&
      !(unread && (await readsRequestsTo(parentId, host)))
    )
      return true;
    return deps.providerScopes.covers(parentId, { host, port, tls, path });
  };

  return async (request) => {
    const parent = await deps.parentOf(request.agentId);
    if (parent === null || (await letsThrough(parent, request))) return null;
    return {
      basis: "parent",
      reason: "beyond-parent",
      detail: { parent },
      response: beyondParentRefusal(canonicalEgressHost(request.host)),
    };
  };
}

function beyondParentRefusal(host: string): DeniedResponse {
  return {
    status: 403,
    headers: {
      "content-type": "text/plain",
      [PLATFORM_REFUSAL_HEADER]: "egress",
    },
    body: `Blocked by the egress gateway, not the upstream: this agent is a sub-agent and reaches only what its parent's network rules allow, and they do not allow this request to ${host}. It was not sent. No rule or approval on this agent changes that: the owner allows ${host} for the parent first.`,
  };
}
