import {
  canonicalEgressHost,
  hostMatchCandidates,
  PLATFORM_REFUSAL_HEADER,
} from "api-server-api";
import { auditPath } from "../../../core/audit-path.js";
import { securityLog } from "../../../core/security-log.js";
import type {
  DeniedResponse,
  EgressRuleMatcher,
  ExtAuthzDecision,
  ExtAuthzGate,
  ProviderScopes,
} from "./ext-authz-gate.js";

/* UNIT_BOUNDARY_DESCRIPTION: what the gateway sends for a method or a path it did not read: a request it passed on without opening, of which it saw only the host and the port. */
const UNREAD = "*";

interface WithinParentGateDeps {
  gate: ExtAuthzGate;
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
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The one place that keeps a sub-agent's network
 * reach within its parent's. It wraps the whole egress check, and the gateway
 * asks nothing else, so no rule, approval or later code path answers a
 * sub-agent without it. A sub-agent's rules stay its own; nothing is copied
 * or kept in step. A request of a sub-agent goes out only when its parent's
 * rules, read at that moment, let the same request through: asked before the
 * check, so nobody is asked to approve what the parent cannot reach, and
 * again when the check allows, so an answer that took long never outlives a
 * rule the parent lost meanwhile. This wrapper only ever turns an allow into
 * a refusal. An Agent with no parent passes straight to the check. A parent
 * that cannot be read fails the check, which the caller answers as a denial.
 */
export function createWithinParentGate(
  deps: WithinParentGateDeps,
): ExtAuthzGate {
  type Request = Parameters<ExtAuthzGate["gateRequest"]>[0];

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
  const parentLetsThrough = async (parentId: string, request: Request) => {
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

  const refused = (parentId: string, request: Request): ExtAuthzDecision => {
    const host = canonicalEgressHost(request.host);
    securityLog("warn", "egress.decision", {
      category: "egress",
      actor: null,
      actorKind: "agent",
      surface: "ext-authz",
      agentId: request.agentId,
      target: host,
      decision: "deny",
      reason: "beyond-parent",
      detail: {
        method: request.method,
        ...auditPath(request.path),
        basis: "parent",
        parent: parentId,
      },
    });
    return {
      verdict: "refuse",
      basis: "parent",
      response: beyondParentRefusal(host),
    };
  };

  return {
    async gateRequest(request) {
      const parentId = await deps.parentOf(request.agentId);
      if (parentId === null) return deps.gate.gateRequest(request);
      if (!(await parentLetsThrough(parentId, request)))
        return refused(parentId, request);
      const decision = await deps.gate.gateRequest(request);
      if (decision !== "allow") return decision;
      return (await parentLetsThrough(parentId, request))
        ? decision
        : refused(parentId, request);
    },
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
