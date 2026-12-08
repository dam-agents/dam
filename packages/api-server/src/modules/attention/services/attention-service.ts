import {
  ATTENTION_FEED_LIMIT,
  ATTENTION_PAGE_LIMIT,
  ownerQuestionNoticeKey,
  type AttentionItem,
  type AttentionList,
  type AttentionService,
  type AttentionSessionPage,
  type AttentionTreeAgent,
  type CostReviewOffer,
  type DefaultModelNotice,
  type OutageAlertNotice,
  type OwnerQuestionNotice,
  type SecurityCheckNotice,
  type SecurityCheckReport,
  type SessionMode,
  type SessionType,
} from "api-server-api";

import type {
  AttentionItemKind,
  AttentionRecordRow,
  DismissalRow,
} from "../domain/types.js";
import { attentionTree } from "../domain/tree.js";
import type { AttentionRepository } from "../infrastructure/attention-repository.js";

const AGENT_SESSIONS_LIMIT = 50;

export function toItem(row: AttentionRecordRow): AttentionItem {
  return {
    agentId: row.agentId,
    sessionId: row.sessionId,
    mode: row.mode as SessionMode,
    type: row.type as SessionType,
    title: row.title,
    scheduleId: row.scheduleId,
    threadTs: row.threadTs,
    harness: row.harness,
    createdAt: row.createdAt.toISOString(),
    activityAt: row.activityAt?.toISOString() ?? null,
    seenAt: row.seenAt?.toISOString() ?? null,
    working: row.working,
    failed: row.failed,
    promptedAt: row.promptedAt?.toISOString() ?? null,
    ...(row.startedBySub && {
      startedBy: {
        sub: row.startedBySub,
        ...(row.startedByEmail && { email: row.startedByEmail }),
      },
    }),
  };
}

const agentOfDefaultModelNoticeId = (id: string): string =>
  id.slice(0, Math.max(0, id.lastIndexOf(":")));

/**
 * UNIT_BOUNDARY_DESCRIPTION: the alert for a security check's report. Its
 * Session is the newest one the check's Schedule opened before the report,
 * which is where the assistant described the problems, so the alert opens
 * that chat and nothing runs again. A later run that has not reported yet
 * is not it. Null when the session list no longer holds one.
 */
function securityCheckNotice(
  report: SecurityCheckReport,
  records: readonly AttentionRecordRow[],
): SecurityCheckNotice {
  const reportedAt = new Date(report.reportedAt).getTime();
  const [latest] = records
    .filter(
      (row) =>
        row.agentId === report.agentId &&
        row.scheduleId !== null &&
        row.scheduleId === report.scheduleId &&
        row.createdAt.getTime() <= reportedAt,
    )
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  return {
    id: report.reportedAt,
    agentId: report.agentId,
    sessionId: latest?.sessionId ?? null,
    problems: report.problems,
    reportedAt: report.reportedAt,
  };
}

function staleDismissals(
  dismissals: readonly DismissalRow[],
  kind: AttentionItemKind,
  current: readonly { id: string }[] | null,
): DismissalRow[] {
  if (current === null) return [];
  const ids = new Set(current.map((notice) => notice.id));
  return dismissals.filter((d) => d.kind === kind && !ids.has(d.itemId));
}

