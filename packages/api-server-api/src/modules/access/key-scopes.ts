import { grants, PERMISSIONS, type Permission } from "./permissions.js";
import type { AgentKeyScopes } from "./principals.js";
import { ROLES } from "./roles.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: Which scopes an API key may be made with. No key
 * names a permission only a person signed in uses. An Agent's key names, in
 * each of its two lists, only what its role there could ever include: `agent`
 * for the list on itself, `parentAgent` for the list on its sub-agents. A
 * scope outside its ceiling would never be answered, so a key that names one
 * is refused when it is made, with the first scope that is out of place.
 */
export type KeyScopeRefusal =
  | { reason: "signedInOnly"; permission: Permission }
  | { reason: "agentNeverHolds"; permission: Permission };

function signedInOnly(scopes: readonly Permission[]): KeyScopeRefusal | null {
  const found = scopes.find((p) => PERMISSIONS[p].signedInOnly === true);
  return found === undefined
    ? null
    : { reason: "signedInOnly", permission: found };
}

export function refuseUserKeyScopes(
  scopes: readonly Permission[],
): KeyScopeRefusal | null {
  return signedInOnly(scopes);
}

export function refuseAgentKeyScopes(
  scopes: AgentKeyScopes,
): KeyScopeRefusal | null {
  const refused = signedInOnly(scopes.itself) ?? signedInOnly(scopes.subAgents);
  if (refused !== null) return refused;
  const outside =
    scopes.itself.find((p) => !grants(ROLES.agent, p)) ??
    scopes.subAgents.find((p) => !grants(ROLES.parentAgent, p));
  return outside === undefined
    ? null
    : { reason: "agentNeverHolds", permission: outside };
}

/* UNIT_BOUNDARY_DESCRIPTION: what a person reads when a key is refused for its scopes. */
export function keyScopeRefusalMessage(refusal: KeyScopeRefusal): string {
  return refusal.reason === "signedInOnly"
    ? `Only a person signed in may use "${refusal.permission}"`
    : `An agent may never hold "${refusal.permission}"`;
}
