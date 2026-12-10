import type { SessionView } from "api-server-api";
import { Fragment, useEffect, useState } from "react";

import { SectionLabel } from "@/components/ui/section-label";
import { cn } from "@/lib/utils";

import { useStore } from "../../../store.js";
import type { AgentView } from "../../../types.js";
import { useAgents } from "../../agents/api/queries.js";
import { CreateAgentMenu } from "../../agents/components/create-agent-menu.js";
import { useSidebarAgents } from "../../agents/hooks/use-sidebar-agents.js";
import { useSidebarOrderActions } from "../../agents/hooks/use-sidebar-order-actions.js";
import { levelScope } from "../../agents/lib/sidebar-order.js";
import { nestSubAgents } from "../../agents/lib/sub-agents.js";
import { useSessionPins } from "../../sessions/api/session-pins.js";
import { RenameSessionDialog } from "../../sessions/components/rename-session-dialog.js";
import { useStoppedAgents } from "../../spend/hooks/use-stopped-agents.js";
import { useFoldState } from "../hooks/use-fold-state.js";
import { useGroupRows } from "../hooks/use-group-rows.js";
import { useTreeRead } from "../hooks/use-tree-read.js";
import { groupAlerts } from "../lib/group-alerts.js";
import { ACTION_COLUMN, TREE_LINE } from "./nav-tree-columns.js";
import { NavTreeGroup } from "./nav-tree-group.js";
import { NavTreeGroupsSkeleton } from "./nav-tree-skeleton.js";
import { NavTreeSubAgents } from "./nav-tree-sub-agents.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: the left nav tree, shown in place of the Agents
 * and Sessions sections while the `nav-tree` Internal Feature is on: one group
 * for each Agent the person owns, in their manual order, with the groups of an
 * Agent's sub-agents one level in under its own. The tree has no agent
 * view, so it clears the one the sidebar may hold when it mounts. The rows
 * come from the attention record and the pins, which wake no Agent. The
 * Agent's own list is read only by an open "more" list, one at a time, and,
 * while the Agent is awake, by the open Session's extra row. Placeholders
 * hold the layout while the Agents and the rows load.
 */
export function NavTree({
  stickyHeaderClassName,
  onNavigate,
}: {
  stickyHeaderClassName: string;
  onNavigate?: () => void;
}) {
  const { agents } = useSidebarAgents();
  const agentsLoading = useAgents().isPending;
  const read = useTreeRead();
  const orderActions = useSidebarOrderActions();
  const { pins } = useSessionPins();
  const stopped = useStoppedAgents();
  const fold = useFoldState();
  const groups = useGroupRows(agents, pins);
  const setSidebarAgent = useStore((s) => s.setSidebarAgent);
  const [renaming, setRenaming] = useState<{
    agentId: string;
    session: SessionView;
  } | null>(null);
  const [moreOpen, setMoreOpen] = useState<string | null>(null);

  useEffect(() => {
    setSidebarAgent(null);
  }, [setSidebarAgent]);

  const nested = nestSubAgents(agents);
  const topIds = nested.map(({ agent }) => agent.id);

  const group = (
    agent: AgentView,
    level: string | null,
    levelIds: readonly string[],
  ) => {
    const rows = groups.get(agent.id);
    if (!rows) return null;
    return (
      <NavTreeGroup
        key={agent.id}
        agent={agent}
        orderScope={levelScope("own", level)}
        rows={rows}
        read={read}
        alerts={groupAlerts(rows)}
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
        onMove={(id, drop) => orderActions.moveAgent(levelIds, id, drop)}
        onStep={(id, step) => orderActions.stepAgent(levelIds, id, step)}
        onRename={(agentId, session) => setRenaming({ agentId, session })}
        onNavigate={onNavigate}
      />
    );
  };

  return (
    <nav
      aria-label="Agents and sessions"
      aria-busy={agentsLoading || read.state === "loading"}
      data-testid="nav-tree"
    >
      <div className={cn(TREE_LINE, "mb-1 pt-3 pb-1")}>
        <SectionLabel>Agents</SectionLabel>
        <span className="flex-1" />
        <span className={ACTION_COLUMN}>
          <CreateAgentMenu onChoose={onNavigate} />
        </span>
      </div>
      {agentsLoading && <NavTreeGroupsSkeleton />}
      {nested.map(({ agent, subAgents }) => (
        <Fragment key={agent.id}>
          {group(agent, null, topIds)}
          <NavTreeSubAgents parent={agent}>
            {subAgents.map((sub) =>
              group(
                sub,
                agent.id,
                subAgents.map(({ id }) => id),
              ),
            )}
          </NavTreeSubAgents>
        </Fragment>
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
