import type { SessionView } from "api-server-api";

export interface SessionRef {
  agentId: string;
  sessionId: string;
}

export type ListedRepositories = SessionView["repositories"];

/**
 * UNIT_BOUNDARY_DESCRIPTION: plans where the sidebar's All agents rows read
 * their pull requests from. Only an awake Agent is asked: first for its first
 * page of Sessions, then once for each row that page did not hold. A sleeping
 * Agent is never asked, so drawing the list never wakes it.
 */
export function planRepositoryLookups(
  rows: readonly SessionRef[],
  awake: ReadonlySet<string>,
  firstPages: ReadonlyMap<string, readonly SessionView[] | undefined>,
): { agents: string[]; sessions: SessionRef[] } {
  const agents = [
    ...new Set(rows.map((r) => r.agentId).filter((id) => awake.has(id))),
  ].sort();
  const sessions = rows.filter((row) => {
    if (!awake.has(row.agentId)) return false;
    const page = firstPages.get(row.agentId);
    return !!page && !page.some((s) => s.sessionId === row.sessionId);
  });
  return { agents, sessions };
}

export function repositoriesOf(
  row: SessionRef,
  awake: ReadonlySet<string>,
  firstPages: ReadonlyMap<string, readonly SessionView[] | undefined>,
  lookedUp: ReadonlyMap<string, SessionView | null | undefined>,
): ListedRepositories {
  if (!awake.has(row.agentId)) return undefined;
  const listed =
    firstPages.get(row.agentId)?.find((s) => s.sessionId === row.sessionId) ??
    lookedUp.get(sessionRefKey(row));
  return listed?.repositories;
}

export function sessionRefKey(row: SessionRef): string {
  return `${row.agentId}:${row.sessionId}`;
}
