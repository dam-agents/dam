import type { SessionView } from "api-server-api";
import { useEffect, useState } from "react";

import { SectionLabel } from "@/components/ui/section-label";

import { useStore } from "../../../store.js";
import { CreateAgentMenu } from "../../agents/components/create-agent-menu.js";
import { useSidebarAgents } from "../../agents/hooks/use-sidebar-agents.js";
import { useSidebarOrderActions } from "../../agents/hooks/use-sidebar-order-actions.js";
import { useSessionPins } from "../../sessions/api/session-pins.js";
import { RenameSessionDialog } from "../../sessions/components/rename-session-dialog.js";
import { useStoppedAgents } from "../../spend/hooks/use-stopped-agents.js";
import { useFoldState } from "../hooks/use-fold-state.js";
import { NavTreeGroup } from "./nav-tree-group.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: the left nav tree, shown in place of the Agents
 * and Sessions sections while the `nav-tree` Internal Feature is on: one group
 * for each Agent the person owns, in their manual order. The tree has no agent
 * view, so it clears the one the sidebar may hold when it mounts. Every row
 * comes from the attention record and the pins, so the tree wakes no Agent.
 */
export function NavTree({
  stickyHeaderClassName,
  onNavigate,
}: {
  stickyHeaderClassName: string;
  onNavigate?: () => void;
}) {
  const { agents } = useSidebarAgents();
  const orderActions = useSidebarOrderActions();
  const { pins } = useSessionPins();
  const stopped = useStoppedAgents();
  const fold = useFoldState();
  const setSidebarAgent = useStore((s) => s.setSidebarAgent);
  const [renaming, setRenaming] = useState<{
    agentId: string;
    session: SessionView;
  } | null>(null);

  useEffect(() => {
    setSidebarAgent(null);
  }, [setSidebarAgent]);

  const agentIds = agents.map((agent) => agent.id);

  return (
    <nav aria-label="Agents and sessions" data-testid="nav-tree">
      <div className="mb-1 flex items-center justify-between pt-3 pr-1 pb-1 pl-3">
        <SectionLabel>Agents</SectionLabel>
        <CreateAgentMenu onChoose={onNavigate} />
      </div>
      {agents.map((agent) => (
        <NavTreeGroup
          key={agent.id}
          agent={agent}
          pins={pins}
          fold={fold}
          stopped={stopped.get(agent.id) ?? null}
          orderReady={orderActions.ready}
          stickyHeaderClassName={stickyHeaderClassName}
          onMove={(id, drop) => orderActions.moveAgent(agentIds, id, drop)}
          onStep={(id, step) => orderActions.stepAgent(agentIds, id, step)}
          onRename={(agentId, session) => setRenaming({ agentId, session })}
          onNavigate={onNavigate}
        />
      ))}
      {renaming && (
        <RenameSessionDialog
          agentId={renaming.agentId}
          session={renaming.session}
          onClose={() => setRenaming(null)}
        />
      )}
    </nav>
  );
}
