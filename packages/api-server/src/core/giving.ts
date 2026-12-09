import { TRPCError } from "@trpc/server";
import { securityLog } from "./security-log.js";

/* UNIT_BOUNDARY_DESCRIPTION: who acts in one request that gives an Agent something, and where a sub-agent's parent is read. `by` is the principal that acts: a person, or an Agent with its own key. `parentOf` answers the stored parent of a sub-agent, and null for every other Agent. */
export interface Giver {
  by: { kind: "user" | "agent"; id: string };
  parentOf(agentId: string): Promise<string | null>;
}

/* UNIT_BOUNDARY_DESCRIPTION: the Agent whose own holdings bound what this request may give one Agent, or null when nothing bounds it. An Agent that acts gives only what it holds itself, whoever the target is. A person's API key gives a sub-agent only what that sub-agent's parent holds. Only a person signed in gives without a bound, which is how the owner gives a sub-agent more than its parent holds. A write that only the owner makes is allowed exactly where this answers null. */
export async function boundOf(
  giver: Giver,
  signedIn: boolean,
  agentId: string,
): Promise<string | null> {
  if (giver.by.kind === "agent") return giver.by.id;
  if (signedIn) return null;
  return giver.parentOf(agentId);
}

/* UNIT_BOUNDARY_DESCRIPTION: a write only the owner makes on an Agent, refused for every caller a bound holds there: an Agent, and a person's API key on a sub-agent. `what` names the write for the refusal, such as "A network preset". */
export type OwnerOnly = (agentId: string, what: string) => Promise<void>;

/* UNIT_BOUNDARY_DESCRIPTION: the one check of every write that only the owner makes. It allows the write exactly where nothing bounds the caller on that Agent: a person signed in, or a person's API key on an Agent with no parent. Every refusal is logged with who really acted. */
export function ownerOnly(giver: Giver, signedIn: boolean): OwnerOnly {
  return async (agentId, what) => {
    const bound = await boundOf(giver, signedIn, agentId);
    if (bound === null) return;
    securityLog("warn", "authz.owner_only", {
      category: "authz",
      actor: giver.by.id,
      actorKind: giver.by.kind,
      agentId,
      decision: "deny",
      reason: giver.by.kind === "agent" ? "agent" : "key-on-sub-agent",
      detail: { what, boundBy: bound },
    });
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        giver.by.kind === "agent"
          ? `${what} is the owner's to change. An agent gives its sub-agent a copy of its own network rules for one host instead: \`dam network give <sub-agent> --host <host>\`.`
          : `${what} on a sub-agent is the owner's to change, signed in. An API key gives a sub-agent a copy of its parent's network rules for one host: \`dam network give <sub-agent> --host <host>\`.`,
    });
  };
}
