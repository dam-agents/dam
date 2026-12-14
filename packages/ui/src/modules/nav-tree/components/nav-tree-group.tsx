import type { SessionView } from "api-server-api";
import { match } from "ts-pattern";

import { useStore } from "../../../store.js";
import type { AgentView } from "../../../types.js";
import { SidebarAgentActions } from "../../agents/components/sidebar-agent-actions.js";
import { useAutoWakeOnSidebarOpen } from "../../agents/hooks/use-auto-wake-on-sidebar-open.js";
import type { OrderDrop } from "../../agents/lib/sidebar-order.js";
import { useSessionPinActions } from "../../sessions/api/session-pins.js";
import { useOpenSession } from "../../sessions/hooks/use-open-session.js";
import { useStartSession } from "../../sessions/hooks/use-start-session.js";
import type { FoldState } from "../hooks/use-fold-state.js";
import type { TreeRead } from "../hooks/use-tree-read.js";
import {
  type GroupAlerts,
  groupSummary,
  hasUnreadOrFailed,
  rowCountsAsAlert,
} from "../lib/group-alerts.js";
import type { GroupRows, TreeRow } from "../lib/group-rows.js";
import { NavTreeDivider } from "./nav-tree-divider.js";
import { NavTreeFailedLine } from "./nav-tree-failed-line.js";
import { NavTreeGroupHeader } from "./nav-tree-group-header.js";
import { NavTreeLine } from "./nav-tree-line.js";
import { NavTreeMore } from "./nav-tree-more.js";
import { NavTreePinnedRows } from "./nav-tree-pinned-rows.js";
import { NavTreeRow } from "./nav-tree-row.js";
import { NavTreeRowsSkeleton } from "./nav-tree-skeleton.js";

interface Props {
  agent: AgentView;
  orderScope: string;
  rows: GroupRows;
  read: TreeRead;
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
 * While the tree reads its rows, placeholders hold their place; when the read
 * failed, a line says so in place of the rows it could not read, and retries.
 */
export function NavTreeGroup({
  agent,
  orderScope,
  rows,
  read,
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
      alert={rowCountsAsAlert(row)}
      onOpen={() => openRow(row)}
      onTogglePin={() => togglePin(row)}
      onRename={(session) => onRename(agent.id, session)}
    />
  );

  const readNote = match(read)
    .with({ state: "loading" }, () => ({
      unfolded: <NavTreeRowsSkeleton />,
      folded: null,
    }))
    .with({ state: "failed" }, ({ retrying, retry }) => {
      const line = (
        <NavTreeFailedLine
          retrying={retrying}
          onRetry={retry}
          testId="nav-tree-failed"
        />
      );
      return { unfolded: line, folded: line };
    })
    .with({ state: "ready" }, () => ({ unfolded: null, folded: null }))
    .exhaustive();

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
        orderScope={orderScope}
        folded={folded}
        hasRows={hasRows}
        alert={folded && hasUnreadOrFailed(alerts)}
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
        (readNote.folded ?? (
          <NavTreeLine
            onClick={unfold}
            aria-label={`Unfold ${agent.name}: ${groupSummary(alerts)}`}
            data-testid="nav-tree-folded-summary"
          >
            <span className="min-w-0 truncate">{groupSummary(alerts)}</span>
          </NavTreeLine>
        ))
      ) : (
        <>
          {pinned.length > 0 && (
            <NavTreePinnedRows
              agentId={agent.id}
              rows={pinned}
              renderRow={renderRow}
            />
          )}
          {pinned.length > 0 && recent.length > 0 && <NavTreeDivider />}
          {recent.length > 0 && (
            <div className="flex flex-col gap-px" data-testid="nav-tree-recent">
              {recent.map(renderRow)}
            </div>
          )}
          {readNote.unfolded}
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
