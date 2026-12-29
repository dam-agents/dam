import { SessionMode } from "api-server-api";
import { type ReactNode, useRef, useState } from "react";

import { FOCUS_RING } from "@/components/ui/focus-ring";
import { Spinner } from "@/components/ui/spinner";

import { getUser } from "../../../auth.js";
import { useLoadOnScrollEnd } from "../../../hooks/use-load-on-scroll-end.js";
import type { SessionView } from "../../../types.js";
import { useAgent } from "../../agents/api/queries.js";
import { isOwnAgent } from "../../agents/lib/agent-editors.js";
import {
  type ActivityFilters,
  activityFilterSummary,
  defaultActivityFilters,
  isFiltered,
} from "../../home/lib/activity-filter.js";
import { matchesActivityFilters } from "../../home/lib/activity-sessions.js";
import {
  attentionItemOfSession,
  prefetchSessionHistory,
  provisionalSessionView,
  useListedRepositories,
} from "../api/queries.js";
import { useSessionPinActions, useSessionPins } from "../api/session-pins.js";
import { useAgentSessionList } from "../hooks/use-agent-session-list.js";
import { useOpenSession } from "../hooks/use-open-session.js";
import {
  type SessionRowActions,
  useSessionRowActions,
} from "../hooks/use-session-row-actions.js";
import {
  setAgentSessionFilter,
  useAgentSessionFilter,
} from "../lib/agent-session-filters.js";
import { SIDEBAR_SESSION_ROW_CLASS } from "../lib/sidebar-session-row.js";
import { newestFirst } from "../lib/sidebar-session-window.js";
import { RenameSessionDialog } from "./rename-session-dialog.js";
import { SessionListSkeleton } from "./session-list-skeleton.js";
import { SessionRow } from "./session-row.js";

const LIST_CLASS = "flex flex-col gap-1";

const PAGES_IN_A_ROW = 5;

/**
 * UNIT_BOUNDARY_DESCRIPTION: the Sessions of the Agent the sidebar is
 * narrowed to, read from the Agent's own list. Older pages load as the user
 * scrolls to the end, and a page that failed is asked for again without a
 * click. While the end stays in sight, because few Sessions match the filter,
 * at most five pages load in a row before the list offers Keep looking. A
 * sleeping Agent cannot answer, so the list then says that older Sessions
 * wait for it. The Agent's filter goes with the page request, so the runtime
 * pages matching Sessions only; the list names the filter and offers to clear
 * it.
 */
export function SidebarAgentSessions({
  agentId,
  pinnedHeader,
  sessionsHeader,
  onNavigate,
}: {
  agentId: string;
  pinnedHeader: ReactNode;
  sessionsHeader: ReactNode;
  onNavigate?: () => void;
}) {
  const [renaming, setRenaming] = useState<SessionView | null>(null);
  const sessionActions = useSessionRowActions(agentId, setRenaming);
  const filter = useAgentSessionFilter(agentId);
  const filtered = !!filter && isFiltered(filter);

  return (
    <>
      <AgentSessionList
        agentId={agentId}
        pinnedHeader={pinnedHeader}
        sessionsHeader={
          <>
            {sessionsHeader}
            {filtered && (
              <FilterNote
                summary={activityFilterSummary(filter)}
                onClear={() =>
                  setAgentSessionFilter(agentId, defaultActivityFilters())
                }
              />
            )}
          </>
        }
        sessionActions={sessionActions}
        filter={filtered ? filter : undefined}
        onNavigate={onNavigate}
      />
      {renaming && (
        <RenameSessionDialog
          agentId={agentId}
          session={renaming}
          onClose={() => setRenaming(null)}
        />
      )}
    </>
  );
}

