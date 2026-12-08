import type { Sender } from "agent-runtime-api";
import type { CostReviewOffer } from "../cost-reviews/types.js";
import type { SecurityCheckNotice } from "../security-checks/types.js";
import type { DefaultKind } from "../harness-config/types.js";
import type { SessionMode, SessionType } from "../sessions/types.js";

export const ATTENTION_FEED_LIMIT = 200;

// UNIT_BOUNDARY_DESCRIPTION: the unit "All sessions" adds when it loads more, so the flat list grows by a screenful rather than by the whole record.
export const ATTENTION_PAGE_LIMIT = 20;

export type AttentionItemKind =
  | "session"
  | "approval"
  | "default-model"
  | "outage-alert"
  | "owner-question"
  | "security-check";

/**
 * UNIT_BOUNDARY_DESCRIPTION: why an Agent's saved default needs its owner:
 * the Agent holds no model provider to run on, its model's provider is no
 * longer the Agent's, or the conversion of an old default runs it on another
 * model than the one its setting named. A default with no model is none of
 * these, since its runs take the automatic model.
 */
export type DefaultModelState = "no-provider" | "provider-gone" | "changed";

export interface DefaultModelNotice {
  id: string;
  agentId: string;
  kinds: DefaultKind[];
  state: DefaultModelState;
  harness: string;
  model: string | null;
  changedFrom: string | null;
}

export type OutageAlertAffectedBy = "schedule" | "slack" | "telegram";

export interface OutageAlertAgent {
  agentId: string;
  name: string;
  affectedBy: OutageAlertAffectedBy[];
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: an outage alert of the caller: a provider outage
 * that hits their agents, told until the provider works again, then shown as
 * recovered for a while. The id holds the template, the start time and the
 * state, so a dismissal hides only this outage in this state.
 */
export interface OutageAlertNotice {
  id: string;
  templateId: string;
  since: string;
  recoveredAt: string | null;
  statusPageUrl: string | null;
  agents: OutageAlertAgent[];
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: a question a sub-agent waits on, told to its
 * owner wherever they are: the sub-agent and what to call it, the question,
 * the time it waits until, and the Agent and Session whose chat puts the
 * question to the owner, where they answer it. The Session is null when the
 * sub-agent's start recorded none.
 */
export interface OwnerQuestionNotice {
  id: string;
  title: string;
  text: string;
  askedAt: string;
  answerBy: string;
  agentId: string;
  sessionId: string | null;
}

// UNIT_BOUNDARY_DESCRIPTION: what a dismissal of a sub-agent's question names: the sub-agent and the time it asked, so a later question of the same sub-agent is told again.
export const ownerQuestionNoticeKey = (
  notice: Pick<OwnerQuestionNotice, "id" | "askedAt">,
): string => `${notice.id}:${notice.askedAt}`;

export interface AttentionItem {
  agentId: string;
  sessionId: string;
  mode: SessionMode;
  type: SessionType;
  title: string | null;
  scheduleId: string | null;
  threadTs: string | null;
  harness: string | null;
  createdAt: string;
  activityAt: string | null;
  seenAt: string | null;
  working: boolean;
  failed: boolean;
  promptedAt: string | null;
  startedBy?: Sender;
}

export interface AttentionTreeCounts {
  total: number;
  unread: number;
  failed: number;
  working: number;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: one owned Agent's group in the left nav tree,
 * read from the attention record: the recent rows the owner wrote in, at most
 * three and never a pinned one, and the counts behind the "N more" line.
 * Unread and failed count only Sessions the owner wrote in, and failed only
 * while the owner has not seen the Session since it failed.
 */
export interface AttentionTreeAgent {
  agentId: string;
  recent: AttentionItem[];
  more: AttentionTreeCounts;
}

export interface DismissedEntry {
  kind: AttentionItemKind;
  id: string;
  at: string;
}

export interface AttentionList {
  items: AttentionItem[];
  dismissed: DismissedEntry[];
  defaultModels: DefaultModelNotice[];
  outageAlerts: OutageAlertNotice[];
  costReviews: CostReviewOffer[];
  ownerQuestions: OwnerQuestionNotice[];
  securityChecks: SecurityCheckNotice[];
}

export interface AttentionListCursor {
  activityAt: string;
  sessionId: string;
}

export interface AttentionSessionPage {
  items: AttentionItem[];
  nextCursor: AttentionListCursor | null;
}

export interface AttentionDismissal {
  kind: AttentionItemKind;
  id: string;
}

export interface AttentionService {
  listForOwner(): Promise<AttentionList>;
  listForOwnerPage(input: {
    after?: AttentionListCursor | undefined;
    limit?: number | undefined;
  }): Promise<AttentionSessionPage>;
  sessionsForAgent(agentId: string): Promise<AttentionItem[]>;
  treeForOwner(): Promise<AttentionTreeAgent[]>;
  dismiss(input: { items: readonly AttentionDismissal[] }): Promise<void>;
}
