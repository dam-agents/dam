import type { SessionView } from "api-server-api";
import { useState } from "react";

import { Spinner } from "@/components/ui/spinner";

import { getUser } from "../../../auth.js";
import { useStore } from "../../../store.js";
import type { AgentView } from "../../../types.js";
import {
  useSessionPinActions,
  useSessionPins,
} from "../../sessions/api/session-pins.js";
import { SessionListSkeleton } from "../../sessions/components/session-list-skeleton.js";
import { useAgentSessionList } from "../../sessions/hooks/use-agent-session-list.js";
import { useOpenSession } from "../../sessions/hooks/use-open-session.js";
import { shownSessionId } from "../../sessions/lib/shown-session.js";
import type { TreeRow } from "../lib/group-rows.js";
import { sharedGroupRows } from "../lib/shared-group-rows.js";
import { NavTreeLine } from "./nav-tree-line.js";
import { NavTreeMore } from "./nav-tree-more.js";
import { NavTreePinnedRows } from "./nav-tree-pinned-rows.js";
import { NavTreeRow } from "./nav-tree-row.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: the rows of an unfolded Shared Agent's group. It
 * mounts the Agent's own session list, so it shows that list's loading and
 * failed states in place of the rows. Then the viewer's pinned rows, which
 * the viewer reorders as on an own Agent, since an Agent Editor who may use
 * sessions may also order their pins, a divider, the viewer's recent rows, and a "More" line with no counts, since
 * an Agent Editor has no unread state to count. The line opens the "more"
 * list, which reads the list this group already loaded, so it wakes nothing
 * more.
 */
export function NavTreeSharedRows({
  agent,
  onRename,
  onNavigate,
}: {
  agent: AgentView;
  onRename: (session: SessionView) => void;
  onNavigate?: () => void;
}) {
  const agentId = agent.id;
  const list = useAgentSessionList(agentId);
  const [moreOpen, setMoreOpen] = useState(false);
  const { pins } = useSessionPins();
  const pinActions = useSessionPinActions();
  const openSession = useOpenSession();
  const openSessionId = useStore((s) =>
    s.view === "chat" && s.selectedAgent === agentId ? shownSessionId(s) : null,
  );

  if (list.loading && !list.failed) return <SessionListSkeleton />;
  if (list.failed)
    return (
      <NavTreeLine
        onClick={() => void list.retry()}
        disabled={list.retrying}
        data-testid="nav-tree-shared-failed"
      >
        Couldn't load sessions. Retry
        {list.retrying && <Spinner />}
      </NavTreeLine>
    );

  const { pinned, recent } = sharedGroupRows({
    agentId,
    sessions: list.sessions,
    working: (session) => list.rowState(session).working,
    pins,
    viewerSub: getUser()?.profile.sub ?? "",
    openSessionId,
  });
  const togglePin = (row: TreeRow) => {
    const key = { agentId, sessionId: row.sessionId };
    if (row.pinned) pinActions.unpin(key);
    else pinActions.pin(key, null);
  };
  const openRow = (row: TreeRow) => {
    openSession(agentId, row.sessionId, row.item?.mode);
    onNavigate?.();
  };
  const renderRow = (row: TreeRow) => (
    <NavTreeRow
      key={row.sessionId}
      row={row}
      onOpen={() => openRow(row)}
      onTogglePin={() => togglePin(row)}
      onRename={onRename}
    />
  );

  return (
    <>
      {pinned.length > 0 && (
        <NavTreePinnedRows
          agentId={agentId}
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
      <NavTreeMore
        agent={agent}
        more={null}
        rows={{ pinned, recent }}
        open={moreOpen}
        onOpenChange={setMoreOpen}
        onOpenRow={openRow}
        onTogglePin={togglePin}
        onRename={onRename}
      />
    </>
  );
}
