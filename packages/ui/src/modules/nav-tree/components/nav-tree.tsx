import type { SessionView } from "api-server-api";
import { useEffect, useMemo, useState } from "react";

import { SectionLabel } from "@/components/ui/section-label";
import { cn } from "@/lib/utils";

import { useStore } from "../../../store.js";
import { CreateAgentMenu } from "../../agents/components/create-agent-menu.js";
import { useSidebarAgents } from "../../agents/hooks/use-sidebar-agents.js";
import { useSidebarOrderActions } from "../../agents/hooks/use-sidebar-order-actions.js";
import { useSessionPins } from "../../sessions/api/session-pins.js";
import { RenameSessionDialog } from "../../sessions/components/rename-session-dialog.js";
import { useStoppedAgents } from "../../spend/hooks/use-stopped-agents.js";
import { useFoldState } from "../hooks/use-fold-state.js";
import { useGroupRows } from "../hooks/use-group-rows.js";
import { groupAlerts, treeTotal } from "../lib/group-alerts.js";
import { ACTION_COLUMN, TREE_LINE } from "./nav-tree-columns.js";
import { NavTreeGroup } from "./nav-tree-group.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: the left nav tree, shown in place of the Agents
 * and Sessions sections while the `nav-tree` Internal Feature is on: one group
 * for each Agent the person owns, in their manual order. The tree has no agent
 * view, so it clears the one the sidebar may hold when it mounts. Every row
 * comes from the attention record and the pins, so the tree wakes no Agent;
 * only an open "more" list reads the Agent's own list, and one is open at a
 * time. The section label carries the total of pinned and unread Sessions.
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
  const groups = useGroupRows(agents, pins);
  const alerts = useMemo(
    () =>
      new Map(
        [...groups].map(([agentId, rows]) => [agentId, groupAlerts(rows)]),
      ),
    [groups],
  );
  const total = treeTotal([...alerts.values()]);
  const setSidebarAgent = useStore((s) => s.setSidebarAgent);
  const [renaming, setRenaming] = useState<{
    agentId: string;
    session: SessionView;
  } | null>(null);
  const [moreOpen, setMoreOpen] = useState<string | null>(null);

  useEffect(() => {
    setSidebarAgent(null);
  }, [setSidebarAgent]);

  const agentIds = agents.map((agent) => agent.id);

  return (
    <nav aria-label="Agents and sessions" data-testid="nav-tree">
      <div className={cn(TREE_LINE, "mb-1 pt-3 pb-1")}>
        <SectionLabel>Agents</SectionLabel>
        <span className="flex min-w-0 flex-1 justify-end">
          {total && (
            <span
              data-testid="nav-tree-total"
              className="truncate font-mono text-xs text-muted-foreground"
            >
              {total}
            </span>
          )}
        </span>
        <span className={ACTION_COLUMN}>
          <CreateAgentMenu onChoose={onNavigate} />
        </span>
      </div>
      {agents.map((agent) => {
        const rows = groups.get(agent.id);
        const groupAlert = alerts.get(agent.id);
        if (!rows || !groupAlert) return null;
        return (
          <NavTreeGroup
            key={agent.id}
            agent={agent}
            rows={rows}
            alerts={groupAlert}
            fold={fold}
            stopped={stopped.get(agent.id) ?? null}
            orderReady={orderActions.ready}
            stickyHeaderClassName={stickyHeaderClassName}
            moreOpen={moreOpen === agent.id}
            onMoreOpenChange={(open) =>
              setMoreOpen((current) =>
                open ? agent.id : current === agent.id ? null : current,
              )
            }
            onMove={(id, drop) => orderActions.moveAgent(agentIds, id, drop)}
            onStep={(id, step) => orderActions.stepAgent(agentIds, id, step)}
            onRename={(agentId, session) => setRenaming({ agentId, session })}
            onNavigate={onNavigate}
          />
        );
      })}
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