export function createAttentionService(deps: {
  repo: AttentionRepository;
  ownerSub: string;
  ownsApproval: (approvalId: string) => Promise<boolean>;
  ownsAgent: (agentId: string) => Promise<boolean>;
  ownedAgentIds: () => Promise<string[]>;
  pinnedKeys: () => Promise<ReadonlySet<string>>;
  defaultModelNotices: () => Promise<DefaultModelNotice[]>;
  outageAlerts: () => Promise<OutageAlertNotice[]>;
  costReviews: () => Promise<CostReviewOffer[]>;
  ownerQuestions?: () => Promise<OwnerQuestionNotice[]>;
  securityCheck?: () => Promise<SecurityCheckReport | null>;
  log: (message: string) => void;
}): AttentionService {
  // UNIT_BOUNDARY_DESCRIPTION: the questions the owner's sub-agents wait on now, or null when they cannot be read, so a failed read never looks like "no question waits" and clears a dismissal.
  const currentOwnerQuestions = (): Promise<OwnerQuestionNotice[] | null> =>
    (deps.ownerQuestions?.() ?? Promise.resolve([])).catch((err: Error) => {
      deps.log(`[attention] sub-agent questions: ${err.message}`);
      return null;
    });

  // UNIT_BOUNDARY_DESCRIPTION: the security check's report as it stands now, or null when it cannot be read, so a failed read never looks like "nothing to tell" and clears a dismissal.
  const currentSecurityChecks = (): Promise<SecurityCheckReport[] | null> =>
    (deps.securityCheck?.() ?? Promise.resolve(null)).then(
      (report) => (report === null ? [] : [report]),
      (err: Error) => {
        deps.log(`[attention] security check: ${err.message}`);
        return null;
      },
    );

  return {
    async listForOwner(): Promise<AttentionList> {
      const [
        records,
        allDismissals,
        notices,
        alerts,
        costReviews,
        ownerQuestions,
        securityReports,
      ] = await Promise.all([
        deps.repo.listForOwner(deps.ownerSub, ATTENTION_FEED_LIMIT),
        deps.repo.listDismissals(deps.ownerSub),
        deps.defaultModelNotices().catch((err: Error) => {
          deps.log(`[attention] default-model notices: ${err.message}`);
          return null;
        }),
        deps.outageAlerts().catch((err: Error) => {
          deps.log(`[attention] outage alerts: ${err.message}`);
          return null;
        }),
        deps.costReviews().catch((err: Error) => {
          deps.log(`[attention] cost reviews: ${err.message}`);
          return [];
        }),
        currentOwnerQuestions(),
        currentSecurityChecks(),
      ]);
      const securityChecks =
        securityReports?.map((report) =>
          securityCheckNotice(report, records),
        ) ?? null;
      const resolved = [
        ...staleDismissals(allDismissals, "default-model", notices),
        ...staleDismissals(allDismissals, "outage-alert", alerts),
        ...staleDismissals(
          allDismissals,
          "owner-question",
          ownerQuestions?.map((q) => ({ id: ownerQuestionNoticeKey(q) })) ??
            null,
        ),
        ...staleDismissals(allDismissals, "security-check", securityChecks),
      ];
      for (const kind of [
        "default-model",
        "outage-alert",
        "owner-question",
        "security-check",
      ] as const) {
        const ids = resolved
          .filter((d) => d.kind === kind)
          .map((d) => d.itemId);
        if (ids.length > 0)
          await deps.repo.deleteDismissals(deps.ownerSub, kind, ids);
      }
      const dismissals = allDismissals.filter((d) => !resolved.includes(d));
      return {
        defaultModels: notices ?? [],
        outageAlerts: alerts ?? [],
        costReviews,
        ownerQuestions: ownerQuestions ?? [],
        securityChecks: securityChecks ?? [],
        items: records.map(toItem),
        dismissed: dismissals.map((d) => ({
          kind: d.kind,
          id: d.itemId,
          at: d.dismissedAt.toISOString(),
        })),
      };
    },

    async listForOwnerPage(input): Promise<AttentionSessionPage> {
      const limit = input.limit ?? ATTENTION_PAGE_LIMIT;
      // UNIT_BOUNDARY_DESCRIPTION: one row past the page tells the reader there is another page without a second count query; the row itself is not sent.
      const rows = await deps.repo.listForOwnerPage(deps.ownerSub, {
        after: input.after,
        limit: limit + 1,
      });
      const page = rows.slice(0, limit);
      const last = page.at(-1);
      return {
        items: page.map(toItem),
        nextCursor:
          rows.length > limit && last
            ? {
                activityAt: (last.activityAt ?? last.createdAt).toISOString(),
                sessionId: last.sessionId,
              }
            : null,
      };
    },

    async sessionsForAgent(agentId) {
      if (!(await deps.ownsAgent(agentId))) return [];
      const records = await deps.repo.listForOwnerAgent(
        deps.ownerSub,
        agentId,
        AGENT_SESSIONS_LIMIT,
      );
      return records.map(toItem);
    },

    async treeForOwner(): Promise<AttentionTreeAgent[]> {
      const [agentIds, rows, pinnedKeys] = await Promise.all([
        deps.ownedAgentIds(),
        deps.repo.listForOwnerTree(deps.ownerSub),
        deps.pinnedKeys(),
      ]);
      return attentionTree(agentIds, rows, pinnedKeys).map((agent) => ({
        agentId: agent.agentId,
        recent: agent.recent.map(toItem),
        more: agent.more,
      }));
    },

    async dismiss({ items }) {
      const at = new Date();
      const sessions = items.filter((item) => item.kind === "session");
      const owned =
        sessions.length > 0
          ? await deps.repo.ownedSessionKeys(deps.ownerSub)
          : new Set<string>();

      const approvals = await Promise.all(
        items
          .filter((item) => item.kind === "approval")
          .map(async (item) => ({
            item,
            owned: await deps.ownsApproval(item.id),
          })),
      );

      const defaultModels = await Promise.all(
        items
          .filter((item) => item.kind === "default-model")
          .map(async (item) => ({
            item,
            owned: await deps.ownsAgent(agentOfDefaultModelNoticeId(item.id)),
          })),
      );

      const outageAlerts = items.filter((item) => item.kind === "outage-alert");
      const currentAlerts = new Set(
        outageAlerts.length > 0
          ? (
              await deps.outageAlerts().catch((err: Error) => {
                deps.log(`[attention] outage alerts: ${err.message}`);
                return [];
              })
            ).map((alert) => alert.id)
          : [],
      );

      const ownerQuestions = items.filter(
        (item) => item.kind === "owner-question",
      );
      const currentQuestions = new Set(
        ownerQuestions.length > 0
          ? ((await currentOwnerQuestions()) ?? []).map(ownerQuestionNoticeKey)
          : [],
      );

      const securityChecks = items.filter(
        (item) => item.kind === "security-check",
      );
      const currentChecks = new Set(
        securityChecks.length > 0
          ? ((await currentSecurityChecks()) ?? []).map(
              (report) => report.reportedAt,
            )
          : [],
      );

      await deps.repo.setDismissals(
        deps.ownerSub,
        [
          ...sessions.filter((item) => owned.has(item.id)),
          ...approvals.filter((a) => a.owned).map((a) => a.item),
          ...defaultModels.filter((d) => d.owned).map((d) => d.item),
          ...outageAlerts.filter((item) => currentAlerts.has(item.id)),
          ...ownerQuestions.filter((item) => currentQuestions.has(item.id)),
          ...securityChecks.filter((item) => currentChecks.has(item.id)),
        ].map((item) => ({ kind: item.kind, itemId: item.id })),
        at,
      );
    },
  };
}
