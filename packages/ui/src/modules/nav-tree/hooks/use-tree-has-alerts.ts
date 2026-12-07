import { useSidebarAgents } from "../../agents/hooks/use-sidebar-agents.js";
import { useSessionPins } from "../../sessions/api/session-pins.js";
import { groupAlerts, groupBadge } from "../lib/group-alerts.js";
import { useGroupRows } from "./use-group-rows.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: whether any Agent the person owns would carry a
 * count on its badge if it were folded, that is, has an unread or failed
 * Session by the same rule as a folded group. The collapsed sidebar's Agents
 * flyout shows its dot from it. Shared Agents never count.
 */
export function useTreeHasAlerts(): boolean {
  const { agents } = useSidebarAgents();
  const { pins } = useSessionPins();
  const groups = useGroupRows(agents, pins);
  return [...groups.values()].some(
    (rows) => groupBadge(groupAlerts(rows))?.kind === "count",
  );
}
