import {
  accountOfUser,
  type AgentResource,
  type Resource,
} from "api-server-api";

/* UNIT_BOUNDARY_DESCRIPTION: who an Agent is shared with, as stored: its Editor List, and whether it acts as its owner on this install, which makes that list count for nothing. */
export interface AgentSharing {
  editors: readonly string[];
  actsAsOwner: boolean;
}

/* UNIT_BOUNDARY_DESCRIPTION: what the stored parent relationship names as an Agent's parent, as read for one decision: its id, the user its account belongs to, its Editor List, and whether it acts as its owner. */
export interface ParentFacts extends AgentSharing {
  id: string;
  owner?: string | undefined;
  restricted?: boolean | undefined;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: An Agent as the access decision reads it: the
 * account it is in, the user that account belongs to, its parent and its
 * editors. This is the one place a stored parent becomes the `parent` the
 * decision grants `parentAgent` on, so it is also where the parent is
 * checked: it counts only when it exists and is in the same account as the
 * Agent. A row that names an Agent of another account, or one that is gone,
 * makes nobody a parent. An editor of the parent is an editor of its
 * sub-agents, so a sub-agent's editors are its own and its parent's. A
 * parent that acts as its owner has no editors who count, so it passes none
 * down. An Agent with no owner on record is no resource at all, and is read
 * as not found. An Environment's parent is the Agent it belongs to. The
 * launch records of the older sub-agent tools are not read here and grant no
 * Agent a role on another.
 */
export function agentResource(
  agent: {
    id: string;
    owner?: string | undefined;
    restricted?: boolean | undefined;
  },
  sharing: AgentSharing,
  parent: ParentFacts | null,
): AgentResource | null {
  if (!agent.owner) return null;
  const counts =
    parent !== null && parent.owner === agent.owner && parent.id !== agent.id
      ? parent
      : null;
  return {
    kind: "agent",
    id: agent.id,
    account: {
      kind: "account",
      id: accountOfUser(agent.owner),
      owner: agent.owner,
    },
    parent: counts?.id ?? null,
    editors:
      counts === null || counts.actsAsOwner
        ? sharing.editors
        : [...new Set([...sharing.editors, ...counts.editors])],
    actsAsOwner: sharing.actsAsOwner,
    restricted: agent.restricted === true,
  };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: What holds an Agent, as the access decision
 * reads it: its parent, when it has one that counts, else its account.
 * Renaming and deleting an Agent are decided there, never on the Agent, so a
 * viewer is shown those controls by this answer. A parent holds no parent of
 * its own, since sub-agents are one level deep.
 */
export function holderOf(
  agent: AgentResource,
  parent: ParentFacts | null,
): Resource {
  if (agent.parent === null || parent?.id !== agent.parent)
    return agent.account;
  return {
    kind: "agent",
    id: parent.id,
    account: agent.account,
    parent: null,
    editors: parent.editors,
    actsAsOwner: parent.actsAsOwner,
    restricted: parent.restricted === true,
  };
}
