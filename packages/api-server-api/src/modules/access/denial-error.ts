import { TRPCError } from "@trpc/server";

import type { Denial } from "./authorize.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: How a denial reaches the caller. A principal
 * with no role on an Agent is told the Agent does not exist, the same answer
 * as for an Agent nobody has, so a denial never shows that someone else's
 * Agent is there. Every other denial is FORBIDDEN, with a sentence naming the
 * permission it lacks and why.
 */
export function denialError(denial: Denial): TRPCError {
  const { permission, principal, resource, reason } = denial;
  if (reason === "noRole" && resource.kind === "agent")
    return new TRPCError({
      code: "NOT_FOUND",
      message: `agent ${resource.id} not found`,
    });
  return new TRPCError({ code: "FORBIDDEN", message: sentence() });

  function sentence(): string {
    switch (reason) {
      case "restricted":
        return `This agent is restricted: nobody holds "${permission}" on it.`;
      case "signedInOnly":
        return `Only a person signed in may use "${permission}".`;
      case "scopeLacks":
        return principal.kind === "agent"
          ? `This agent's key does not hold "${permission}" there.`
          : `This key does not hold "${permission}".`;
      case "noRole":
      case "roleLacks":
        if (principal.kind === "agent")
          return resource.kind === "agent"
            ? `An agent may never use "${permission}" there.`
            : `An agent acts on itself and its sub-agents, never on the owner's account: "${permission}" is refused.`;
        if (resource.kind === "install")
          return "This needs the platform operator role.";
        return resource.kind === "agent"
          ? `Only the agent's owner may use "${permission}".`
          : "This account is not yours.";
    }
  }
}
