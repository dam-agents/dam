import type { CarbonIconType } from "@carbon/icons-react";
import {
  Checkmark,
  CheckmarkFilled,
  Close,
  Globe,
  Misuse,
} from "@carbon/icons-react";
import { type ApprovalView, wildcardHostReach } from "api-server-api";
import { match } from "ts-pattern";

import { useStore } from "../../../store.js";
import { continueLabel } from "../../spend/lib/copy.js";
import { localResetTime } from "../../spend/lib/format.js";
import {
  useApproveForChildren,
  useApproveHost,
  useApproveOnce,
  useApprovePermanent,
  useDenyForever,
  useDismissApproval,
} from "../api/mutations.js";
import { offeredByAgent } from "../lib/agent-options.js";
import { useEgressApprovalRestart } from "../lib/egress-approval-restart.js";

export type ApprovalActionId =
  | "allow-once"
  | "allow-permanent"
  | "allow-host"
  | "allow-children"
  | "dismiss"
  | "deny-forever";

export interface ApprovalAction {
  id: ApprovalActionId;
  label: string;
  icon: CarbonIconType;
  danger: boolean;
  disabled: boolean;
  tooltip?: string;
  resolvedLabel: string;
  run: () => Promise<boolean>;
}

interface ApprovalActions {
  actions: readonly ApprovalAction[];
  primary: ApprovalActionId;
  inflight: boolean;
  hostLabel: string | null;
  expiredNote: string | null;
  openSettings: () => void;
}

