import {
  sessionModeSchema,
  sessionTypeSchema,
  sessionMatchesQuery,
  type Sender,
  type Session,
  type SessionMode,
  type SessionPurpose,
  type SessionType,
  type SessionDirectoryEntry,
  type SessionListCursor,
  type SessionListQuery,
  type SessionPage,
} from "agent-runtime-api";

const EPOCH = new Date(0).toISOString();

export interface ListedHarnessSession {
  sessionId: string;
  title?: string | null;
  updatedAt?: string | null;
}

export interface SessionMetaLike {
  meta: {
    mode?: string;
    type?: string;
    scheduleId?: string;
    initialization?: boolean;
    purpose?: SessionPurpose;
    threadTs?: string;
    harness?: string;
    provider?: string;
    model?: string;
    settings?: Record<string, string>;
    follows?: "chat" | "channel" | "scheduled" | null;
    title?: string;
    customTitle?: string;
  };
  createdAt: string;
  lastActivityAt?: string;
  seenAt?: string;
  runStartedAt?: string;
  runTotalMs?: number;
  runCount?: number;
  starter?: Sender;
  senders?: readonly { at: string; sender: Sender }[];
  failed?: boolean;
  continuedScheduleIds?: string[];
}

export interface SessionListPredicates {
  isTombstoned: (sessionId: string) => boolean;
  isRunning: (sessionId: string) => boolean;
  platformSessionOf?: (harnessSessionId: string) => string | undefined;
}

function asMode(value: string | undefined): SessionMode {
  const parsed = sessionModeSchema.safeParse(value);
  return parsed.success ? parsed.data : "chat";
}

function asType(value: string | undefined): SessionType {
  const parsed = sessionTypeSchema.safeParse(value);
  return parsed.success ? parsed.data : "regular";
}

type LastPrompt = NonNullable<Session["lastPrompts"]>[number];

