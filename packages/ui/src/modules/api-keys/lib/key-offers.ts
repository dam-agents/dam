import {
  grants,
  KEY_PERMISSIONS,
  type Permission,
  ROLES,
} from "api-server-api";

/* UNIT_BOUNDARY_DESCRIPTION: what the form offers for each list of a key, the same ceilings the server checks when it makes one: a person's key any permission a key may hold; a key made for an Agent, on that Agent, what the `agent` role includes, and on its sub-agents what the `parentAgent` role includes. A box the server would refuse is never shown. */
export const KEY_OFFERS: Readonly<{
  user: readonly Permission[];
  itself: readonly Permission[];
  subAgents: readonly Permission[];
}> = {
  user: KEY_PERMISSIONS,
  itself: KEY_PERMISSIONS.filter((p) => grants(ROLES.agent, p)),
  subAgents: KEY_PERMISSIONS.filter((p) => grants(ROLES.parentAgent, p)),
};
