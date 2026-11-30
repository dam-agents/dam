import { AddComment } from "@carbon/icons-react";

import { Tooltip } from "@/components/ui/tooltip";

import type { AgentView } from "../../../types.js";
import { AgentActionsMenu } from "./agent-actions-menu.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The hover actions of an agent row in the
 * sidebar, an own Agent's or a Shared Agent's: New session, for a viewer who
 * may start one, and the Agent actions ⋮, which holds every other action
 * the viewer may take on the Agent, Agent settings included.
 */
export function SidebarAgentActions({
  agent,
  onNewSession,
  onNavigate,
}: {
  agent: AgentView;
  /** UNIT_BOUNDARY_DESCRIPTION: absent for a viewer who may not start a session on the Agent, whose row shows the menu alone. */
  onNewSession?: () => void;
  onNavigate?: () => void;
}) {
  return (
    <>
      {onNewSession && (
        <Tooltip content="New session" side="bottom">
          <button
            type="button"
            aria-label="New session"
            onClick={onNewSession}
            className="flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
          >
            <AddComment size={14} />
          </button>
        </Tooltip>
      )}
      <AgentActionsMenu agent={agent} dense onNavigate={onNavigate} />
    </>
  );
}