function lastPromptsOf(
  senders: readonly { at: string; sender: Sender }[],
): LastPrompt[] {
  const latest = new Map<string, string>();
  for (const { at, sender } of senders) {
    const known = latest.get(sender.sub);
    if (known === undefined || Date.parse(at) > Date.parse(known))
      latest.set(sender.sub, at);
  }
  return [...latest]
    .map(([sub, at]) => ({ sub, at }))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

function fromEntry(
  sessionId: string,
  entry: SessionMetaLike,
  listed: ListedHarnessSession | undefined,
  running: boolean,
): Session {
  return {
    sessionId,
    mode: asMode(entry.meta.mode),
    type: asType(entry.meta.type),
    createdAt: entry.createdAt,
    updatedAt: entry.lastActivityAt ?? listed?.updatedAt ?? null,
    title: entry.meta.customTitle ?? listed?.title ?? entry.meta.title ?? null,
    customTitle: entry.meta.customTitle ?? null,
    autoTitle: listed?.title ?? entry.meta.title ?? null,
    scheduleId: entry.meta.scheduleId ?? null,
    ...(entry.continuedScheduleIds !== undefined && {
      continuedScheduleIds: entry.continuedScheduleIds,
    }),
    initialization: entry.meta.initialization === true,
    ...(entry.meta.purpose !== undefined && { purpose: entry.meta.purpose }),
    threadTs: entry.meta.threadTs ?? null,
    seenAt: entry.seenAt ?? null,
    runStartedAt: entry.runStartedAt ?? null,
    runTotalMs: entry.runTotalMs ?? null,
    runCount: entry.runCount ?? null,
    running,
    ...(entry.meta.harness !== undefined && { harness: entry.meta.harness }),
    ...(entry.meta.provider !== undefined && {
      provider: entry.meta.provider,
    }),
    ...(entry.meta.model !== undefined && { model: entry.meta.model }),
    ...(entry.meta.settings !== undefined && { settings: entry.meta.settings }),
    ...(entry.meta.follows !== undefined && { follows: entry.meta.follows }),
    ...(entry.starter !== undefined && { startedBy: entry.starter }),
    ...(entry.failed !== undefined && { failed: entry.failed }),
    ...(entry.senders !== undefined &&
      entry.senders.length > 0 && {
        lastPrompts: lastPromptsOf(entry.senders),
      }),
  };
}

function fromHarnessOnly(
  listed: ListedHarnessSession,
  running: boolean,
): Session {
  return {
    sessionId: listed.sessionId,
    mode: "terminal",
    type: "regular",
    createdAt: listed.updatedAt ?? EPOCH,
    updatedAt: listed.updatedAt ?? null,
    title: listed.title ?? null,
    customTitle: null,
    autoTitle: listed.title ?? null,
    scheduleId: null,
    initialization: false,
    threadTs: null,
    seenAt: null,
    runStartedAt: null,
    runTotalMs: null,
    runCount: null,
    running,
  };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the one Session list both read paths serve. A
 * harness session pinned to a terminal Session (`platformSessionOf`) is listed
 * once, under the terminal Session's id: a harness that mints its own id for a
 * terminal conversation would otherwise show it twice, and opening the
 * harness-id row would start an empty terminal. A store entry under a pinned
 * harness id is left out for the same reason: it is the record of such an
 * opening, not a Session of its own.
 */
export function composeSessionList(
  listed: readonly ListedHarnessSession[],
  entries: Readonly<Record<string, SessionMetaLike>>,
  { isTombstoned, isRunning, platformSessionOf }: SessionListPredicates,
): Session[] {
  const composed: Session[] = [];
  const listedById = new Map<string, ListedHarnessSession>();

  for (const harnessSession of listed) {
    const sessionId =
      platformSessionOf?.(harnessSession.sessionId) ?? harnessSession.sessionId;
    if (isTombstoned(sessionId) || listedById.has(sessionId)) continue;
    const session = { ...harnessSession, sessionId };
    listedById.set(sessionId, session);
    const entry = entries[sessionId];
    composed.push(
      entry
        ? fromEntry(sessionId, entry, session, isRunning(sessionId))
        : fromHarnessOnly(session, isRunning(sessionId)),
    );
  }

  for (const [sessionId, entry] of Object.entries(entries)) {
    if (
      listedById.has(sessionId) ||
      isTombstoned(sessionId) ||
      platformSessionOf?.(sessionId) !== undefined
    )
      continue;
    composed.push(fromEntry(sessionId, entry, undefined, isRunning(sessionId)));
  }

  return composed;
}

function activityAt(session: Session): string {
  return session.updatedAt ?? session.createdAt;
}

function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareToCursor(session: Session, cursor: SessionListCursor): number {
  return (
    compareCodeUnits(cursor.activityAt, activityAt(session)) ||
    compareCodeUnits(session.sessionId, cursor.sessionId)
  );
}

function cursorOf(session: Session): SessionListCursor {
  return { activityAt: activityAt(session), sessionId: session.sessionId };
}

export function pageSessions(
  sessions: readonly Session[],
  query: SessionListQuery = {},
): SessionPage {
  const { after, limit } = query;
  const ordered = sessions
    .filter(
      (s) =>
        sessionMatchesQuery(s, query) &&
        (!after || compareToCursor(s, after) > 0),
    )
    .sort((a, b) => compareToCursor(a, cursorOf(b)));
  if (limit === undefined || ordered.length <= limit)
    return { sessions: ordered, nextCursor: null };
  const page = ordered.slice(0, limit);
  return { sessions: page, nextCursor: cursorOf(page[page.length - 1]!) };
}

export function sessionDirectoryEntries(
  entries: Readonly<Record<string, SessionMetaLike>>,
  isTombstoned: (sessionId: string) => boolean,
): SessionDirectoryEntry[] {
  return Object.entries(entries)
    .filter(([sessionId]) => !isTombstoned(sessionId))
    .map(([sessionId, entry]) => ({
      sessionId,
      mode: asMode(entry.meta.mode),
      type: asType(entry.meta.type),
      createdAt: entry.createdAt,
    }));
}
