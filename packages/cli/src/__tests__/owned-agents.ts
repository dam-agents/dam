import type { Agent, AgentsService, AgentWithAccess } from "api-server-api";

function owned(agent: Agent): AgentWithAccess {
  return {
    agent,
    access: { role: "owner", editors: [] },
  };
}

export function ownedAgents(
  agents: Partial<AgentsService>,
): Partial<AgentsService> {
  return {
    ...agents,
    isOwned: async (id) => (await agents.get?.(id)) !== null,
    listWithAccess: async () => ((await agents.list?.()) ?? []).map(owned),
    getWithAccess: async (id) => {
      const agent = await agents.get?.(id);
      return agent ? owned(agent) : null;
    },
  };
}
