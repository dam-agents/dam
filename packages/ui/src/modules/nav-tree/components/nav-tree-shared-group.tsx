import type { SessionView } from "api-server-api";

import { useStore } from "../../../store.js";
import type { AgentView } from "../../../types.js";
import { SidebarAgentActions } from "../../agents/components/sidebar-agent-actions.js";
import { useAutoWakeOnSidebarOpen } from "../../agents/hooks/use-auto-wake-on-sidebar-open.js";
import { holds } from "../../agents/lib/agent-permissions.js";
import { levelScope } from "../../agents/lib/sidebar-order.js";
import { useStartSession } from "../../sessions/hooks/use-start-session.js";
import { NavTreeGroupHeader } from "./nav-tree-group-header.js";
import { NavTreeSharedRows } from "./nav-tree-shared-rows.js";

interface Props {
  agent: AgentView;
  level: string | null;
  unfolded: boolean;
  onUnfoldChange: (unfolded: boolean) => void;
  stopped: string | null;
  stickyHeaderClassName: string;
  onRename: (agentId: string, session: SessionView) => void;
  onNavigate?: () => void;
}

const noReorder = () => {};

/**
 * UNIT_BOUNDARY_DESCRIPTION: one Shared Agent's group in the tree. It starts
 * folded, with no counts. Unfolding it reads the Agent's own session list
 * and wakes the Agent, as an own Agent's open "more" list does. A disabled
 * Agent, or one the person
 * may not use sessions on, cannot unfold: its name opens its chat or its
 * settings, as the Shared with me row of today's nav does, and the person who
 * may not use sessions gets no +.
 */
export function NavTreeSharedGroup({
  agent,
  level,
  unfolded: wanted,
  onUnfoldChange,
  stopped,
  stickyHeaderClassName,
  onRename,
  onNavigate,
}: Props) {
  const openAgentSettings = useStore((s) => s.openAgentSettings);
  const selectAgent = useStore((s) => s.selectAgent);
  const startSession = useStartSession();
  const usesSessions = holds(agent.access, "sessions:manage");
  const canUnfold = usesSessions && !agent.disabled;
  const unfolded = canUnfold && wanted;
  useAutoWakeOnSidebarOpen(agent, unfolded);

  const navigate = (go: () => void) => {
    go();
    onNavigate?.();
  };

  return (
    <section
      aria-label={agent.name}
      data-testid="nav-tree-group"
      data-agent-id={agent.id}
      data-shared="true"
      data-folded={unfolded ? "false" : "true"}
      className="border-t border-border pb-1 first:border-t-0"
    >
      <NavTreeGroupHeader
        agent={agent}
        orderScope={levelScope("shared", level)}
        folded={!unfolded}
        hasRows={canUnfold}
        alert={false}
        stopped={stopped}
        orderReady={false}
        stickyHeaderClassName={stickyHeaderClassName}
        onToggleFold={() => onUnfoldChange(!unfolded)}
        onOpenName={
          canUnfold
            ? undefined
            : () =>
                navigate(() =>
                  usesSessions
                    ? selectAgent(agent.id)
                    : openAgentSettings(agent.id),
                )
        }
        onNew={
          canUnfold
            ? () =>
                navigate(() => {
                  onUnfoldChange(true);
                  startSession(agent.id);
                })
            : null
        }
        onMove={noReorder}
        onStep={noReorder}
        onOpenPeople={() =>
          navigate(() => openAgentSettings(agent.id, "people"))
        }
        actions={<SidebarAgentActions agent={agent} onNavigate={onNavigate} />}
      />
      {unfolded && (
        <NavTreeSharedRows
          agent={agent}
          onRename={(session) => onRename(agent.id, session)}
          onNavigate={onNavigate}
        />
      )}
    </section>
  );
}
