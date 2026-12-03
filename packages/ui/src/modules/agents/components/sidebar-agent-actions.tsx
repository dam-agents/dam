import type { AgentView } from "../../../types.js";
import { AgentActionsMenu } from "./agent-actions-menu.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The hover action of an agent row in the
 * sidebar, an own Agent's or a Shared Agent's: the Agent actions ⋮, which
 * holds every action the viewer may take on the Agent, Agent settings
 * included. A click on the row itself starts a new session.
 */
export function SidebarAgentActions({
  agent,
  onNavigate,
}: {
  agent: AgentView;
  onNavigate?: () => void;
}) {
  return <AgentActionsMenu agent={agent} dense onNavigate={onNavigate} />;
}
