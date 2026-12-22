import { canonicalEgressHost, PLATFORM_REFUSAL_HEADER } from "api-server-api";
import { auditPath } from "../../../core/audit-path.js";
import { securityLog } from "../../../core/security-log.js";
import type {
  DeniedResponse,
  ExtAuthzDecision,
  ExtAuthzGate,
} from "./ext-authz-gate.js";

interface CredentialBindingGateDeps {
  gate: ExtAuthzGate;
  /* UNIT_BOUNDARY_DESCRIPTION: the key of the credential each grant of an Agent names, by Connection, read through the held grants: a sub-agent's is its parent's at that moment. Null names the Connection's own Secret. */
  heldKeysOf: (agentId: string) => Promise<ReadonlyMap<string, string | null>>;
  /* UNIT_BOUNDARY_DESCRIPTION: the stored parent of a sub-agent; null for every other Agent. */
  parentOf: (agentId: string) => Promise<string | null>;
}

type Request = Parameters<ExtAuthzGate["gateRequest"]>[0];

type Mismatch = {
  reason: "credential-unheld" | "credential-stale" | "credentials-unsent";
  connectionId: string | null;
};

/**
 * UNIT_BOUNDARY_DESCRIPTION: The one place that holds what the gateway sends
 * to what the database grants. The gateway names, on each request, the
 * Connection credentials it is about to inject: each by its Connection and the
 * key of its Secret. A request goes out only when every one of them is the
 * credential the Agent's grant of that Connection names now, so a credential
 * left on the Agent's object after its grant changed is never sent. It wraps
 * the whole egress check, asks before it and again after it allows, and only
 * ever turns an allow into a refusal. A gateway that names nothing was
 * rendered before this check: a sub-agent is then refused, every other Agent
 * passes. A grant that cannot be read fails the check, which the caller
 * answers as a denial.
 */
export function createCredentialBindingGate(
  deps: CredentialBindingGateDeps,
): ExtAuthzGate {
  const mismatchOf = async (request: Request): Promise<Mismatch | null> => {
    const injects = request.injects ?? null;
    if (injects === null)
      return (await deps.parentOf(request.agentId)) === null
        ? null
        : { reason: "credentials-unsent", connectionId: null };
    if (injects.length === 0) return null;
    const held = await deps.heldKeysOf(request.agentId);
    for (const { connectionId, key } of injects) {
      if (!held.has(connectionId))
        return { reason: "credential-unheld", connectionId };
      if (held.get(connectionId) !== key)
        return { reason: "credential-stale", connectionId };
    }
    return null;
  };

  const refused = (request: Request, mismatch: Mismatch): ExtAuthzDecision => {
    const host = canonicalEgressHost(request.host);
    securityLog("warn", "egress.decision", {
      category: "egress",
      actor: null,
      actorKind: "agent",
      surface: "ext-authz",
      agentId: request.agentId,
      target: host,
      decision: "deny",
      reason: mismatch.reason,
      detail: {
        method: request.method,
        ...auditPath(request.path),
        basis: "credential",
        connection: mismatch.connectionId,
      },
    });
    return {
      verdict: "refuse",
      basis: "credential",
      response: credentialRefusal(host, mismatch),
    };
  };

  return {
    async gateRequest(request) {
      const before = await mismatchOf(request);
      if (before) return refused(request, before);
      const decision = await deps.gate.gateRequest(request);
      if (decision !== "allow") return decision;
      const after = await mismatchOf(request);
      return after ? refused(request, after) : decision;
    },
  };
}

function credentialRefusal(host: string, mismatch: Mismatch): DeniedResponse {
  const why =
    mismatch.reason === "credentials-unsent"
      ? "this agent is a sub-agent, and its gateway does not yet say which credential it sends"
      : "the credential the gateway holds for it is not the one this agent's connection grant names now";
  return {
    status: 403,
    headers: {
      "content-type": "text/plain",
      [PLATFORM_REFUSAL_HEADER]: "egress",
    },
    body: `Blocked by the egress gateway, not the upstream: ${why}. The request to ${host} was not sent. The gateway takes up the granted credential when this agent is next updated; try again in a minute.`,
  };
}
