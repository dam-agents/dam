import type { AgentView } from "../../../types.js";

/** UNIT_BOUNDARY_DESCRIPTION: the sub-agents of an Agent among the Agents the caller sees: each whose stored parent it is. */
export function subAgentsOf(
  agentId: string,
  agents: readonly AgentView[],
): AgentView[] {
  return agents.filter((agent) => agent.parentId === agentId);
}

/** UNIT_BOUNDARY_DESCRIPTION: the parent of a sub-agent among the Agents the caller sees; null for an Agent with no parent, and for a parent the caller does not see. */
export function parentOf(
  agentId: string,
  agents: readonly AgentView[],
): AgentView | null {
  const parentId = agents.find((agent) => agent.id === agentId)?.parentId;
  if (!parentId) return null;
  return agents.find((agent) => agent.id === parentId) ?? null;
}

/** UNIT_BOUNDARY_DESCRIPTION: the Agents an agent view lists, so a user who opens an Agent or one of its sub-agents keeps the whole family in view: the parent when the open Agent is a sub-agent whose parent the caller lists, else the open Agent itself, then that one's sub-agents, in the list's order. Empty when the caller does not list the open Agent. */
export function familyOf(
  agentId: string,
  agents: readonly AgentView[],
): AgentView[] {
  const open = agents.find((agent) => agent.id === agentId);
  if (!open) return [];
  const root = parentOf(agentId, agents) ?? open;
  return [root, ...subAgentsOf(root.id, agents)];
}

export interface NestedAgent {
  agent: AgentView;
  subAgents: AgentView[];
}

/** UNIT_BOUNDARY_DESCRIPTION: a list of Agents as the sidebar shows it, one level deep: each Agent whose parent is not in the list, in the list's order, with the sub-agents in the list whose parent it is, in the list's order too. A sub-agent whose parent the list leaves out stands at the top level, and nothing nests two levels deep. */
export function nestSubAgents(agents: readonly AgentView[]): NestedAgent[] {
  const listed = new Set(agents.map((agent) => agent.id));
  const roots = new Set(
    agents
      .filter((agent) => !agent.parentId || !listed.has(agent.parentId))
      .map((agent) => agent.id),
  );
  const nested = (agent: AgentView) =>
    !!agent.parentId && roots.has(agent.parentId);
  return agents
    .filter((agent) => !nested(agent))
    .map((agent) => ({
      agent,
      subAgents: agents.filter(
        (sub) => nested(sub) && sub.parentId === agent.id,
      ),
    }));
}

/** UNIT_BOUNDARY_DESCRIPTION: what the Delete action says goes with the Agent: its workspace and sessions, and the sub-agents the viewer lists, by name. */
export function deleteDescription(
  subAgents: readonly { name: string }[],
): string {
  const names = subAgents.map((sub) => sub.name);
  if (names.length === 0)
    return "Delete the agent with its workspace and sessions. There is no going back.";
  const listed =
    names.length === 1
      ? names[0]
      : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  const which = names.length === 1 ? "its sub-agent" : "its sub-agents";
  return `Delete the agent with its workspace, its sessions and ${which} ${listed}. There is no going back.`;
}
