import { TRPCError } from "@trpc/server";
import { securityLog } from "./security-log.js";

/* UNIT_BOUNDARY_DESCRIPTION: who acts in one request that grants an Agent something, and where a sub-agent's parent is read. `principal` is the principal that acts: a person, or an Agent with its own key. `parentOf` answers the stored parent of a sub-agent, and null for every other Agent. */
export interface ActingPrincipal {
  principal: { kind: "user" | "agent"; id: string };
  parentOf(agentId: string): Promise<string | null>;
}

/* UNIT_BOUNDARY_DESCRIPTION: the Agent whose holdings are the most a grant on this Agent may carry, or null when nothing bounds it. An Agent principal is bounded by what it holds itself. A person's own signed-in session is not bounded. Every other request on a sub-agent, a person's API key and the platform's own work alike, is bounded by the sub-agent's parent, because platform work still runs as the owner until the platform tools are replaced by the CLI. A write the check cannot decide is allowed exactly where this answers null. */
export async function grantBoundary(
  acting: ActingPrincipal,
  signedIn: boolean,
  agentId: string,
): Promise<string | null> {
  if (acting.principal.kind === "agent") return acting.principal.id;
  if (signedIn) return null;
  return acting.parentOf(agentId);
}

/* UNIT_BOUNDARY_DESCRIPTION: a write on an Agent that the grant check cannot decide, refused for every caller a boundary holds there: an Agent, and a person's API key on a sub-agent. `what` names the write for the refusal, such as "A network preset". */
export type RefuseUndecidable = (
  agentId: string,
  what: string,
) => Promise<void>;

/* UNIT_BOUNDARY_DESCRIPTION: the one check of every write the grant check cannot decide. It allows the write exactly where no boundary holds the caller on that Agent: a person signed in, or a person's API key on an Agent with no parent. Every refusal is logged with who really acted. */
export function refuseUndecidable(
  acting: ActingPrincipal,
  signedIn: boolean,
): RefuseUndecidable {
  return async (agentId, what) => {
    const boundary = await grantBoundary(acting, signedIn, agentId);
    if (boundary === null) return;
    securityLog("warn", "authz.undecidable_refused", {
      category: "authz",
      actor: acting.principal.id,
      actorKind: acting.principal.kind,
      agentId,
      decision: "deny",
      reason: acting.principal.kind === "agent" ? "agent" : "key-on-sub-agent",
      detail: { what, boundary },
    });
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        acting.principal.kind === "agent"
          ? `${what} is the owner's to change. An agent copies its own network rules for one host to its sub-agent instead: \`dam network copy <sub-agent> --host <host>\`.`
          : `${what} on a sub-agent is the owner's to change, signed in. An API key copies a sub-agent's parent's network rules for one host to it: \`dam network copy <sub-agent> --host <host>\`.`,
    });
  };
}
