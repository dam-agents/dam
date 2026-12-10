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
