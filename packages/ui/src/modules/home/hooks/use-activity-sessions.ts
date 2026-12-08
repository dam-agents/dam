import {
  type ApprovalView,
  ATTENTION_FEED_LIMIT,
  type AttentionItem,
  type OwnerQuestionNotice,
} from "api-server-api";
import { useMemo } from "react";

import { useStore } from "../../../store.js";
import type { AgentView } from "../../../types.js";
import { useAgentsList } from "../../agents/api/queries.js";
import { useApprovalsForOwner } from "../../approvals/api/queries.js";
import { useAttention } from "../api/queries.js";
import {
  type ActivitySession,
  activitySessionKey,
  toActivitySessions,
} from "../lib/activity-sessions.js";

export type AgentActivitySession = ActivitySession & { agent: AgentView };

const NO_QUESTIONS: readonly OwnerQuestionNotice[] = [];

function useOpenSessionKey() {
  return useStore((s) =>
    s.view === "chat" && s.selectedAgent && s.sessionId
      ? `${s.selectedAgent}:${s.sessionId}`
      : null,
  );
}

function agentActivitySessions(
  attention: readonly AttentionItem[],
  agents: readonly AgentView[],
  approvals: readonly ApprovalView[],
  questions: readonly OwnerQuestionNotice[],
  openSessionKey: string | null,
): AgentActivitySession[] {
  const byId = new Map(agents.map((agent) => [agent.id, agent]));
  const running = new Set(
    agents.filter((a) => a.state === "running").map((a) => a.id),
  );
  const waiting = new Set([
    ...approvals.flatMap((a) =>
      a.status === "pending" && a.sessionId
        ? [activitySessionKey(a.agentId, a.sessionId)]
        : [],
    ),
    ...questions.flatMap((q) =>
      q.sessionId ? [activitySessionKey(q.agentId, q.sessionId)] : [],
    ),
  ]);
  return toActivitySessions(attention, running, waiting).flatMap((item) => {
    const agent = byId.get(item.session.agentId);
    if (!agent) return [];
    return [
      { ...item, agent, unread: item.unread && item.id !== openSessionKey },
    ];
  });
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the owner's newest Sessions from the shared attention reply, which Home's cards and the tree's own hints read.
 */
export function useActivitySessions() {
  const attention = useAttention();
  const approvals = useApprovalsForOwner();
  const agents = useAgentsList();
  const openSessionKey = useOpenSessionKey();

  const items = useMemo<AgentActivitySession[]>(
    () =>
      agentActivitySessions(
        attention.data?.items ?? [],
        agents,
        approvals.data ?? [],
        attention.data?.ownerQuestions ?? [],
        openSessionKey,
      ),
    [attention.data, approvals.data, agents, openSessionKey],
  );

  return {
    items,
    openSessionKey,
    complete:
      attention.isSuccess && attention.data.items.length < ATTENTION_FEED_LIMIT,
    loading: attention.isPending,
    unreadable: attention.isError,
  };
}

export function useAgentActivitySessionsOf(
  attention: readonly AttentionItem[],
): AgentActivitySession[] {
  const approvals = useApprovalsForOwner();
  const questions = useAttention().data?.ownerQuestions ?? NO_QUESTIONS;
  const agents = useAgentsList();
  const openSessionKey = useOpenSessionKey();
  return useMemo(
    () =>
      agentActivitySessions(
        attention,
        agents,
        approvals.data ?? [],
        questions,
        openSessionKey,
      ),
    [attention, agents, approvals.data, questions, openSessionKey],
  );
}
