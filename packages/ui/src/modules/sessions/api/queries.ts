import {
  type InfiniteData,
  skipToken,
  useInfiniteQuery,
  useQueries,
  useQuery,
} from "@tanstack/react-query";
import type { SessionListCursor, SessionListQuery } from "agent-runtime-api";
import {
  type AttentionItem,
  SESSION_CATEGORIES,
  type SessionCategory,
  SessionMode,
  type SessionPair,
  SessionType,
  type SessionView,
} from "api-server-api";
import { useMemo, useSyncExternalStore } from "react";

import { getUser } from "../../../auth.js";
import { queryClient } from "../../../query-client.js";
import { useStore } from "../../../store.js";
import { trpc } from "../../../trpc.js";
import type { AgentView } from "../../../types.js";
import {
  untilAgentOperable,
  useOperableAgentIds,
} from "../../agents/api/queries.js";
import { askAgainWhenReady } from "../../agents/lib/agent-start.js";
import { markAssistantUsed } from "../../assistants/api/assistant-state.js";
import { isUnreadSession } from "../../home/lib/unread.js";
import {
  type ListedRepositories,
  planRepositoryLookups,
  repositoriesOf,
  type SessionRef,
  sessionRefKey,
} from "../lib/listed-repositories.js";
import { nextSessionCursor } from "../lib/sidebar-session-window.js";
import {
  findAgentSession,
  listAgentSessionPage,
  readSessionHistory,
  type SessionViewPage,
} from "./acp-session-ops.js";
import { acpSessionsKeys, type SessionListNarrowing } from "./keys.js";

const SESSION_PAGE_SIZE = 50;
const SESSION_HISTORY_STALE_MS = 5_000;
export const SESSION_HISTORY_TAIL = 200;

type SessionPages = InfiniteData<SessionViewPage, SessionListCursor | null>;

function updateListedSessions(
  agentId: string,
  update: (sessions: SessionView[], pageIndex: number) => SessionView[],
): void {
  queryClient.setQueriesData<SessionPages>(
    { queryKey: acpSessionsKeys.pages(agentId) },
    (prev) =>
      prev && {
        ...prev,
        pages: prev.pages.map((page, i) => ({
          ...page,
          sessions: update(page.sessions, i),
        })),
      },
  );
}

function unreadListedAgentIds(openSessionId: string | null): string {
  const ids = new Set<string>();
  for (const [, data] of queryClient.getQueriesData<SessionPages>({
    queryKey: acpSessionsKeys.all,
    predicate: ({ queryKey }) => queryKey[2] === "pages",
  }))
    for (const page of data?.pages ?? [])
      for (const s of page.sessions)
        if (isUnreadSession(s, { open: s.sessionId === openSessionId }))
          ids.add(s.agentId);
  return [...ids].sort().join("\n");
}

export function useAgentsWithUnreadListedSessions(
  openSessionId: string | null,
): ReadonlySet<string> {
  const snapshot = () => unreadListedAgentIds(openSessionId);
  const ids = useSyncExternalStore(
    (onChange) => queryClient.getQueryCache().subscribe(onChange),
    snapshot,
    snapshot,
  );
  return useMemo(() => new Set(ids ? ids.split("\n") : []), [ids]);
}

export function keepFirstSessionPages(agentId?: string): void {
  queryClient.setQueriesData<SessionPages>(
    {
      queryKey:
        agentId === undefined
          ? acpSessionsKeys.all
          : acpSessionsKeys.pages(agentId),
      predicate: ({ queryKey }) => queryKey[2] === "pages",
    },
    (prev) =>
      prev && prev.pages.length > 1
        ? {
            pages: prev.pages.slice(0, 1),
            pageParams: prev.pageParams.slice(0, 1),
          }
        : prev,
  );
}

export function seedEmptySessionList(
  agentId: string,
  categories: readonly SessionCategory[],
): void {
  queryClient.setQueryData<SessionPages>(
    acpSessionsKeys.pagesOf(agentId, categories),
    { pages: [{ sessions: [], nextCursor: null }], pageParams: [null] },
    { updatedAt: 0 },
  );
}

function sessionStub(
  agentId: string,
  sessionId: string,
  mode: SessionMode,
  running: boolean,
): SessionView {
  return {
    sessionId,
    agentId,
    type: SessionType.Regular,
    mode,
    createdAt: new Date().toISOString(),
    scheduleId: null,
    title: null,
    updatedAt: null,
    running,
  };
}

export function seedStartedSession(
  agentId: string,
  sessionId: string,
  pair: SessionPair | null,
): void {
  queryClient.setQueryData<SessionView | null>(
    acpSessionsKeys.session(agentId, sessionId),
    (cached) =>
      cached ?? {
        ...sessionStub(agentId, sessionId, SessionMode.Chat, false),
        ...(pair && {
          harness: pair.harness,
          provider: pair.provider,
          model: pair.model,
          ...(pair.settings && { settings: pair.settings }),
        }),
      },
    { updatedAt: 0 },
  );
}

