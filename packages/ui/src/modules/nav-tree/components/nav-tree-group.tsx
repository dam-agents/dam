import type { SessionView } from "api-server-api";

import { useStore } from "../../../store.js";
import type { AgentView } from "../../../types.js";
import { SidebarAgentActions } from "../../agents/components/sidebar-agent-actions.js";
import { useAutoWakeOnSidebarOpen } from "../../agents/hooks/use-auto-wake-on-sidebar-open.js";
import type { OrderDrop } from "../../agents/lib/sidebar-order.js";
import { useSessionPinActions } from "../../sessions/api/session-pins.js";
import { useOpenSession } from "../../sessions/hooks/use-open-session.js";
import { useStartSession } from "../../sessions/hooks/use-start-session.js";
import type { FoldState } from "../hooks/use-fold-state.js";
import {
  type GroupAlerts,
  groupBadge,
  groupSummary,
} from "../lib/group-alerts.js";
import type { GroupRows, TreeRow } from "../lib/group-rows.js";
import { NavTreeGroupHeader } from "./nav-tree-group-header.js";
import { NavTreeLine } from "./nav-tree-line.js";
import { NavTreeMore } from "./nav-tree-more.js";
import { NavTreePinnedRows } from "./nav-tree-pinned-rows.js";
import { NavTreeRow } from "./nav-tree-row.js";

interface Props {
  agent: AgentView;
  rows: GroupRows;
  alerts: GroupAlerts;
  fold: FoldState;
  stopped: string | null;
  orderReady: boolean;
  stickyHeaderClassName: string;
  moreOpen: boolean;
  onMoreOpenChange: (open: boolean) => void;
  onMove: (agentId: string, drop: OrderDrop) => void;
  onStep: (agentId: string, step: -1 | 1) => void;
  onRename: (agentId: string, session: SessionView) => void;
  onNavigate?: () => void;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: one Agent's group in the tree: its header, then,
 * unless folded, its pinned Sessions, a divider, its recent Sessions and the
 * "N more" line. Folded, one line under the header sums up what the rows
 * would say, and a click on it unfolds the group. Starting a new session or
 * pinning one unfolds the group, so what the person just did stays in sight.
 * Opening the "more" list wakes the Agent, as opening its agent view does.
 */
export function NavTreeGroup({
  agent,
  rows,
  alerts,
  fold,
  stopped,
  orderReady,
  stickyHeaderClassName,
  moreOpen,
  onMoreOpenChange,
  onMove,
  onStep,
  onRename,
  onNavigate,
}: Props) {
  const { pinned, recent, more } = rows;
  const openAgentSettings = useStore((s) => s.openAgentSettings);
  const startSession = useStartSession();
  const openSession = useOpenSession();
  const pinActions = useSessionPinActions();
  const hasRows = pinned.length + recent.length > 0;
  const folded = hasRows && fold.isFolded(agent.id);
  const unfold = () => fold.setFolded(agent.id, false);
  useAutoWakeOnSidebarOpen(agent, moreOpen);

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
    unfold();
  };
  const openRow = (row: TreeRow) =>
    navigate(() => openSession(row.agentId, row.sessionId, row.item?.mode));
  const renderRow = (row: TreeRow) => (
    <NavTreeRow
      key={row.sessionId}
      row={row}
      onOpen={() => openRow(row)}
      onTogglePin={() => togglePin(row)}
      onRename={(session) => onRename(agent.id, session)}
    />
  );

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
        badge={folded ? groupBadge(alerts) : null}
        stopped={stopped}
        orderReady={orderReady}
        stickyHeaderClassName={stickyHeaderClassName}
        onToggleFold={() => fold.setFolded(agent.id, !folded)}
        onNew={() =>
          navigate(() => {
            unfold();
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
      {folded ? (
        <NavTreeLine
          onClick={unfold}
          aria-label={`Unfold ${agent.name}: ${groupSummary(alerts)}`}
          data-testid="nav-tree-folded-summary"
        >
          <span className="min-w-0 truncate">{groupSummary(alerts)}</span>
        </NavTreeLine>
      ) : (
        <>
          {pinned.length > 0 && (
            <NavTreePinnedRows
              agentId={agent.id}
              rows={pinned}
              renderRow={renderRow}
            />
          )}
          {pinned.length > 0 && recent.length > 0 && (
            <div
              aria-hidden
              data-testid="nav-tree-divider"
              className="my-1.5 mr-3 ml-[35px] h-px bg-border"
            />
          )}
          {recent.length > 0 && (
            <div className="flex flex-col gap-px" data-testid="nav-tree-recent">
              {recent.map(renderRow)}
            </div>
          )}
          {more && (
            <NavTreeMore
              agent={agent}
              more={more}
              rows={rows}
              open={moreOpen}
              onOpenChange={onMoreOpenChange}
              onOpenRow={openRow}
              onTogglePin={togglePin}
              onRename={(session) => onRename(agent.id, session)}
            />
          )}
        </>
      )}
    </section>
  );
}
