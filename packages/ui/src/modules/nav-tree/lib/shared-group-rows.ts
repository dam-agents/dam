import type { SessionPin, SessionView } from "api-server-api";

import { attentionItemOfSession } from "../../sessions/api/queries.js";
import type { TreeRow } from "./group-rows.js";
import type { RowMark } from "./row-mark.js";
import { viewerRecentSessions } from "./viewer-recent.js";

interface SharedGroupInput {
  agentId: string;
  sessions: readonly SessionView[];
  working: (session: SessionView) => boolean;
  pins: readonly SessionPin[];
  viewerSub: string;
  openSessionId: string | null;
}

export interface SharedGroupRows {
  pinned: TreeRow[];
  recent: TreeRow[];
}

function sharedMark(session: SessionView, working: boolean): RowMark | null {
  if (session.failed) return "failed";
  if (working) return "working";
  return null;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the rows of an unfolded Shared Agent's group,
 * all from the Agent's own session list. The viewer's pins come first, by
 * `position`, each joined with the list's row by Session id, since a pin on a
 * Shared Agent carries no row of its own. A pin whose Session is not in the
 * pages read so far is left out, as today's nav leaves it out, until a later
 * page brings its row. Then the viewer's recent rows, and
 * the open Session at the end when it is neither. A row shows failed or
 * working, and never unread: an Agent Editor has no unread state.
 */
export function sharedGroupRows({
  agentId,
  sessions,
  working,
  pins,
  viewerSub,
  openSessionId,
}: SharedGroupInput): SharedGroupRows {
  const byId = new Map(sessions.map((s) => [s.sessionId, s]));
  const row = (
    sessionId: string,
    session: SessionView,
    pinned: boolean,
  ): TreeRow => ({
    agentId,
    sessionId,
    item: attentionItemOfSession(session, viewerSub),
    pinned,
    open: sessionId === openSessionId,
    mark: sharedMark(session, working(session)),
  });

  const ownPins = pins
    .filter((pin) => pin.agentId === agentId)
    .sort((a, b) => a.position - b.position);
  const pinnedIds = new Set(ownPins.map((pin) => pin.sessionId));
  const pinned = ownPins.flatMap((pin) => {
    const session = byId.get(pin.sessionId);
    return session ? [row(pin.sessionId, session, true)] : [];
  });
  const recent = viewerRecentSessions(sessions, viewerSub, pinnedIds).map(
    (session) => row(session.sessionId, session, false),
  );

  const open = openSessionId === null ? undefined : byId.get(openSessionId);
  if (
    open &&
    !pinnedIds.has(open.sessionId) &&
    !recent.some((r) => r.sessionId === open.sessionId)
  )
    recent.push(row(open.sessionId, open, false));
  return { pinned, recent };
}
