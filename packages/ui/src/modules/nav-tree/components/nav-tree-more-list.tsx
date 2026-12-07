import { SESSION_TITLE_MAX_LENGTH } from "agent-runtime-api";
import type { AttentionTreeCounts } from "api-server-api";
import { type ReactNode, useRef, useState } from "react";

import { FOCUS_RING } from "@/components/ui/focus-ring";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

import { useDebouncedValue } from "../../../hooks/use-debounced-value.js";
import type { AgentView } from "../../../types.js";
import { AgentAvatar } from "../../agents/components/avatar/agent-avatar.js";
import { isOwnAgent } from "../../agents/lib/agent-editors.js";
import { SessionListSkeleton } from "../../sessions/components/session-list-skeleton.js";
import { useLoadOnScrollEnd } from "../hooks/use-load-on-scroll-end.js";
import { useMoreList } from "../hooks/use-more-list.js";
import type { MoreSections, ShownRows } from "../lib/more-list.js";
import { type MoreRowActions, NavTreeMoreRow } from "./nav-tree-more-row.js";
import { NavTreeMoreSections } from "./nav-tree-more-sections.js";

const SEARCH_DELAY_MS = 250;

const NOTE_BUTTON = cn(
  "flex h-8 w-full items-center gap-1 px-4 text-left text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
  FOCUS_RING,
);

function Note({ children }: { children: ReactNode }) {
  return (
    <p
      data-testid="nav-tree-more-note"
      className="px-4 py-3 text-sm text-muted-foreground"
    >
      {children}
    </p>
  );
}

function headerSummary(
  more: AttentionTreeCounts | null,
  sections: MoreSections | null,
): string {
  const working = more ? more.working : (sections?.running.length ?? 0);
  const running = working > 0 ? ` · ${working} running` : "";
  return `${more ? `${more.total} more` : "More"} sessions${running}`;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the "more" list of one Agent, shown beside the
 * tree: the Agent's avatar and name with the count of its other Sessions, or
 * on a Shared Agent only how many of them run, a "N new" button once
 * Sessions arrived after the list opened, a search by name, and the rows. Rows load page by page as the list scrolls to its end.
 * It mounts only while the list is open, since reading the Agent's own list
 * wakes the Agent.
 */
export function NavTreeMoreList({
  agent,
  more,
  rows,
  actions,
}: {
  agent: AgentView;
  more: AttentionTreeCounts | null;
  rows: ShownRows;
  actions: MoreRowActions;
}) {
  const [typed, setTyped] = useState("");
  const title = useDebouncedValue(
    typed.trim().slice(0, SESSION_TITLE_MAX_LENGTH),
    SEARCH_DELAY_MS,
  );
  const { list, searching, results, sections, refresh } = useMoreList(
    agent.id,
    rows,
    title,
  );
  const shared = !isOwnAgent(agent);
  const scrollRef = useRef<HTMLDivElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPageFailed } = list;
  useLoadOnScrollEnd({
    rootRef: scrollRef,
    endRef,
    enabled:
      hasNextPage &&
      !isFetchingNextPage &&
      !fetchNextPageFailed &&
      !list.loading,
    onEnd: () => void list.fetchNextPage(),
  });

  const fresh = sections?.fresh ?? 0;
  const empty = searching
    ? results.length === 0
    : !!sections &&
      sections.running.length === 0 &&
      sections.earlier.length === 0;
  const settled =
    !list.loading && !list.failed && !list.provisional && !hasNextPage;

  return (
    <div
      data-testid="nav-tree-more-list"
      data-agent-id={agent.id}
      data-provisional={list.provisional ? "true" : undefined}
      className="flex max-h-[min(560px,var(--radix-popover-content-available-height))] min-h-0 flex-col"
    >
      <div className="flex items-center gap-2.5 px-4 pt-3.5 pb-2">
        <AgentAvatar name={agent.name} avatar={agent.avatar} size={28} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold text-foreground">
            {agent.name}
          </div>
          <div
            data-testid="nav-tree-more-summary"
            className="truncate font-mono text-xs text-muted-foreground"
          >
            {headerSummary(more, sections)}
          </div>
        </div>
        {fresh > 0 && (
          <button
            type="button"
            onClick={refresh}
            data-testid="nav-tree-more-new"
            className={cn(
              "shrink-0 rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:border-muted-foreground hover:text-foreground",
              FOCUS_RING,
            )}
          >
            {fresh} new
          </button>
        )}
      </div>
      <div className="px-4 pb-1.5">
        <Input
          type="search"
          size="sm"
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          placeholder="Search by name"
          aria-label="Search sessions by name"
          autoComplete="off"
          data-testid="nav-tree-more-search"
        />
      </div>
      <div
        ref={scrollRef}
        data-testid="nav-tree-more-rows"
        aria-busy={list.provisional || (list.loading && !list.failed)}
        className="min-h-0 flex-1 overflow-y-auto pb-2"
      >
        {list.loading && !list.failed && (
          <div className="px-4">
            <SessionListSkeleton />
          </div>
        )}
        {list.failed && (
          <button
            type="button"
            onClick={() => void list.retry()}
            disabled={list.retrying}
            data-testid="nav-tree-more-failed"
            className={NOTE_BUTTON}
          >
            Couldn't load sessions. Retry
            {list.retrying && <Spinner />}
          </button>
        )}
        {searching
          ? results.map((entry) => (
              <NavTreeMoreRow
                key={entry.session.sessionId}
                entry={entry}
                shared={shared}
                actions={actions}
              />
            ))
          : sections && (
              <NavTreeMoreSections
                agentId={agent.id}
                sections={sections}
                shared={shared}
                actions={actions}
              />
            )}
        {empty && settled && (
          <Note>
            {searching
              ? `No session matches "${title}".`
              : "No other sessions."}
          </Note>
        )}
        {hasNextPage && fetchNextPageFailed && (
          <button
            type="button"
            onClick={() => void list.fetchNextPage()}
            className={NOTE_BUTTON}
          >
            Couldn't load the rest. Retry
          </button>
        )}
        {isFetchingNextPage && (
          <div className="flex justify-center py-2">
            <Spinner />
          </div>
        )}
        <div ref={endRef} aria-hidden className="h-px" />
      </div>
    </div>
  );
}
