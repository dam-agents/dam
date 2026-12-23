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

/* UNIT_BOUNDARY_DESCRIPTION: the bounds of every request of an Agent, each named, so an egress check built without one of them does not compile. `parent` holds a sub-agent's requests to its parent's network rules; `grants` holds what the gateway sends to what the Agent is granted. */
export type RequestBounds = Readonly<Record<"parent" | "grants", RequestBound>>;

/**
 * UNIT_BOUNDARY_DESCRIPTION: Puts the whole egress check inside its bounds. A
 * request outside one is refused before the check, so nobody is asked to
 * approve what no approval opens. Every bound named is asked, in the order
 * given, and asked again when the check allows, since an approval may take long
 * and what the Agent holds may have shrunk meanwhile. It only ever turns an
 * allow into a refusal.
 */
export function withinBounds(
  bounds: RequestBounds,
  gate: ExtAuthzGate,
): ExtAuthzGate {
  const refusalOf = async (
    request: GateRequest,
  ): Promise<ExtAuthzDecision | null> => {
    for (const bound of Object.values(bounds)) {
      const outside = await bound(request);
      if (outside !== null) return refused(request, outside);
    }
    return null;
  };
  return {
    async gateRequest(request) {
      const before = await refusalOf(request);
      if (before !== null) return before;
      const decision = await gate.gateRequest(request);
      if (decision !== "allow") return decision;
      return (await refusalOf(request)) ?? decision;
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
