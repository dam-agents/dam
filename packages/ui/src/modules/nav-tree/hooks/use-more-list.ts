import { useMemo, useState } from "react";

import { getUser } from "../../../auth.js";
import { attentionItemOfSession } from "../../sessions/api/queries.js";
import { useAgentSessionList } from "../../sessions/hooks/use-agent-session-list.js";
import {
  type MoreEntry,
  moreLoad,
  moreSections,
  type MoreSnapshot,
  type MoreSource,
  placeJoinedRows,
  searchResults,
  sessionMark,
  type ShownRows,
  takeMoreSnapshot,
} from "../lib/more-list.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: what the "more" list of one Agent shows, read
 * from the Agent's own session list, so it runs only while the list is open.
 * Without a search it leaves out the Sessions the group already shows and
 * keeps the order of its snapshot. Until the Agent's own list is read for
 * this opening, the rows are the record's or the ones cached from an earlier
 * opening, and none shows as working. The snapshot is taken again when that
 * read lands, and on `refresh`. With a search the runtime filters by title,
 * the list is flat and newest first, and pinned and recent Sessions show too.
 */
export function useMoreList(agentId: string, rows: ShownRows, title: string) {
  const searching = title !== "";
  const list = useAgentSessionList(agentId, searching ? { title } : undefined);
  const viewerSub = getUser()?.profile.sub ?? "";
  const [openedAt] = useState(Date.now);
  const load = moreLoad(list, openedAt);
  const current = load === "current";

  const pinnedIds = useMemo(
    () => new Set(rows.pinned.map((row) => row.sessionId)),
    [rows.pinned],
  );
  const shownIds = useMemo(
    () => new Set([...rows.pinned, ...rows.recent].map((row) => row.sessionId)),
    [rows.pinned, rows.recent],
  );

  const entries: MoreEntry[] = list.sessions
    .filter((session) => searching || !shownIds.has(session.sessionId))
    .map((session) => {
      const state = list.rowState(session);
      const working = state.working && current;
      return {
        session,
        working,
        row: {
          agentId,
          sessionId: session.sessionId,
          item: attentionItemOfSession(session, viewerSub),
          pinned: pinnedIds.has(session.sessionId),
          open: state.active,
          mark: sessionMark(session, { working, unread: state.unread }),
        },
      };
    });

  const source: MoreSource | null = current
    ? "listed"
    : list.sessions.length > 0
      ? "provisional"
      : null;
  const [snapshot, setSnapshot] = useState<MoreSnapshot | null>(null);
  if (!searching && source !== null && snapshot?.source !== source)
    setSnapshot(takeMoreSnapshot(entries, list.sessions, source));
  else if (!searching && snapshot) {
    const placed = placeJoinedRows(snapshot, entries);
    if (placed !== snapshot) setSnapshot(placed);
  }
  const refresh = () => {
    if (source !== null)
      setSnapshot(takeMoreSnapshot(entries, list.sessions, source));
  };

  return {
    list,
    load,
    searching,
    results: searching ? searchResults(entries, title) : [],
    sections: snapshot && !searching ? moreSections(entries, snapshot) : null,
    refresh,
  };
}
