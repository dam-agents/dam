function activityTime(at: string | null | undefined): number {
  const time = at ? Date.parse(at) : Number.NaN;
  return Number.isNaN(time) ? Number.NEGATIVE_INFINITY : time;
}

export function newestFirst<T>(
  sessions: readonly T[],
  activityAtOf: (session: T) => string | null | undefined,
  idOf: (session: T) => string,
): T[] {
  return [...sessions].sort((a, b) => {
    const [atA, atB] = [
      activityTime(activityAtOf(a)),
      activityTime(activityAtOf(b)),
    ];
    if (atA !== atB) return atA > atB ? -1 : 1;
    const [idA, idB] = [idOf(a), idOf(b)];
    return idA < idB ? -1 : idA > idB ? 1 : 0;
  });
}

export function nextSessionCursor<C>(
  pages: readonly {
    sessions: readonly { sessionId: string }[];
    nextCursor: C | null;
    hiddenByBrowser?: number;
  }[],
  lastCursor: C | null,
): C | null {
  const last = pages[pages.length - 1];
  if (!last?.nextCursor) return null;
  if (
    lastCursor &&
    JSON.stringify(lastCursor) === JSON.stringify(last.nextCursor)
  )
    return null;
  if (last.sessions.length === 0 && (last.hiddenByBrowser ?? 0) > 0)
    return last.nextCursor;
  const seen = new Set(
    pages.slice(0, -1).flatMap((p) => p.sessions.map((s) => s.sessionId)),
  );
  return last.sessions.some((s) => !seen.has(s.sessionId))
    ? last.nextCursor
    : null;
}
