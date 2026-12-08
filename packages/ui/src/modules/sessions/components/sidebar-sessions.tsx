import { SessionMode, type SessionPin } from "api-server-api";
import { type ReactNode, useMemo, useRef, useState } from "react";

import { FOCUS_RING } from "@/components/ui/focus-ring";
import { SectionLabel } from "@/components/ui/section-label";
import { cn } from "@/lib/utils";

import { getUser } from "../../../auth.js";
import { useStore } from "../../../store.js";
import type { SessionView } from "../../../types.js";
import { useAgentsList, useSharedAgents } from "../../agents/api/queries.js";
import { ActivityFilterMenu } from "../../home/components/activity-filter-menu.js";
import { useActivityConversations } from "../../home/hooks/use-activity-conversations.js";
import {
  type AgentActivitySession,
  useActivitySessions,
  useAgentActivitySessionsOf,
} from "../../home/hooks/use-activity-sessions.js";
import {
  defaultActivityFilters,
  isFiltered,
} from "../../home/lib/activity-filter.js";
import {
  activitySessionKey,
  filterActivitySessions,
} from "../../home/lib/activity-sessions.js";
import {
  provisionalSessionView,
  useListedRepositories,
} from "../api/queries.js";
import { useSessionPinActions, useSessionPins } from "../api/session-pins.js";
import { useOpenSession } from "../hooks/use-open-session.js";
import { useReturnToAllAgents } from "../hooks/use-return-to-all-agents.js";
import { useSessionRowActions } from "../hooks/use-session-row-actions.js";
import {
  setAgentSessionFilter,
  useAgentSessionFilter,
} from "../lib/agent-session-filters.js";
import type { ListedRepositories } from "../lib/listed-repositories.js";
import { SIDEBAR_SESSION_ROW_CLASS } from "../lib/sidebar-session-row.js";
import { RenameSessionDialog } from "./rename-session-dialog.js";
import { SessionRow } from "./session-row.js";
import { SidebarAgentSessions } from "./sidebar-agent-sessions.js";

const PAGE = 20;

