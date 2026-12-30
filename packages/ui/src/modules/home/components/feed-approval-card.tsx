import type { ApprovalView } from "api-server-api";
import { useState } from "react";

import { cn } from "@/lib/utils";

import { AgentAvatar } from "../../agents/components/avatar/agent-avatar.js";
import { AgentContentScope } from "../../agents/contexts/outside-content-context.js";
import { AllowedForParentNote } from "../../approvals/components/allowed-for-parent-note.js";
import { ApprovalActionsMenu } from "../../approvals/components/approval-actions-menu.js";
import { ApprovalDetailText } from "../../approvals/components/approval-detail-text.js";
import { EgressRequestContent } from "../../approvals/components/egress-request-content.js";
import { SlackPostPreview } from "../../approvals/components/slack-post-preview.js";
import { useApprovalActions } from "../../approvals/hooks/use-approval-actions.js";
import { useAppConnections } from "../../connections/api/queries.js";
import {
  approvalHeadline,
  approvalHideHint,
  approvalReason,
  isRefusedLabel,
} from "../lib/approval-copy.js";
import { FeedToolCallCard } from "./feed-tool-call-card.js";

export interface FeedApprovalCardProps {
  approval: ApprovalView;
  ids?: readonly string[];
  agentName: string;
  avatarName: string | undefined;
  avatar: string | null | undefined;
  meta: string;
  onDismiss: () => void;
  resolvedLabel?: string | null;
  onResolved?: (label: string) => void;
}

export function FeedApprovalCard(props: FeedApprovalCardProps) {
  const { payload } = props.approval;
  return payload.kind === "mcp_tool_call" ? (
    <FeedToolCallCard {...props} payload={payload} />
  ) : (
    <FeedRequestCard {...props} />
  );
}

function FeedRequestCard({
  approval,
  ids = [approval.id],
  agentName,
  avatarName,
  avatar,
  meta,
  onDismiss,
  resolvedLabel = null,
  onResolved,
}: FeedApprovalCardProps) {
  const { actions, primary, inflight, hostLabel, expiredNote, openSettings } =
    useApprovalActions(approval, ids);
  const flaggedSearch =
    approval.payload.kind === "web_search" &&
    approval.payload.flagged !== undefined;
  const reason = approvalReason(approval);
  const { data: connections } = useAppConnections();
  const connectionName = (id: string) =>
    connections?.find((connection) => connection.id === id)?.name;
  const [ownResolved, setOwnResolved] = useState<string | null>(null);
  const resolved = resolvedLabel ?? ownResolved;

  const act = async (run: () => Promise<boolean>, label: string) => {
    if (!(await run())) return;
    setOwnResolved(label);
    onResolved?.(label);
  };

  return (
    <div
      data-testid="feed-approval-card"
      className="group w-full rounded-lg border border-border bg-card/80 p-5 text-left"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="mb-1 flex items-center gap-1.5 text-sm text-muted-foreground">
            {!resolved && (
              <span className="size-2 shrink-0 rounded-full bg-warning" />
            )}
            {avatarName !== undefined && (
              <AgentAvatar name={avatarName} avatar={avatar} size={20} />
            )}
            <span className="truncate">{agentName}</span>
          </div>
          <p className="flex items-center gap-2 text-md leading-snug font-semibold text-foreground">
            <span className="min-w-0">{approvalHeadline(approval)}</span>
          </p>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          title={approvalHideHint(approval)}
          className="shrink-0 text-sm text-muted-foreground opacity-0 transition-all group-hover:opacity-100 hover:text-foreground"
        >
          Dismiss
        </button>
      </div>

      {approval.payload.kind === "slack_post" ? (
        <div className="mt-3">
          <AgentContentScope agentId={approval.agentId}>
            <SlackPostPreview payload={approval.payload} sender={agentName} />
          </AgentContentScope>
        </div>
      ) : (
        <div className="mt-3 flex min-w-0 items-center gap-2 overflow-hidden rounded-md border border-border/50 bg-muted/40 px-2.5 py-1.5">
          <span
            className={cn(
              "min-w-0 font-mono text-sm text-muted-foreground",
              flaggedSearch
                ? "break-all"
                : approval.type !== "spend_limit" && "truncate",
            )}
          >
            <ApprovalDetailText
              approval={approval}
              connectionName={connectionName}
            />
          </span>
          {ids.length > 1 && (
            <span className="ml-auto shrink-0 text-sm text-muted-foreground">
              {ids.length} requests
            </span>
          )}
        </div>
      )}

      {reason && (
        <p
          data-testid="feed-approval-reason"
          className="mt-2 text-sm text-muted-foreground break-words"
        >
          {reason}
        </p>
      )}

      <AllowedForParentNote approval={approval} className="mt-2" />
      <EgressRequestContent approval={approval} className="mt-2" />
      {expiredNote && (
        <p className="mt-2 text-sm text-muted-foreground">{expiredNote}</p>
      )}

      <div className="-mx-5 -mb-5 mt-3 flex items-center justify-between border-t border-border px-5 py-2.5">
        <span className="text-sm text-muted-foreground">{meta}</span>
        {resolved ? (
          <span
            className={cn(
              "text-sm",
              isRefusedLabel(resolved) ? "text-danger" : "text-success",
            )}
          >
            {resolved}
          </span>
        ) : (
          <div className="flex items-center gap-2">
            <ApprovalActionsMenu
              actions={actions}
              inline={[primary]}
              inflight={inflight}
              hostLabel={hostLabel}
              openSettings={openSettings}
              onRun={(action) => void act(action.run, action.resolvedLabel)}
            />
          </div>
        )}
      </div>
    </div>
  );
}
