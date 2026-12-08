import type { SessionView } from "api-server-api";

const RECENT_ROWS = 3;

/**
 * UNIT_BOUNDARY_DESCRIPTION: the recent rows of a group read from an Agent's
 * own session list, as a Shared Agent's group needs them: the Sessions where
 * the viewer sent a prompt, by `lastPrompts`, newest prompt first, at most
 * three, without the excluded (pinned) ones. A Session only someone else
 * wrote in is never one of them. It sees only the pages the list has loaded.
 */
export function viewerRecentSessions(
  sessions: readonly SessionView[],
  viewerSub: string,
  excluded: ReadonlySet<string>,
): SessionView[] {
  return sessions
    .flatMap((session) => {
      if (excluded.has(session.sessionId)) return [];
      const at = session.lastPrompts?.find((p) => p.sub === viewerSub)?.at;
      return at === undefined ? [] : [{ session, at: Date.parse(at) }];
    })
    .sort(
      (a, b) =>
        b.at - a.at || a.session.sessionId.localeCompare(b.session.sessionId),
    )
    .slice(0, RECENT_ROWS)
    .map(({ session }) => session);
}
