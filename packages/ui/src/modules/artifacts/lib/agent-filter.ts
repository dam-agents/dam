import type { LibraryArtifact } from "api-server-api";

interface FilterAgent {
  id: string;
  name: string;
}

export interface AgentFilterGroup {
  label: "My agents" | "Shared with me";
  agents: readonly FilterAgent[];
}

/* UNIT_BOUNDARY_DESCRIPTION: the agents the Artifacts page filters by: those that published something listed, the person's own apart from the ones shared with them, as the left nav groups them. A group with no such agent is left out. */
export function agentFilterGroups(
  artifacts: readonly Pick<LibraryArtifact, "agentId">[],
  own: readonly FilterAgent[],
  shared: readonly FilterAgent[],
): AgentFilterGroup[] {
  const publishers = new Set(artifacts.map((a) => a.agentId));
  const listed = (agents: readonly FilterAgent[]) =>
    agents
      .filter((a) => publishers.has(a.id))
      .map(({ id, name }) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  const groups: AgentFilterGroup[] = [
    { label: "My agents", agents: listed(own) },
    { label: "Shared with me", agents: listed(shared) },
  ];
  return groups.filter((group) => group.agents.length > 0);
}
