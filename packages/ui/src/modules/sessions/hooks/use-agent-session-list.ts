import { sessionCategoryOf, SessionMode } from "api-server-api";
import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";

import { failedLoad } from "../../../lib/failed-load.js";
import { useStore } from "../../../store.js";
import type { SessionView } from "../../../types.js";
import {
  useAgent,
  useAgentRunState,
  useIsAgentAnswerableSoon,
  useIsAgentOperable,
} from "../../agents/api/queries.js";
import { useWakeAgent } from "../../agents/hooks/use-wake-agent.js";
import { isOwnAgent } from "../../agents/lib/agent-editors.js";
import { holds } from "../../agents/lib/agent-permissions.js";
import { useApprovalsForAgent } from "../../approvals/api/queries.js";
import { useAttention } from "../../home/api/queries.js";
import { isUnreadSession } from "../../home/lib/unread.js";
import { useSessionSpend } from "../../spend/api/queries.js";
import { useAgentBackgroundWork } from "../api/background-work.js";
import {
  useAgentSession,
  useProvisionalSessions,
  useSessionPages,
} from "../api/queries.js";
import {
  type SessionListFilter,
  sessionListNarrowing,
} from "../lib/agent-session-filters.js";
import { draftKey, keysWithDraftContent } from "../lib/draft-key.js";
import { shownSessionId } from "../lib/shown-session.js";
import { useSessionConversations } from "../lib/use-session-conversations.js";

const EMPTY: never[] = [];

export function useAgentSessionList(
  agentId: string,
  filter?: SessionListFilter,
) {
  const sessionId = useStore(shownSessionId);
  const busy = useStore((s) => s.busy);
  const pendingPermissions = useStore((s) => s.pendingPermissions);
  const sessionFilter = useStore((s) => s.sessionFilter);
  const shownHere = useStore((s) =>
    s.selectedAgent === agentId ? shownSessionId(s) : null,
  );
  const narrowing = sessionListNarrowing(filter);

  const agent = useAgent(agentId);
  const terminals = !agent || holds(agent.access, "terminal:manage");
  const unreadMarks = !agent || isOwnAgent(agent);
  const operable = useIsAgentOperable(agentId);
  const answerableSoon = useIsAgentAnswerableSoon(agentId);
  const conversationOf = useSessionConversations(agentId);
  const {
    sessions: listed,
    isFetching,
    hasNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
    data,
    dataUpdatedAt,
    errorUpdatedAt,
    fetchNextPage,
    refetch,
  } = useSessionPages(agentId, sessionFilter, {
    enabled: answerableSoon,
    activeSessionId: sessionId,
    narrowing,
  });
  const shownOutside =
    !!shownHere &&
    (!!narrowing.channelTypes || !!narrowing.status) &&
    !!listed &&
    !listed.some((s) => s.sessionId === shownHere);
  const { data: shownSession } = useAgentSession(
    agentId,
    shownOutside ? shownHere : null,
    { enabled: answerableSoon },
  );
  const lastKnown = useProvisionalSessions(agentId, listed === undefined);
  const provisional = listed === undefined && !!lastKnown?.length;
  const sessions: SessionView[] = useMemo(
    () =>
      listed && shownOutside && shownSession
        ? [...listed, shownSession]
        : (listed ?? (provisional ? lastKnown : undefined) ?? EMPTY),
    [listed, shownOutside, shownSession, provisional, lastKnown],
  );
  const loading =
    listed === undefined && !provisional && (isFetching || !operable);
  const runState = useAgentRunState(agentId);
  const restarting = useStore((s) => s.restartingAgents.has(agentId));
  const { wake } = useWakeAgent();
  const notWaking =
    loading &&
    lastKnown !== undefined &&
    runState === "hibernated" &&
    !restarting;
  const asleep =
    !restarting &&
    (runState === "hibernated" ||
      runState === "over_budget" ||
      runState === "error");

  const visible = useMemo(
    () =>
      sessions.filter(
        (s) =>
          sessionFilter.includes(sessionCategoryOf(s)) &&
          (terminals || s.mode !== SessionMode.Terminal),
      ),
    [sessions, sessionFilter, terminals],
  );

  const costs = useSessionSpend(agentId, sessions);
  const { data: approvals = EMPTY } = useApprovalsForAgent(agentId);
  const questions = useAttention().data?.ownerQuestions;
  const approvalSessions = useMemo(() => {
    const set = new Set<string>();
    for (const a of approvals)
      if (a.status === "pending" && a.sessionId) set.add(a.sessionId);
    for (const q of questions ?? [])
      if (q.agentId === agentId && q.sessionId) set.add(q.sessionId);
    return set;
  }, [approvals, questions, agentId]);

  const backgroundWork = useAgentBackgroundWork(agentId);
  const backgroundWorkBySession = useMemo(
    () => new Map(backgroundWork.map((s) => [s.sessionId, s.items])),
    [backgroundWork],
  );

  const draftKeys = useStore(useShallow((s) => keysWithDraftContent(s.drafts)));
  const draftKeySet = useMemo(() => new Set(draftKeys), [draftKeys]);

  const rowState = (s: SessionView) => {
    const open = s.sessionId === sessionId;
    const terminal = s.mode === SessionMode.Terminal;
    return {
      active: open,
      working: terminal ? !!s.running : (open && busy) || !!s.running,
      needsApproval:
        approvalSessions.has(s.sessionId) ||
        pendingPermissions.some((p) => p.sessionId === s.sessionId),
      unread: unreadMarks && isUnreadSession(s, { open }),
      draft: !terminal && draftKeySet.has(draftKey(agentId, s.sessionId)),
      backgroundWork: backgroundWorkBySession.get(s.sessionId),
      cost: costs.get(s.sessionId),
      conversation: conversationOf(s),
    };
  };

  return {
    sessions: visible,
    rowState,
    operable,
    answerable: answerableSoon,
    loading,
    provisional,
    failed:
      notWaking ||
      (answerableSoon && !provisional && failedLoad({ data, errorUpdatedAt })),
    retrying: isFetching,
    retry: notWaking || asleep ? () => wake(agentId) : refetch,
    asleep,
    fetching: isFetching,
    listedAt: listed === undefined ? 0 : dataUpdatedAt,
    failedAt: errorUpdatedAt,
    hasNextPage,
    isFetchingNextPage,
    fetchNextPageFailed: isFetchNextPageError,
    fetchNextPage,
  };
}