export function optimisticInsertSession(
  agentId: string,
  sessionId: string,
  mode: SessionMode,
  running = false,
): void {
  markAssistantUsed(agentId);
  const stub = sessionStub(agentId, sessionId, mode, running);
  queryClient.setQueriesData<SessionPages>(
    { queryKey: acpSessionsKeys.pages(agentId) },
    (prev) => {
      if (!prev) return prev;
      if (
        prev.pages.some((p) =>
          p.sessions.some((s) => s.sessionId === sessionId),
        )
      )
        return prev;
      const [first, ...rest] = prev.pages;
      if (!first) return prev;
      return {
        ...prev,
        pages: [{ ...first, sessions: [stub, ...first.sessions] }, ...rest],
      };
    },
  );
}

export function removeSessionFromCache(
  agentId: string,
  sessionId: string,
): void {
  updateListedSessions(agentId, (sessions) =>
    sessions.filter((s) => s.sessionId !== sessionId),
  );
}

export function setSessionSeen(agentId: string, sessionId: string): void {
  updateListedSessions(agentId, (sessions) =>
    sessions.map((s) =>
      s.sessionId === sessionId
        ? { ...s, seenAt: s.updatedAt ?? s.createdAt }
        : s,
    ),
  );
}

export function setSessionRunning(
  agentId: string,
  sessionId: string,
  running: boolean,
): void {
  updateListedSessions(agentId, (sessions) =>
    sessions.map((s) => (s.sessionId === sessionId ? { ...s, running } : s)),
  );
}

function withActiveStub(
  fresh: SessionViewPage,
  prev: SessionPages | undefined,
  activeId: string | null | undefined,
): SessionViewPage {
  if (!activeId || fresh.sessions.some((s) => s.sessionId === activeId))
    return fresh;
  const stub = prev?.pages[0]?.sessions.find((s) => s.sessionId === activeId);
  return stub ? { ...fresh, sessions: [stub, ...fresh.sessions] } : fresh;
}

function uniqueSessions(pages: readonly SessionViewPage[]): SessionView[] {
  const seen = new Set<string>();
  const out: SessionView[] = [];
  for (const page of pages) {
    for (const session of page.sessions) {
      if (seen.has(session.sessionId)) continue;
      seen.add(session.sessionId);
      out.push(session);
    }
  }
  return out;
}

export function useSessionPages(
  agentId: string | null,
  categories: readonly SessionCategory[],
  options?: {
    enabled?: boolean;
    activeSessionId?: string | null;
    narrowing?: SessionListNarrowing;
  },
) {
  const live = !!agentId && (options?.enabled ?? true);
  const narrowing = options?.narrowing ?? {};
  const narrowed = !!(narrowing.channelTypes || narrowing.status);
  const queryKey = acpSessionsKeys.pagesOf(agentId, categories, narrowing);
  const query = useInfiniteQuery({
    queryKey,
    queryFn: live
      ? async ({ pageParam }) => {
          const page = await askAgainWhenReady(
            () =>
              listAgentSessionPage(agentId, {
                categories: [...categories],
                ...narrowing,
                ...(pageParam && { after: pageParam }),
                limit: SESSION_PAGE_SIZE,
              }),
            () => untilAgentOperable(agentId, { evenUnreachable: true }),
          );
          if (pageParam) return page;
          const coversAll =
            !narrowed &&
            categories.length === SESSION_CATEGORIES.length &&
            page.nextCursor === null;
          const store = useStore.getState();
          if (coversAll && store.selectedAgent === agentId) {
            store.pruneDrafts(
              agentId,
              page.sessions.map((s) => s.sessionId),
            );
          }
          return withActiveStub(
            page,
            queryClient.getQueryData<SessionPages>(queryKey),
            options?.activeSessionId,
          );
        }
      : skipToken,
    initialPageParam: null as SessionListCursor | null,
    getNextPageParam: (_last, pages, lastCursor) =>
      nextSessionCursor(pages, lastCursor),
    refetchOnMount: "always",
    staleTime: 5_000,
    meta: { errorToast: "Couldn't refresh session list" },
  });
  const sessions = useMemo(
    () => (query.data ? uniqueSessions(query.data.pages) : undefined),
    [query.data],
  );
  return { ...query, sessions };
}

export function useAgentSessionQuery(
  agentId: string | null,
  query: SessionListQuery,
  options?: { enabled?: boolean; refetchInterval?: number },
) {
  const live = !!agentId && (options?.enabled ?? true);
  return useQuery({
    queryKey: acpSessionsKeys.query(agentId, query),
    queryFn: live
      ? async () => (await listAgentSessionPage(agentId, query)).sessions
      : skipToken,
    staleTime: 5_000,
    ...(live &&
      options?.refetchInterval !== undefined && {
        refetchInterval: options.refetchInterval,
      }),
  });
}

export function useAgentSession(
  agentId: string | null,
  sessionId: string | null,
  options?: { enabled?: boolean },
) {
  const live = !!agentId && !!sessionId && (options?.enabled ?? true);
  return useQuery({
    queryKey: acpSessionsKeys.session(agentId, sessionId),
    queryFn:
      live && sessionId
        ? () => findAgentSession(agentId, sessionId)
        : skipToken,
    staleTime: 5_000,
  });
}