interface Props {
  stickyHeaderClassName?: string;
  onNavigate?: () => void;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the sidebar's one list of Sessions. In All
 * agents it lists the attention record's rows for every Agent the person
 * owns, newest activity first, each with its Agent, and its filter is the
 * one kept for this list. In an agent view it lists that Agent's own list
 * instead, and its filter is the one kept for that Agent. Opening a Session
 * never changes the view.
 */
export function SidebarSessions({ stickyHeaderClassName, onNavigate }: Props) {
  const sidebarAgent = useStore((s) => s.sidebarAgent);
  const header = (label: string, control?: ReactNode) => (
    <div
      className={cn(
        "mb-1.5 flex h-[38px] items-center justify-between pt-3 pr-1 pb-1 pl-3",
        stickyHeaderClassName && [
          "sticky top-0 z-raised",
          stickyHeaderClassName,
        ],
      )}
    >
      <SectionLabel>{label}</SectionLabel>
      {control}
    </div>
  );
  return (
    <section aria-label="Sessions" data-testid="sidebar-sessions">
      {sidebarAgent === null ? (
        <AllAgentsSessions
          pinnedHeader={header("Pinned")}
          sessionsHeader={header("Sessions", <AllAgentsFilter />)}
          onNavigate={onNavigate}
        />
      ) : (
        <SidebarAgentSessions
          agentId={sidebarAgent}
          pinnedHeader={header("Pinned")}
          sessionsHeader={header(
            "Sessions",
            <AgentFilter agentId={sidebarAgent} />,
          )}
          onNavigate={onNavigate}
        />
      )}
    </section>
  );
}

const FILTER_CLASS = `border border-border bg-background ${FOCUS_RING}`;

function AllAgentsFilter() {
  const filters = useStore((s) => s.sidebarActivityFilters);
  const setFilters = useStore((s) => s.setSidebarActivityFilters);
  return (
    <ActivityFilterMenu
      className={FILTER_CLASS}
      filters={filters}
      onChange={setFilters}
    />
  );
}

function AgentFilter({ agentId }: { agentId: string }) {
  const filter = useAgentSessionFilter(agentId);
  return (
    <ActivityFilterMenu
      className={FILTER_CLASS}
      filters={filter ?? defaultActivityFilters()}
      onChange={(next) => setAgentSessionFilter(agentId, next)}
      testId="sidebar-agent-session-filter"
    />
  );
}

function AllAgentsSessions({
  pinnedHeader,
  sessionsHeader,
  onNavigate,
}: {
  pinnedHeader: ReactNode;
  sessionsHeader: ReactNode;
  onNavigate?: () => void;
}) {
  const { items, openSessionKey, loading, unreadable } = useActivitySessions();
  const { pins, pinnedKeys } = useSessionPins();
  const pinActions = useSessionPinActions();
  const listRef = useRef<HTMLDivElement>(null);
  useReturnToAllAgents(listRef);
  const filters = useStore((s) => s.sidebarActivityFilters);
  const openSession = useOpenSession();
  const [shown, setShown] = useState(PAGE);
  const [shownFilters, setShownFilters] = useState(filters);
  if (shownFilters !== filters) {
    setShownFilters(filters);
    setShown(PAGE);
  }
  const [renaming, setRenaming] = useState<{
    agentId: string;
    session: SessionView;
  } | null>(null);
  const agents = useAgentsList();
  const hasShared = useSharedAgents().length > 0;
  const sessions = useMemo(() => items.map((item) => item.session), [items]);
  const conversationOf = useActivityConversations(sessions, agents);

  const pinned = usePinnedActivitySessions(pins, items);
  const matching = filterActivitySessions(items, filters).filter(
    (item) => !pinnedKeys.has(item.id),
  );
  const visible = matching.slice(0, shown);
  const repositoriesOf = useListedRepositories(
    [...pinned, ...visible].map((item) => item.session),
    agents,
  );
  const row = (item: AgentActivitySession, isPinned: boolean) => (
    <AllAgentsSessionRow
      key={item.id}
      item={item}
      pinned={isPinned}
      onTogglePin={() => {
        const key = {
          agentId: item.session.agentId,
          sessionId: item.session.sessionId,
        };
        if (isPinned) pinActions.unpin(key);
        else pinActions.pin(key, item.session);
      }}
      active={item.id === openSessionKey}
      conversation={conversationOf(item.session)}
      repositories={repositoriesOf(item.session)}
      onRename={(session) =>
        setRenaming({ agentId: item.session.agentId, session })
      }
      onOpen={() => {
        openSession(
          item.session.agentId,
          item.session.sessionId,
          item.session.mode,
        );
        onNavigate?.();
      }}
    />
  );

  return (
    <div ref={listRef}>
      {pinned.length > 0 && (
        <div data-testid="sidebar-pinned" className="mb-4">
          {pinnedHeader}
          <div className="flex flex-col gap-1">
            {pinned.map((item) => row(item, true))}
          </div>
        </div>
      )}
      {sessionsHeader}
      {!loading &&
        visible.length === 0 &&
        (pinned.length === 0 || isFiltered(filters)) && (
          <p className="px-2.5 py-1.5 text-xs text-muted-foreground">
            {unreadable
              ? "Sessions can't be loaded right now."
              : isFiltered(filters)
                ? "No sessions match the filter."
                : hasShared
                  ? "Sessions on agents shared with you show when you open the agent."
                  : "No conversations yet"}
          </p>
        )}
      <div className="flex flex-col gap-1">
        {visible.map((item) => row(item, false))}
      </div>
      {matching.length > shown && (
        <button
          type="button"
          onClick={() => setShown(shown + PAGE)}
          className="mt-px flex h-[30px] w-full items-center rounded-lg px-3 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          View more
        </button>
      )}
      {renaming && (
        <RenameSessionDialog
          agentId={renaming.agentId}
          session={renaming.session}
          onClose={() => setRenaming(null)}
        />
      )}
    </div>
  );
}

function usePinnedActivitySessions(
  pins: readonly SessionPin[],
  feed: readonly AgentActivitySession[],
): AgentActivitySession[] {
  const outsideFeed = useMemo(() => {
    const listed = new Set(feed.map((item) => item.id));
    return pins.flatMap((pin) =>
      pin.item && !listed.has(activitySessionKey(pin.agentId, pin.sessionId))
        ? [pin.item]
        : [],
    );
  }, [pins, feed]);
  const enriched = useAgentActivitySessionsOf(outsideFeed);
  return useMemo(() => {
    const byKey = new Map(
      [...feed, ...enriched].map((item) => [item.id, item] as const),
    );
    return pins
      .flatMap((pin) => {
        const item = byKey.get(activitySessionKey(pin.agentId, pin.sessionId));
        return item ? [item] : [];
      })
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  }, [pins, feed, enriched]);
}

function AllAgentsSessionRow({
  item,
  pinned,
  onTogglePin,
  active,
  conversation,
  repositories,
  onRename,
  onOpen,
}: {
  item: AgentActivitySession;
  pinned: boolean;
  onTogglePin: () => void;
  active: boolean;
  conversation: string | undefined;
  repositories: ListedRepositories;
  onRename: (session: SessionView) => void;
  onOpen: () => void;
}) {
  const actions = useSessionRowActions(item.session.agentId, onRename);
  const session = {
    ...provisionalSessionView(item.session, getUser()?.profile.sub ?? ""),
    ...(repositories && { repositories }),
  };
  return (
    <SessionRow
      session={session}
      agent={item.agent}
      active={active}
      working={item.working}
      needsApproval={item.needsApproval}
      unread={item.unread}
      conversation={conversation}
      className={SIDEBAR_SESSION_ROW_CLASS}
      onResume={onOpen}
      onRename={() => actions.rename(session)}
      onDelete={() => void actions.delete(session)}
      {...(session.mode !== SessionMode.Terminal && {
        onReloadHistory: () => actions.reloadHistory(session),
      })}
      {...(actions.exportTimeline && {
        onExportTimeline: () => actions.exportTimeline?.(session),
      })}
      pinned={pinned}
      onTogglePin={onTogglePin}
    />
  );
}
