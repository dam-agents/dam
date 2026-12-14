import { useMemo } from "react";

import type { AgentView } from "../../../types.js";
import { useAgents } from "../api/queries.js";
import { parentOf, subAgentsOf } from "../lib/sub-agents.js";

function useSeenAgents(): readonly AgentView[] {
  const { data } = useAgents();
  return useMemo(
    () => [...(data?.list ?? []), ...(data?.shared ?? [])],
    [data],
  );
}

export function useSubAgents(agentId: string): readonly AgentView[] {
  const agents = useSeenAgents();
  return useMemo(() => subAgentsOf(agentId, agents), [agentId, agents]);
}

export function useParentAgent(agentId: string): AgentView | null {
  const agents = useSeenAgents();
  return useMemo(() => parentOf(agentId, agents), [agentId, agents]);
}

export function useIsSubAgent(agentId: string): boolean {
  const agents = useSeenAgents();
  return useMemo(
    () => agents.some((agent) => agent.id === agentId && !!agent.parentId),
    [agentId, agents],
  );
}