function sessionHistoryQuery(agentId: string, sessionId: string) {
  return {
    queryKey: acpSessionsKeys.history(agentId, sessionId),
    queryFn: () => readSessionHistory(agentId, sessionId, SESSION_HISTORY_TAIL),
    staleTime: SESSION_HISTORY_STALE_MS,
    retry: false,
  };
}

export function fetchSessionHistory(
  agentId: string,
  sessionId: string,
): Promise<readonly string[]> {
  return queryClient.fetchQuery(sessionHistoryQuery(agentId, sessionId));
}

export function prefetchSessionHistory(
  agentId: string,
  sessionId: string,
): void {
  void queryClient.prefetchQuery(sessionHistoryQuery(agentId, sessionId));
}

export function listedSessionRunning(
  agentId: string,
  sessionId: string,
): boolean {
  return queryClient
    .getQueriesData<SessionPages>({ queryKey: acpSessionsKeys.pages(agentId) })
    .some(([, data]) =>
      data?.pages.some((p) =>
        p.sessions.some((s) => s.sessionId === sessionId && s.running),
      ),
    );
}

export function provisionalSessionView(
  item: AttentionItem,
  ownerSub: string,
): SessionView {
  return {
    sessionId: item.sessionId,
    agentId: item.agentId,
    type: item.type,
    mode: item.mode,
    createdAt: item.createdAt,
    scheduleId: item.scheduleId,
    title: item.title,
    threadTs: item.threadTs,
    harness: item.harness,
    updatedAt: item.activityAt,
    running: item.working,
    seenAt: item.seenAt,
    ...(item.startedBy !== undefined && { startedBy: item.startedBy }),
    ...(item.failed && { failed: true }),
    ...(item.promptedAt !== null && {
      lastPrompts: [{ sub: ownerSub, at: item.promptedAt }],
    }),
  };
}

export function attentionItemOfSession(
  session: SessionView,
  ownerSub: string,
): AttentionItem {
  return {
    agentId: session.agentId,
    sessionId: session.sessionId,
    mode: session.mode,
    type: session.type,
    title: session.title ?? null,
    scheduleId: session.scheduleId ?? null,
    threadTs: session.threadTs ?? null,
    harness: session.harness ?? null,
    createdAt: session.createdAt,
    activityAt: session.updatedAt ?? null,
    seenAt: session.seenAt ?? null,
    working: session.running ?? false,
    failed: session.failed ?? false,
    promptedAt:
      session.lastPrompts?.find((prompt) => prompt.sub === ownerSub)?.at ??
      null,
    ...(session.startedBy !== undefined && { startedBy: session.startedBy }),
  };
}

export function useProvisionalSessions(
  agentId: string | null,
  enabled: boolean,
): SessionView[] | undefined {
  const { data, isError } = useQuery({
    ...trpc.attention.sessionsForAgent.queryOptions(
      agentId && enabled ? { agentId } : skipToken,
    ),
    staleTime: 5_000,
    retry: false,
  });
  const viewerSub = getUser()?.profile.sub ?? "";
  return useMemo(
    () =>
      enabled
        ? (data?.map((item) => provisionalSessionView(item, viewerSub)) ??
          (isError ? [] : undefined))
        : undefined,
    [data, isError, enabled, viewerSub],
  );
}

const FIRST_PAGE: SessionListQuery = { limit: SESSION_PAGE_SIZE };

/**
 * UNIT_BOUNDARY_DESCRIPTION: the pull requests of the sidebar's All agents
 * rows, read from each awake Agent's own Session list, so a row shows the
 * badges its agent view shows. A sleeping Agent's rows read as none, and it
 * is never asked.
 */
export function useListedRepositories(
  rows: readonly SessionRef[],
  agents: readonly AgentView[],
): (row: SessionRef) => ListedRepositories {
  const awake = useOperableAgentIds(agents);
  const askFirst = planRepositoryLookups(rows, awake, new Map()).agents;
  const firstPages = useQueries({
    queries: askFirst.map((agentId) => ({
      queryKey: acpSessionsKeys.query(agentId, FIRST_PAGE),
      queryFn: async () =>
        (await listAgentSessionPage(agentId, FIRST_PAGE)).sessions,
      staleTime: 5_000,
      retry: false,
    })),
    combine: (results) =>
      new Map(askFirst.map((id, i) => [id, results[i]?.data] as const)),
  });
  const askEach = planRepositoryLookups(rows, awake, firstPages).sessions;
  const lookedUp = useQueries({
    queries: askEach.map((row) => ({
      queryKey: acpSessionsKeys.session(row.agentId, row.sessionId),
      queryFn: () => findAgentSession(row.agentId, row.sessionId),
      staleTime: 5_000,
      retry: false,
    })),
    combine: (results) =>
      new Map(
        askEach.map(
          (row, i) => [sessionRefKey(row), results[i]?.data] as const,
        ),
      ),
  });
  return (row) => repositoriesOf(row, awake, firstPages, lookedUp);
}
