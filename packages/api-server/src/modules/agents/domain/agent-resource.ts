import { accountOfUser, type AgentResource } from "api-server-api";

/**
 * UNIT_BOUNDARY_DESCRIPTION: An Agent as the access decision reads it: the
 * account it is in, the user that account belongs to, its parent and its
 * Editor List. No stored relationship makes an Agent a sub-agent yet, so
 * every Agent's parent is none: the launch records of the older sub-agent
 * tools give no Agent a role on another. An Agent with no owner on record
 * is no resource at all, and is read as not found.
 */
export function agentResource(
  agent: { id: string; owner?: string | undefined },
  editors: readonly string[],
): AgentResource | null {
  if (!agent.owner) return null;
  return {
    kind: "agent",
    id: agent.id,
    account: {
      kind: "account",
      id: accountOfUser(agent.owner),
      owner: agent.owner,
    },
    parent: null,
    editors,
  };
}