function AgentSessionList({
  agentId,
  pinnedHeader,
  sessionsHeader,
  sessionActions,
  filter,
  onNavigate,
}: {
  agentId: string;
  pinnedHeader: ReactNode;
  sessionsHeader: ReactNode;
  sessionActions: SessionRowActions;
  filter: ActivityFilters | undefined;
  onNavigate?: () => void;
}) {
  const list = useAgentSessionList(agentId, filter);
  const unfiltered = useAgentSessionList(agentId);
  const agent = useAgent(agentId);
  const ownAgent = agent !== null && isOwnAgent(agent);
  const openSession = useOpenSession();
  const { pins } = useSessionPins();
  const pinActions = useSessionPinActions();
  const viewerSub = getUser()?.profile.sub ?? "";
  const agentPins = pins.filter((pin) => pin.agentId === agentId);
  const pinnedIds = new Set(agentPins.map((pin) => pin.sessionId));
  const listedPin = (sessionId: string) =>
    list.sessions.find((s) => s.sessionId === sessionId) ??
    unfiltered.sessions.find((s) => s.sessionId === sessionId);
  const repositoriesOf = useListedRepositories(
    agentPins.filter((pin) => !listedPin(pin.sessionId)),
    agent ? [agent] : [],
  );
  const pinnedRows = newestFirst(
    agentPins.flatMap((pin) => {
      const repositories = repositoriesOf(pin);
      const session =
        listedPin(pin.sessionId) ??
        (pin.item
          ? {
              ...provisionalSessionView(pin.item, viewerSub),
              ...(repositories && { repositories }),
            }
          : null);
      return session
        ? [
            {
              session,
              state: unfiltered.rowState(session),
              outsideFilter: false,
            },
          ]
        : [];
    }),
    (row) => row.session.updatedAt ?? row.session.createdAt,
    (row) => row.session.sessionId,
  );
  const endRef = useRef<HTMLDivElement>(null);
  const [pagesLeft, setPagesLeft] = useState(PAGES_IN_A_ROW);
  const [pagedFor, setPagedFor] = useState({ agentId, filter });
  if (pagedFor.agentId !== agentId || pagedFor.filter !== filter) {
    setPagedFor({ agentId, filter });
    setPagesLeft(PAGES_IN_A_ROW);
  }

  const {
    hasNextPage,
    isFetchingNextPage,
    fetchNextPageFailed,
    fetchNextPage,
  } = list;

  const filtered = filter !== undefined;
  const rows = newestFirst(
    list.sessions
      .map((session) => {
        const state = list.rowState(session);
        const matches =
          filter === undefined ||
          matchesActivityFilters(
            {
              session,
              working: state.working,
              unread: state.unread,
            },
            filter,
          );
        return { session, state, outsideFilter: !matches };
      })
      .filter(({ state, outsideFilter }) => state.active || !outsideFilter)
      .filter(({ session }) => !pinnedIds.has(session.sessionId)),
    (row) => row.session.updatedAt ?? row.session.createdAt,
    (row) => row.session.sessionId,
  );
  const paused = pagesLeft === 0 && !isFetchingNextPage && !fetchNextPageFailed;
  useLoadOnScrollEnd({
    endRef,
    enabled: hasNextPage && !isFetchingNextPage && list.answerable,
    failed: fetchNextPageFailed,
    onEnd: () => {
      if (paused) return;
      if (!fetchNextPageFailed) setPagesLeft(pagesLeft - 1);
      void fetchNextPage();
    },
    onAway: () => setPagesLeft(PAGES_IN_A_ROW),
  });

  const sessionRow = (
    {
      session: s,
      state,
      outsideFilter,
    }: {
      session: SessionView;
      state: ReturnType<typeof list.rowState>;
      outsideFilter: boolean;
    },
    pinned: boolean,
  ) => (
    <SessionRow
      key={s.sessionId}
      session={s}
      {...state}
      outsideFilter={outsideFilter}
      className={SIDEBAR_SESSION_ROW_CLASS}
      onResume={() => {
        openSession(agentId, s.sessionId, s.mode);
        onNavigate?.();
      }}
      {...(list.operable &&
        s.mode !== SessionMode.Terminal && {
          onPrefetch: () => prefetchSessionHistory(agentId, s.sessionId),
        })}
      onRename={() => sessionActions.rename(s)}
      onDelete={() => void sessionActions.delete(s)}
      {...(sessionActions.exportTimeline && {
        onExportTimeline: () => sessionActions.exportTimeline?.(s),
      })}
      pinned={pinned}
      onTogglePin={() => {
        const key = { agentId, sessionId: s.sessionId };
        if (pinned) pinActions.unpin(key);
        else
          pinActions.pin(
            key,
            ownAgent
              ? attentionItemOfSession(s, getUser()?.profile.sub ?? "")
              : null,
          );
      }}
    />
  );

  return (
    <>
      {pinnedRows.length > 0 && (
        <div data-testid="sidebar-pinned" className="mb-4">
          {pinnedHeader}
          <div className={LIST_CLASS}>
            {pinnedRows.map((row) => sessionRow(row, true))}
          </div>
        </div>
      )}
      {sessionsHeader}
      <div
        className={LIST_CLASS}
        data-testid="sidebar-agent-sessions"
        data-provisional={list.provisional ? "true" : undefined}
        aria-busy={list.provisional || (list.loading && !list.failed)}
      >
        {list.loading && !list.failed && <SessionListSkeleton />}
        {list.failed && (
          <button
            type="button"
            onClick={() => void list.retry()}
            disabled={list.retrying}
            data-testid="sidebar-agent-sessions-failed"
            className={`flex h-[30px] items-center gap-1 rounded-lg pl-3 text-left text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground ${FOCUS_RING}`}
          >
            Couldn't load sessions. Retry
            {list.retrying && <Spinner />}
          </button>
        )}
        {!list.loading &&
          !list.failed &&
          rows.length === 0 &&
          (pinnedRows.length === 0 || filtered) &&
          (!hasNextPage || (filtered && paused)) && (
            <ListNote>{emptyText(filtered, hasNextPage)}</ListNote>
          )}
        {rows.map((row) => sessionRow(row, false))}
        {hasNextPage &&
          (list.answerable ? (
            <OlderSessionsRow
              paused={paused}
              filtered={filtered}
              onKeepLooking={() => {
                setPagesLeft(PAGES_IN_A_ROW - 1);
                void fetchNextPage();
              }}
            />
          ) : (
            <ListNote>Older sessions load once the agent is awake.</ListNote>
          ))}
        <div ref={endRef} aria-hidden className="h-px" />
      </div>
    </>
  );
}

