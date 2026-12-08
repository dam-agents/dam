import { useMemo } from "react";
import { match } from "ts-pattern";

import type { AgentView } from "../../../types.js";
import { useAppConnections } from "../../connections/api/queries.js";
import {
  accessSummary,
  type AccessTone,
} from "../../connections/lib/grant-tool-access.js";
import { excludeProviderConnections } from "../../sandboxes/lib/provider-connections.js";
import { useSatellites } from "../../satellites/api/queries.js";
import { useAgentConnections } from "../api/queries.js";

export type ToolReach = "reads" | "asks" | "writes";

export interface SharedToolAccess {
  name: string;
  reach: ToolReach;
}

function reachOfTone(tone: AccessTone): ToolReach {
  return match(tone)
    .with("quiet", () => "reads" as const)
    .with("asks", () => "asks" as const)
    .with("writes", () => "writes" as const)
    .exhaustive();
}

// UNIT_BOUNDARY_DESCRIPTION: the Agent's MCP connections that say what their tools let it do, with how far each reaches, so a sharing warning can say what the people it is shared with can do through them. It reads this Agent's own grant of each connection. Null while the connections or the grants load.
export function useAgentToolAccess(
  agent: AgentView | null,
): readonly SharedToolAccess[] | null {
  const connections = useAppConnections({ enabled: agent !== null }).data;
  const grants = useAgentConnections(agent ? agent.id : null).data;
  return useMemo(() => {
    if (!agent || !connections || !grants) return null;
    const byId = new Map(connections.map((c) => [c.id, c]));
    return grants.connections.flatMap(({ connectionId, toolAccess }) => {
      const connection = byId.get(connectionId);
      if (!connection || !toolAccess) return [];
      const tools = connection.toolAccess?.tools ?? null;
      const { tone } = accessSummary(toolAccess, tools);
      return [{ name: connection.name, reach: reachOfTone(tone) }];
    });
  }, [agent, connections, grants]);
}

export function useAgentSharedAccess(
  agent: AgentView | null,
): readonly string[] | null {
  const connections = useAppConnections({ enabled: agent !== null }).data;
  const satellites = useSatellites().data;
  return useMemo(() => {
    if (!agent || !connections || !satellites) return null;
    const granted = new Set(agent.grantedConnectionIds);
    return [
      ...excludeProviderConnections(
        connections.filter((c) => granted.has(c.id)),
      ).map((c) => c.name),
      ...satellites
        .filter((s) => s.grantedAgentIds.includes(agent.id))
        .map((s) => s.name),
    ];
  }, [agent, connections, satellites]);
}