export function useApprovalActions(
  row: ApprovalView,
  ids: readonly string[] = [row.id],
): ApprovalActions {
  const approveOnce = useApproveOnce();
  const approvePermanent = useApprovePermanent();
  const approveHost = useApproveHost();
  const approveForChildren = useApproveForChildren();
  const showConfirm = useStore((s) => s.showConfirm);
  const denyForever = useDenyForever();
  const dismiss = useDismissApproval();
  const openAgentSettings = useStore((s) => s.openAgentSettings);
  const restart = useEgressApprovalRestart(row);

  const inflight =
    approveOnce.isPending ||
    approvePermanent.isPending ||
    approveHost.isPending ||
    approveForChildren.isPending ||
    denyForever.isPending ||
    dismiss.isPending;

  const live =
    row.status === "pending" && new Date(row.expiresAt).getTime() > Date.now();
  const hostLabel =
    row.payload.kind === "ext_authz" || row.payload.kind === "egress_proposal"
      ? row.payload.host
      : null;
  const allowOnceDisabled =
    row.type === "ext_authz" || row.type === "web_search" ? !live : false;

  const confirmed = async (
    confirm: (label: string) => Promise<boolean>,
    label: string,
    mutate: () => Promise<unknown>,
  ): Promise<boolean> => {
    if (!(await confirm(label))) return false;
    try {
      await mutate();
      return true;
    } catch {
      return false;
    }
  };

  const direct = async (mutate: () => Promise<unknown>): Promise<boolean> => {
    try {
      await mutate();
      return true;
    } catch {
      return false;
    }
  };

  const each = async (
    mutate: (input: { id: string }) => Promise<unknown>,
  ): Promise<void> => {
    for (const id of ids) await mutate({ id });
  };

  const continueText =
    row.payload.kind === "spend_limit"
      ? continueLabel(row.payload.amountMicros, row.payload.unit)
      : "Continue";

  const spendLimitActions: ApprovalAction[] = [
    {
      id: "allow-once",
      label: continueText,
      icon: Checkmark,
      danger: false,
      disabled: inflight || !live,
      tooltip: live
        ? undefined
        : `The question expired at ${localResetTime(row.expiresAt)} your time`,
      resolvedLabel: "Continued",
      run: () => direct(() => each(approveOnce.mutateAsync)),
    },
  ];

  const egressActions: ApprovalAction[] = [
    {
      id: "allow-once",
      label: "Allow once",
      icon: Checkmark,
      danger: false,
      disabled: inflight || allowOnceDisabled,
      tooltip: allowOnceDisabled
        ? "Original request already failed; pick Always allow to allow future retries"
        : undefined,
      resolvedLabel: "Allowed",
      run: () => direct(() => each(approveOnce.mutateAsync)),
    },
    {
      id: "allow-permanent",
      label: "Always allow…",
      icon: CheckmarkFilled,
      danger: false,
      disabled: inflight,
      tooltip: restart.permanentTooltip,
      resolvedLabel: "Always allowed",
      run: () =>
        confirmed(restart.confirmNarrow, "Allow & restart", () =>
          each(approvePermanent.mutateAsync),
        ),
    },
    ...(hostLabel
      ? [
          {
            id: "allow-host" as const,
            label: `Allow all of ${hostLabel}`,
            icon: Globe,
            danger: false,
            disabled: inflight,
            tooltip: restart.allowHostTooltip,
            resolvedLabel: `Allowed all of ${hostLabel}`,
            run: () =>
              confirmed(restart.confirmHost, "Allow & restart", () =>
                each(approveHost.mutateAsync),
              ),
          },
        ]
      : []),
    {
      id: "dismiss",
      label: "Deny",
      icon: Close,
      danger: true,
      disabled: inflight || !live,
      tooltip: live
        ? "Deny this single request — re-prompts on the next attempt"
        : "Original request already failed; nothing to dismiss",
      resolvedLabel: "Denied",
      run: () => direct(() => each(dismiss.mutateAsync)),
    },
    {
      id: "deny-forever",
      label: "Always deny…",
      icon: Misuse,
      danger: true,
      disabled: inflight,
      tooltip: restart.denyForeverTooltip,
      resolvedLabel: "Always denied",
      run: () =>
        confirmed(restart.confirmNarrow, "Deny & restart", () =>
          each(denyForever.mutateAsync),
        ),
    },
  ];

  const hostWideAction = egressActions.find((a) => a.id === "allow-host");
  const proposalActions: ApprovalAction[] = [
    {
      id: "allow-permanent",
      label: "Allow",
      icon: CheckmarkFilled,
      danger: false,
      disabled: inflight,
      tooltip: "Writes the rule the agent proposed",
      resolvedLabel: "Allowed",
      run: () =>
        confirmed(restart.confirmNarrow, "Allow & restart", () =>
          each(approvePermanent.mutateAsync),
        ),
    },
    ...(hostWideAction ? [hostWideAction] : []),
    {
      id: "dismiss",
      label: "Decline",
      icon: Close,
      danger: true,
      disabled: inflight || !live,
      tooltip: "Write no rule; the agent is told you declined",
      resolvedLabel: "Declined",
      run: () => direct(() => each(dismiss.mutateAsync)),
    },
  ];

  const flaggedSearch =
    row.payload.kind === "web_search" && row.payload.flagged !== undefined;
  const webSearchActions: ApprovalAction[] = [
    {
      id: "allow-once",
      label: "Allow once",
      icon: Checkmark,
      danger: false,
      disabled: inflight || allowOnceDisabled,
      tooltip: allowOnceDisabled
        ? flaggedSearch
          ? "The search already failed; the next one asks again"
          : "The search already failed; pick Always allow to let later searches through"
        : "Allow this search only — the next one asks again",
      resolvedLabel: "Allowed",
      run: () => direct(() => each(approveOnce.mutateAsync)),
    },
    {
      id: "allow-permanent",
      label: "Always allow web search",
      icon: CheckmarkFilled,
      danger: false,
      disabled: inflight,
      tooltip:
        "Every later web search of this agent goes ahead without asking, except a query that looks like it holds personal data or a secret. Change it under Web search in Network settings.",
      resolvedLabel: "Always allowed",
      run: () => direct(() => each(approvePermanent.mutateAsync)),
    },
    {
      id: "dismiss",
      label: "Deny",
      icon: Close,
      danger: true,
      disabled: inflight || !live,
      tooltip: live
        ? "Refuse this search only — the agent gets a failed search, and the next one asks again"
        : "The search already failed; nothing to deny",
      resolvedLabel: "Denied",
      run: () => direct(() => each(dismiss.mutateAsync)),
    },
    {
      id: "deny-forever",
      label: "Always deny web search",
      icon: Misuse,
      danger: true,
      disabled: inflight,
      tooltip:
        "Every later web search of this agent is refused without asking. Change it under Web search in Network settings.",
      resolvedLabel: "Always denied",
      run: () => direct(() => each(denyForever.mutateAsync)),
    },
  ];

  const mcpToolCallActions: ApprovalAction[] = [
    {
      id: "allow-once",
      label: "Allow once",
      icon: Checkmark,
      danger: false,
      disabled: inflight || !live,
      tooltip: live
        ? "Run this call only. The next call asks again."
        : "The hold ended and the call was refused, so there is nothing to allow",
      resolvedLabel: "Allowed",
      run: () => direct(() => each(approveOnce.mutateAsync)),
    },
    {
      id: "dismiss",
      label: "Deny",
      icon: Close,
      danger: true,
      disabled: inflight || !live,
      tooltip: live
        ? "Refuse this call only. The agent gets an error, and the next call asks again."
        : "The hold ended and the call was refused, so there is nothing to deny",
      resolvedLabel: "Denied",
      run: () => direct(() => each(dismiss.mutateAsync)),
    },
  ];

  const slackPostActions: ApprovalAction[] = [
    {
      id: "allow-once",
      label: "Allow once",
      icon: Checkmark,
      danger: false,
      disabled: inflight || !live,
      tooltip: live
        ? "Post this message there once, as the agent. A later post there asks again."
        : "The request ended, so nothing is posted",
      resolvedLabel: "Posted",
      run: () => direct(() => each(approveOnce.mutateAsync)),
    },
    {
      id: "dismiss",
      label: "Deny",
      icon: Close,
      danger: true,
      disabled: inflight || !live,
      tooltip: live
        ? "Drop this message. Nothing is posted."
        : "The request ended, so there is nothing to refuse",
      resolvedLabel: "Not posted",
      run: () => direct(() => each(dismiss.mutateAsync)),
    },
  ];

  const childRequest =
    row.payload.kind === "egress_proposal" && row.payload.forAgentId
      ? row.payload
      : null;
  const decline = proposalActions.find((a) => a.id === "dismiss")!;
  const confirmStopAsking = (): Promise<boolean> =>
    showConfirm(
      "This agent will be able to give any sub-agent or Environment it creates access to any named host, without asking you. Wildcard hosts, such as *.example.com, still ask. You can turn this off on the agent's Network access page.",
      "Stop asking for this agent?",
      { confirmLabel: "Allow and stop asking" },
    );
  const childRequestActions: ApprovalAction[] = childRequest
    ? childRequest.widerThanDriver
      ? [
          {
            id: "allow-permanent",
            label:
              ids.length > 1
                ? `Allow these ${String(ids.length)}`
                : "Allow this",
            icon: CheckmarkFilled,
            danger: false,
            disabled: inflight,
            tooltip:
              "Lets this one sub-agent or Environment make this request. You are asked again for others.",
            resolvedLabel: "Allowed",
            run: () =>
              confirmed(restart.confirmNarrow, "Allow & restart", () =>
                each(approvePermanent.mutateAsync),
              ),
          },
          ...(hostWideAction &&
          ids.length === 1 &&
          (childRequest.method !== "*" || childRequest.path !== "*")
            ? [hostWideAction]
            : []),
          {
            id: "allow-children",
            label: "Allow, and stop asking for its sub-agents and Environments",
            icon: Checkmark,
            danger: false,
            disabled: inflight,
            tooltip:
              "Allows this, and lets the agent give its sub-agents and Environments network access of their own from now on",
            resolvedLabel: "Allowed, and no longer asking",
            run: async () =>
              (await confirmStopAsking()) &&
              confirmed(restart.confirmNarrow, "Allow & restart", () =>
                each(approveForChildren.mutateAsync),
              ),
          },
          decline,
        ]
      : [
          {
            id: "allow-permanent",
            label:
              ids.length > 1
                ? `Allow these ${String(ids.length)}`
                : `Allow ${wildcardHostReach(childRequest.host)}`,
            icon: CheckmarkFilled,
            danger: false,
            disabled: inflight,
            tooltip:
              "Lets this one sub-agent or Environment reach these hosts. A wildcard always asks you.",
            resolvedLabel: "Allowed",
            run: () =>
              confirmed(restart.confirmNarrow, "Allow & restart", () =>
                each(approvePermanent.mutateAsync),
              ),
          },
          decline,
        ]
    : [];

  const actions = match(row.type)
    .with("spend_limit", () => spendLimitActions)
    .with("egress_proposal", () =>
      childRequest ? childRequestActions : proposalActions,
    )
    .with("web_search", () =>
      flaggedSearch
        ? webSearchActions.filter(
            (action) => action.id === "allow-once" || action.id === "dismiss",
          )
        : webSearchActions,
    )
    .with("mcp_tool_call", () => mcpToolCallActions)
    .with("slack_post", () => slackPostActions)
    .with("ext_authz", "acp_native", () => egressActions)
    .exhaustive()
    .filter((action) => offeredByAgent(row, action.id));
  const preferred: ApprovalActionId =
    row.type === "egress_proposal" ? "allow-permanent" : "allow-once";

  return {
    actions,
    primary:
      actions.find((action) => action.id === preferred)?.id ??
      actions.find((action) => !action.danger)?.id ??
      preferred,
    inflight,
    hostLabel,
    expiredNote:
      row.status === "expired" && row.type === "ext_authz"
        ? "The original request already failed. Always allow writes a rule that future retries match."
        : row.status === "expired" && flaggedSearch
          ? "The search already failed. The agent's next search with this query asks again."
          : row.status === "expired" && row.type === "web_search"
            ? "The search already failed. Always allow lets the agent's later searches through."
            : row.status === "expired" && row.type === "mcp_tool_call"
              ? "The hold ended and the call was refused. The agent's next call asks again."
              : row.status === "expired" && row.type === "slack_post"
                ? "Nobody answered in time, so the message was not posted."
                : null,
    openSettings: () => openAgentSettings(row.agentId, "network"),
  };
}
