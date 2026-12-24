import {
  canonicalEgressHost,
  hostMatchCandidates,
  PLATFORM_REFUSAL_HEADER,
} from "api-server-api";
import {
  type EgressRuleMatcher,
  type MatchedEgressRule,
  type ProviderScopes,
  ruleInWords,
} from "./ext-authz-gate.js";
import type {
  GateRequest,
  OutOfBounds,
  ParentStanding,
  RequestBounds,
} from "./request-bounds.js";

/* UNIT_BOUNDARY_DESCRIPTION: what the gateway sends for a method or a path it did not read: a request it passed on without opening, of which it saw only the host and the port. */
const UNREAD = "*";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The bound that keeps a sub-agent's network reach
 * within its parent's. A sub-agent's rules stay its own; nothing is copied or
 * kept in step. Each of its requests is held to its parent's rules, read at
 * that moment: what they allow stays within the bound, what they deny is
 * refused, and what they do not speak of is open to the owner, who allows it
 * for the parent too or not at all. An Agent with no parent has no such bound.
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
}): RequestBounds["parent"] {
  /* UNIT_BOUNDARY_DESCRIPTION: whether an Agent has a rule on this host that reads a method or a path. Its own gateway then opens every request to the host, so a request nobody opened cannot be held to those rules, whatever anybody answers about it. */
  const readsRequestsTo = async (agentId: string, host: string) => {
    const speaksFor = hostMatchCandidates(host);
    return (await deps.rulesOf(agentId)).some(
      (rule) =>
        speaksFor.includes(canonicalEgressHost(rule.host)) &&
        (rule.method !== UNREAD || rule.pathPattern !== UNREAD),
    );
  };

  /* UNIT_BOUNDARY_DESCRIPTION: where one request stands with the parent's own access: an address of the platform itself, a host of a model provider the parent holds, and what a rule of the parent allows are within it. */
  const standingWith = async (
    parentId: string,
    request: GateRequest,
  ): Promise<ParentStanding> => {
    const host = canonicalEgressHost(request.host);
    const { port, tls, method, path } = request;
    if (deps.platformAllowedAuthorities.includes(`${host}:${port}`))
      return { kind: "within" };
    const unopened =
      (method === UNREAD || path === UNREAD) &&
      (await readsRequestsTo(parentId, host));
    const matched = unopened
      ? null
      : await deps.ruleMatcher.match(parentId, host, port, tls, method, path);
    if (
      matched?.verdict === "allow" ||
      (await deps.providerScopes.covers(parentId, { host, port, tls, path }))
    )
      return { kind: "within" };
    const outside = (reason: string, body: string): OutOfBounds => ({
      basis: "parent",
      reason,
      detail: { parent: parentId },
      response: refusal(body),
    });
    if (unopened)
      return {
        kind: "outside",
        outside: outside("parent-reads-requests", unreadText(host)),
      };
    if (matched !== null && !matched.outside)
      return {
        kind: "outside",
        outside: outside("parent-denies", deniedText(host, matched.rule)),
      };
    return {
      kind: "asks",
      asked: { parentId, outsideOrganization: matched?.outside === true },
      unanswered: outside("parent-not-asked", unansweredText(host)),
    };
  };

  return async (request) => {
    const parentId = await deps.parentOf(request.agentId);
    return parentId === null
      ? { kind: "within" }
      : standingWith(parentId, request);
  };
}

const LEAD =
  "Blocked by the egress gateway, not the upstream: this agent is a sub-agent, and it reaches only what its parent may reach too.";

function deniedText(host: string, rule: MatchedEgressRule): string {
  return `${LEAD} The network rule "${ruleInWords("deny", rule)}" of its parent refuses this request to ${host}, so it was not sent, and no rule or approval on this agent changes that. The owner can change the rule in the parent's network settings.`;
}

function unreadText(host: string): string {
  return `${LEAD} Its parent has network rules that read the method or the path of a request to ${host}, and this request passed the gateway unopened, so it could not be held to them. It was not sent. The owner can give this agent a network rule for ${host} that names a method or a path: its gateway then opens its requests there.`;
}

function unansweredText(host: string): string {
  return `${LEAD} The network rules of its parent stopped allowing this request to ${host} before it was sent, so it was not sent. Send it again to ask the owner, who then allows it for both.`;
}

function refusal(body: string): OutOfBounds["response"] {
  return {
    status: 403,
    headers: {
      "content-type": "text/plain",
      [PLATFORM_REFUSAL_HEADER]: "egress",
    },
    body,
  };
}