function emptyText(filtered: boolean, more: boolean): string {
  if (!filtered) return "No sessions yet.";
  return more
    ? "None of the latest sessions match."
    : "No sessions match the filter.";
}

function ListNote({ children }: { children: ReactNode }) {
  return (
    <p className="py-1.5 pl-3 text-xs text-muted-foreground">{children}</p>
  );
}

function FilterNote({
  summary,
  onClear,
}: {
  summary: string;
  onClear: () => void;
}) {
  return (
    <div
      data-testid="sidebar-agent-filter-note"
      className="flex h-6 min-w-0 items-center gap-2 pr-2 pl-3 text-2xs text-muted-foreground"
    >
      <span className="min-w-0 truncate" title={`Filtered: ${summary}`}>
        Filtered: {summary}
      </span>
      <button
        type="button"
        onClick={onClear}
        data-testid="sidebar-agent-filter-clear"
        className={`shrink-0 rounded-sm underline-offset-2 hover:text-foreground hover:underline ${FOCUS_RING}`}
      >
        Clear filter
      </button>
    </div>
  );
}

function OlderSessionsRow({
  paused,
  filtered,
  onKeepLooking,
}: {
  paused: boolean;
  filtered: boolean;
  onKeepLooking: () => void;
}) {
  if (!paused && !filtered)
    return (
      <div
        role="status"
        aria-label="Loading older sessions"
        data-testid="sidebar-agent-sessions-loading"
        className="flex h-[30px] shrink-0 items-center justify-center"
      >
        <Spinner />
      </div>
    );
  return (
    <button
      type="button"
      onClick={paused ? onKeepLooking : undefined}
      aria-disabled={!paused}
      aria-busy={!paused}
      data-testid="sidebar-agent-sessions-more"
      className={`flex h-[30px] shrink-0 items-center gap-1.5 rounded-lg pl-3 text-left text-sm text-muted-foreground transition-colors aria-disabled:cursor-default ${paused ? "hover:bg-muted hover:text-foreground" : ""} ${FOCUS_RING}`}
    >
      {paused ? "Keep looking" : "Looking for more…"}
      {!paused && <Spinner />}
    </button>
  );
}
