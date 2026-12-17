import { TRPCError } from "@trpc/server";

import type { Denial } from "./authorize.js";
import { KEY_SWITCHES, type KeySwitch } from "./key-switches.js";
import type { Permission } from "./permissions.js";
import type { RequestAccess } from "./targets.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: How a denial reaches the caller. A principal
 * with no role on an Agent is told the Agent does not exist, the same answer
 * as for an Agent nobody has, so a denial never shows that someone else's
 * Agent is there. Every other denial is FORBIDDEN, with a sentence naming the
 * permission it lacks and why. An Agent's key that lacks a permission one of
 * its owner's switches turns on is told which switch, and that only its owner
 * turns it on, so the Agent asks for the right one instead of guessing.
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
      case "restrictedSignedInOnly":
        return principal.kind === "agent"
          ? `This agent is restricted: only a person signed in may use "${permission}" on it.`
          : `This agent is restricted: no API key acts on it. Sign in to the web app, or use \`dam login\`, to use "${permission}" on it.`;
      case "signedInOnly":
        return `Only a person signed in may use "${permission}".`;
      case "scopeLacks":
        if (principal.kind !== "agent")
          return `This key does not hold "${permission}".`;
        return withSwitch(
          `This agent's key does not hold "${permission}" there.`,
          switchFor(
            permission,
            resource.kind === "agent" && resource.id !== principal.id
              ? "subAgents"
              : "itself",
          ),
        );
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

/* UNIT_BOUNDARY_DESCRIPTION: the switch that turns a permission on, on the side the denied call acted on, or on the other side when only that one has it; undefined when no switch turns it on. */
function switchFor(
  permission: Denial["permission"],
  side: KeySwitch["side"],
): KeySwitch | undefined {
  const turning = KEY_SWITCHES.filter((s) =>
    s.permissions.includes(permission),
  );
  return turning.find((s) => s.side === side) ?? turning[0];
}

/* UNIT_BOUNDARY_DESCRIPTION: the refusal of an Agent's key, followed by the switch that would allow it and where its owner turns that switch on. */
function withSwitch(refusal: string, on: KeySwitch | undefined): string {
  if (on === undefined) return refusal;
  return `${refusal} Its owner allows it with the switch "${on.label}" (${on.id}), in the Platform access of the platform's own connection, on the agent's Connections, or with \`dam connection scope <connection> --agent <agent> --switch-on ${on.id}\`; only the owner, signed in, turns it on.`;
}

/* UNIT_BOUNDARY_DESCRIPTION: the refusal of a call decided on the account that names one of its Agents in its input, when the request's user key is withheld from that Agent because it is a Restricted Agent. Such a call reaches the Agent through the owner's role on the account, never through a decision on the Agent, so it asks here before it acts. */
export function refuseWithheld(
  access: RequestAccess,
  permission: Permission,
  agentIds: string | readonly string[],
): void {
  const named = typeof agentIds === "string" ? [agentIds] : agentIds;
  const withheld = named.find((id) => access.withheld?.includes(id));
  if (withheld === undefined) return;
  throw denialError({
    principal: access.actor,
    permission,
    resource: { kind: "agent", id: withheld },
    reason: "restrictedSignedInOnly",
  });
}
