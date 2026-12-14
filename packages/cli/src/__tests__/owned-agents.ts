import {
  type Agent,
  type AgentsService,
  type AgentWithAccess,
  ROLES,
} from "api-server-api";

const OWNER: AgentWithAccess["access"] = {
  role: "owner",
  editors: [],
  permissions: [...ROLES.owner],
};

function owned(agent: Agent): AgentWithAccess {
  return { agent, access: OWNER, parentId: null };
}

export function ownedAgents(
  agents: Partial<AgentsService>,
): Partial<AgentsService> {
  return {
    ...agents,
    isOwned: async (id) => (await agents.get?.(id)) !== null,
    accessToNewAgent: async () => OWNER,
    listWithAccess:
      agents.listWithAccess ??
      (async () => ((await agents.list?.()) ?? []).map(owned)),
    getWithAccess: async (id) => {
      const agent = await agents.get?.(id);
      return agent ? owned(agent) : null;
    },
  };
}
