import { accountOfUser } from "api-server-api";
import { createRoleOpens } from "../../apps/api-server/access/environment-opening.js";

/* UNIT_BOUNDARY_DESCRIPTION: the gate's role check over one owner's Agents, each with the given Editor List, decided by the real access decision. */
export function roleOpensFor(owner: string, editors: readonly string[] = []) {
  return createRoleOpens(async (agentId) => ({
    kind: "agent",
    id: agentId,
    account: { kind: "account", id: accountOfUser(owner), owner },
    parent: null,
    editors,
    actsAsOwner: false,
  }));
}
