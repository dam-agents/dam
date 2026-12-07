import type { SessionPin, SessionView } from "api-server-api";

import { useStore } from "../../../store.js";
import type { AgentView } from "../../../types.js";
import { SidebarAgentActions } from "../../agents/components/sidebar-agent-actions.js";
import type { OrderDrop } from "../../agents/lib/sidebar-order.js";
import { useSessionPinActions } from "../../sessions/api/session-pins.js";
import { useOpenSession } from "../../sessions/hooks/use-open-session.js";
import { useStartSession } from "../../sessions/hooks/use-start-session.js";
import type { FoldState } from "../hooks/use-fold-state.js";
import { type TreeRow, useGroupRows } from "../hooks/use-group-rows.js";
import { NavTreeGroupHeader } from "./nav-tree-group-header.js";
import { NavTreeRow } from "./nav-tree-row.js";

interface Props {
  agent: AgentView;
  pins: readonly SessionPin[];
  fold: FoldState;
  stopped: string | null;
  orderReady: boolean;
  stickyHeaderClassName: string;
  onMove: (agentId: string, drop: OrderDrop) => void;
  onStep: (agentId: string, step: -1 | 1) => void;
  onRename: (agentId: string, session: SessionView) => void;
  onNavigate?: () => void;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: one Agent's group in the tree: its header, then,
 * unless folded, its pinned Sessions. Starting a new session or pinning one
 * unfolds the group, so what the person just did stays in sight.
 */
export function NavTreeGroup({
  agent,
  pins,
  fold,
  stopped,
  orderReady,
  stickyHeaderClassName,
  onMove,
  onStep,
  onRename,
  onNavigate,
}: Props) {
  const { pinned } = useGroupRows(agent, pins);
  const openAgentSettings = useStore((s) => s.openAgentSettings);
  const startSession = useStartSession();
  const openSession = useOpenSession();
  const pinActions = useSessionPinActions();
  const hasRows = pinned.length > 0;
  const folded = hasRows && fold.isFolded(agent.id);

  const navigate = (go: () => void) => {
    go();
    onNavigate?.();
  };
  const togglePin = (row: TreeRow) => {
    const key = { agentId: row.agentId, sessionId: row.sessionId };
    if (row.pinned) {
      pinActions.unpin(key);
      return;
    }
    pinActions.pin(key, row.item);
    fold.setFolded(agent.id, false);
  };

  return (
    <section
      aria-label={agent.name}
      data-testid="nav-tree-group"
      data-agent-id={agent.id}
      data-folded={folded ? "true" : "false"}
      className="border-t border-border pb-1 first:border-t-0"
    >
      <NavTreeGroupHeader
        agent={agent}
        folded={folded}
        hasRows={hasRows}
        stopped={stopped}
        orderReady={orderReady}
        stickyHeaderClassName={stickyHeaderClassName}
        onToggleFold={() => fold.setFolded(agent.id, !folded)}
        onNew={() =>
          navigate(() => {
            fold.setFolded(agent.id, false);
            startSession(agent.id);
          })
        }
        onMove={onMove}
        onStep={onStep}
        onOpenPeople={() =>
          navigate(() => openAgentSettings(agent.id, "people"))
        }
        actions={<SidebarAgentActions agent={agent} onNavigate={onNavigate} />}
      />
      {!folded && hasRows && (
        <div className="flex flex-col gap-px" data-testid="nav-tree-pinned">
          {pinned.map((row) => (
            <NavTreeRow
              key={row.sessionId}
              row={row}
              onOpen={() =>
                navigate(() =>
                  openSession(row.agentId, row.sessionId, row.item?.mode),
                )
              }
              onTogglePin={() => togglePin(row)}
              onRename={(session) => onRename(agent.id, session)}
            />
          ))}
        </div>
      )}
    </section>
  );
}
