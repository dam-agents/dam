import { canonicalEgressHost } from "api-server-api";
import { auditPath } from "../../../core/audit-path.js";
import { securityLog } from "../../../core/security-log.js";
import type {
  DeniedResponse,
  ExtAuthzDecision,
  ExtAuthzGate,
} from "./ext-authz-gate.js";

export type GateRequest = Parameters<ExtAuthzGate["gateRequest"]>[0];

type RefusalBasis = Extract<ExtAuthzDecision, { verdict: "refuse" }>["basis"];

/* UNIT_BOUNDARY_DESCRIPTION: why one request lies outside a bound: what the security log records, and what the agent reads. */
export interface OutOfBounds {
  readonly basis: RefusalBasis;
  readonly reason: string;
  readonly detail: Readonly<Record<string, unknown>>;
  readonly response: DeniedResponse;
}

/* UNIT_BOUNDARY_DESCRIPTION: one question about what an Agent holds at this moment: null when the request stays within it. It reads the database at each call, keeps nothing, and fails when it cannot read, which the caller answers as a denial. */
export type RequestBound = (
  request: GateRequest,
) => Promise<OutOfBounds | null>;

/* UNIT_BOUNDARY_DESCRIPTION: the parent of a sub-agent whose request the owner must allow for both. `outsideOrganization` is set when the parent is a Restricted Agent and the host lies outside its organization, so the owner answers by reading the whole request. */
export interface AskedForParent {
  readonly parentId: string;
  readonly outsideOrganization: boolean;
}

/* UNIT_BOUNDARY_DESCRIPTION: where one request stands with the Agent's parent at this moment: within what the parent's rules allow, which every request of an Agent with no parent is; outside for good; or open to the owner, who must then allow it for the parent too. `unanswered` is the refusal of such a request when the owner did not. */
export type ParentStanding =
  | { readonly kind: "within" }
  | { readonly kind: "outside"; readonly outside: OutOfBounds }
  | {
      readonly kind: "asks";
      readonly asked: AskedForParent;
      readonly unanswered: OutOfBounds;
    };

/* UNIT_BOUNDARY_DESCRIPTION: the bounds of every request of an Agent, each named, so an egress check built without one of them does not compile. `parent` holds a sub-agent's requests to its parent's network rules; `grants` holds what the gateway sends to what the Agent is granted. */
export interface RequestBounds {
  readonly parent: (request: GateRequest) => Promise<ParentStanding>;
  readonly grants: RequestBound;
}

/* UNIT_BOUNDARY_DESCRIPTION: an allow the owner gave for the sub-agent and for the parent it names. */
export interface AllowedForParent {
  readonly verdict: "allow";
  readonly answeredFor: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: the egress check inside the bounds. It is told which parent the owner must allow the request for too, and null when none. */
export interface BoundedCheck {
  gateRequest(
    request: GateRequest,
    asked: AskedForParent | null,
  ): Promise<ExtAuthzDecision | AllowedForParent>;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Puts the whole egress check inside its bounds. A
 * request outside one is refused before the check, so nobody is asked to
 * approve what no approval opens. Every bound is asked again when the check
 * allows, since an approval may take long and what the Agent or its parent
 * holds may have shrunk meanwhile. So a sub-agent's request passes in two
 * cases only: its parent's rules allow it at that moment, or the owner allowed
 * it for that parent too. The wrapper only ever turns an allow into a refusal.
 */
export function withinBounds(
  bounds: RequestBounds,
  check: BoundedCheck,
): ExtAuthzGate {
  const standingOf = async (request: GateRequest): Promise<ParentStanding> => {
    const parent = await bounds.parent(request);
    if (parent.kind === "outside") return parent;
    const outside = await bounds.grants(request);
    return outside === null ? parent : { kind: "outside", outside };
  };
  return {
    async gateRequest(request) {
      const before = await standingOf(request);
      if (before.kind === "outside") return refused(request, before.outside);
      const decision = await check.gateRequest(
        request,
        before.kind === "asks" ? before.asked : null,
      );
      if (
        decision === "deny" ||
        (decision !== "allow" && decision.verdict === "refuse")
      )
        return decision;
      const answeredFor = decision === "allow" ? null : decision.answeredFor;
      const after = await standingOf(request);
      if (after.kind === "outside") return refused(request, after.outside);
      if (after.kind === "asks" && after.asked.parentId !== answeredFor)
        return refused(request, after.unanswered);
      return "allow";
    },
  };
}

function refused(request: GateRequest, outside: OutOfBounds): ExtAuthzDecision {
  const { basis, reason, detail, response } = outside;
  securityLog("warn", "egress.decision", {
    category: "egress",
    actor: null,
    actorKind: "agent",
    surface: "ext-authz",
    agentId: request.agentId,
    target: canonicalEgressHost(request.host),
    decision: "deny",
    reason,
    detail: {
      method: request.method,
      ...auditPath(request.path),
      basis,
      ...detail,
    },
  });
  return { verdict: "refuse", basis, response };
}
