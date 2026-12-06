import {
  type ApprovalView,
  flaggedQueryNote,
  type McpToolCallPayload,
  type SpendLimitPayload,
  type SpendLimitScope,
  templateToolCallOf,
  toolCallObject,
  WEB_SEARCH_FOLLOW_UP_QUERIES,
} from "api-server-api";
import { match } from "ts-pattern";

import {
  AGENT_LIMIT_NAME,
  allAgentsConnectionLimitName,
  connectionLimitName,
  OWN_LIMIT_NAME,
} from "../../spend/lib/copy.js";
import { formatSpendOf, localResetTime } from "../../spend/lib/format.js";

export const ALL_AGENTS_SUBJECT = "All your agents";

export function countsAllAgents(approval: ApprovalView): boolean {
  return (
    approval.payload.kind === "spend_limit" &&
    (approval.payload.scope.kind === "owner" ||
      approval.payload.scope.kind === "owner-connection")
  );
}

const capitalized = (text: string): string =>
  text.charAt(0).toUpperCase() + text.slice(1);

// UNIT_BOUNDARY_DESCRIPTION: the name a card gives the agent that asks: the agent's own name, or for an Environment, which no agent list holds, its name from the request.
export function approvalSubjectName(
  approval: ApprovalView,
  nameOf: (agentId: string) => string | undefined,
): string | undefined {
  const named = nameOf(approval.agentId);
  if (named !== undefined) return named;
  const payload = approval.payload;
  return "viaEnvironment" in payload && payload.viaEnvironment
    ? `App ${payload.viaEnvironment}`
    : undefined;
}

export function approvalHeadline(approval: ApprovalView): string {
  return match(approval.payload)
    .with({ kind: "ext_authz" }, () => "Wants to access network")
    .with({ kind: "acp_native" }, () => "Wants to run a command")
    .with({ kind: "spend_limit" }, () =>
      countsAllAgents(approval)
        ? "Reached your spend limit"
        : "Reached its spend limit",
    )
    .with({ kind: "egress_proposal" }, () => "Proposes a network rule")
    .with({ kind: "web_search" }, () => "Wants to search the web")
    .with(
      { kind: "slack_post" },
      (payload) =>
        `Wants to post in ${payload.targetLabel ?? "a Slack conversation"} it is not connected to`,
    )
    .with({ kind: "mcp_tool_call" }, (payload) => {
      const call = templateToolCallOf(payload);
      return call
        ? `Wants to ${call.action}`
        : `Wants to use ${toolCallObject(payload)} on ${payload.connectionName}`;
    })
    .exhaustive();
}

export function approvalPromptTitle(approval: ApprovalView): string {
  return match(approval.payload)
    .with({ kind: "web_search" }, () => "Allow this web search?")
    .with({ kind: "mcp_tool_call" }, (payload) => {
      const call = templateToolCallOf(payload);
      return call ? `${capitalized(call.action)}?` : "Allow this tool call?";
    })
    .with({ kind: "egress_proposal" }, () => "Allow this network rule?")
    .with({ kind: "slack_post" }, () => "Post this message?")
    .otherwise(() => "Allow network access?");
}

function fromEnvironment(
  line: string,
  payload: { viaEnvironment?: string },
): string {
  return payload.viaEnvironment
    ? `${line}, from its App ${payload.viaEnvironment}`
    : line;
}

// UNIT_BOUNDARY_DESCRIPTION: the quiet line under a tool-call approval's Details that names the Connection and the exact tool, and the sub-agent or Environment the call came from, so the friendly title never hides what runs. Null for every other approval.
export function approvalToolCallSource(approval: ApprovalView): string | null {
  const payload = approval.payload;
  if (payload.kind !== "mcp_tool_call") return null;
  return fromEnvironment(
    `${payload.connectionName} · ${payload.tool}${payload.operation !== undefined ? ` · ${payload.operation}` : ""}`,
    payload,
  );
}

const REFUSED_LABEL = /^(Denied|Always denied|Stopped|Declined|Not )/;

// UNIT_BOUNDARY_DESCRIPTION: whether the line an approval card shows after the answer says the request was refused, such as "Denied" or "Not posted. Standup writer was told.", so the card shows it in the refusal colour.
export function isRefusedLabel(label: string): boolean {
  return REFUSED_LABEL.test(label);
}

function spendLimitName(
  scope: SpendLimitScope,
  connectionName: (id: string) => string | undefined,
): string {
  return match(scope)
    .with({ kind: "agent" }, () => AGENT_LIMIT_NAME)
    .with({ kind: "owner" }, () => OWN_LIMIT_NAME)
    .with({ kind: "connection" }, ({ connectionId }) =>
      connectionLimitName(connectionName(connectionId) ?? "Provider"),
    )
    .with({ kind: "owner-connection" }, ({ connectionId }) =>
      allAgentsConnectionLimitName(connectionName(connectionId) ?? "provider"),
    )
    .exhaustive();
}

function spendLimitDetail(
  payload: SpendLimitPayload,
  connectionName: (id: string) => string | undefined,
): string {
  const reached = payload.amountMicros * (payload.extensions + 1);
  const stopped = match(payload.scope)
    .with({ kind: "agent" }, () => "Its paid model calls stop")
    .with({ kind: "owner" }, () => "Paid model calls of all your agents stop")
    .with({ kind: "connection" }, () => "Its calls on this provider stop")
    .with(
      { kind: "owner-connection" },
      () => "Calls of all your agents on this provider stop",
    )
    .exhaustive();
  const shared =
    payload.scope.kind === "owner-connection"
      ? " Continue lets all of them go on."
      : "";
  return `${spendLimitName(payload.scope, connectionName)}: ${formatSpendOf(reached, reached, payload.unit)} today. ${stopped} until you continue or the day ends.${shared}`;
}

export function approvalDetail(
  approval: ApprovalView,
  connectionName: (id: string) => string | undefined = () => undefined,
): string {
  const payload = approval.payload;
  if (payload.kind === "spend_limit")
    return spendLimitDetail(payload, connectionName);
  if (payload.kind === "acp_native") return payload.toolName;
  if (payload.kind === "slack_post")
    return `Slack post to ${payload.targetLabel ?? payload.conversationId}`;
  if (payload.kind === "mcp_tool_call")
    return fromEnvironment(
      `${toolCallObject(payload)} on ${payload.connectionName}`,
      payload,
    );
  if (payload.kind === "web_search")
    return fromEnvironment(
      payload.query ?? "The model chooses the query",
      payload,
    );
  const target =
    payload.path === "*"
      ? `${payload.host} (any path)`
      : `${payload.host}${payload.path}`;
  const request =
    payload.method === "*" ? target : `${payload.method} ${target}`;
  if (payload.kind === "egress_proposal") return request;
  return fromEnvironment(request, payload);
}

export const SLACK_POST_ONCE_NOTE =
  "The agent is not connected to this conversation. If you choose Post, the message is posted there once, as the agent, with a line that says you approved it.";

export interface DetailSegment {
  text: string;
  flagged: boolean;
}

// UNIT_BOUNDARY_DESCRIPTION: the detail line of a web search whose query was flagged, cut into parts so the card can mark the text that looks like personal data or a secret. The parts joined give exactly `approvalDetail`. Null for every other approval, and for a flagged search whose finds all lie past the shown part of the query.
export function flaggedDetailSegments(
  approval: ApprovalView,
): DetailSegment[] | null {
  const payload = approval.payload;
  if (payload.kind !== "web_search" || payload.query === null) return null;
  const spans = payload.flagged?.spans ?? [];
  if (spans.length === 0) return null;
  const detail = approvalDetail(approval);
  const segments: DetailSegment[] = [];
  let at = 0;
  for (const span of spans) {
    if (span.start < at || span.end > payload.query.length) continue;
    if (span.start > at)
      segments.push({ text: detail.slice(at, span.start), flagged: false });
    segments.push({ text: detail.slice(span.start, span.end), flagged: true });
    at = span.end;
  }
  if (at < detail.length)
    segments.push({ text: detail.slice(at), flagged: false });
  return segments;
}

export const MCP_TOOL_CALL_ONCE_NOTE =
  "Your answer counts for this call only. The agent's next call asks again.";

export const MCP_TOOL_CALL_REMEMBERED_NOTE =
  "This tool is set to Ask once: your answer is remembered, and the agent's later calls follow it without asking until someone chooses Ask again.";

// UNIT_BOUNDARY_DESCRIPTION: what an answer to a held tool call does beyond this call: remembered for a call that an Ask once rule held, else for this call only.
export function toolCallAnswerNote(payload: McpToolCallPayload): string {
  return (payload.askOnceRules?.length ?? 0) > 0
    ? MCP_TOOL_CALL_REMEMBERED_NOTE
    : MCP_TOOL_CALL_ONCE_NOTE;
}

export const WEB_SEARCH_FOLLOW_UP_NOTE = `If you allow it, the search can also run up to ${String(WEB_SEARCH_FOLLOW_UP_QUERIES)} more queries that the model writes after it reads the first results.`;

export function approvalReason(approval: ApprovalView): string | null {
  return match(approval.payload)
    .with({ kind: "egress_proposal" }, (payload) => payload.reason)
    .with({ kind: "web_search", platform: true }, (payload) =>
      payload.flagged ? flaggedQueryNote(payload.flagged.kinds) : null,
    )
    .with({ kind: "web_search" }, (payload) =>
      payload.flagged
        ? `${flaggedQueryNote(payload.flagged.kinds)} ${WEB_SEARCH_FOLLOW_UP_NOTE}`
        : WEB_SEARCH_FOLLOW_UP_NOTE,
    )
    .with({ kind: "mcp_tool_call" }, (payload) => toolCallAnswerNote(payload))
    .with({ kind: "slack_post" }, () => SLACK_POST_ONCE_NOTE)
    .otherwise(() => null);
}

export function approvalHideHint(approval: ApprovalView): string {
  return match(approval.payload.kind)
    .with(
      "spend_limit",
      () =>
        `Hides this from Notifications. The question stays open until ${localResetTime(approval.expiresAt)} your time.`,
    )
    .with(
      "egress_proposal",
      () =>
        "Hides this from Notifications. The proposal stays open in the agent's chat.",
    )
    .with(
      "web_search",
      () =>
        "Hides this from Notifications. The search stays held until you answer it in the agent's chat or the hold ends.",
    )
    .with(
      "mcp_tool_call",
      () =>
        "Hides this from Notifications. The tool call stays held until you answer it in the agent's chat or the hold ends.",
    )
    .with(
      "slack_post",
      () =>
        "Hides this from Notifications. The message is not posted unless you answer before the request ends.",
    )
    .otherwise(
      () =>
        "Hides this from Notifications. The request stays pending — resolve it in the session.",
    );
}

export function approvalsBannerCopy(
  approvals: readonly { agentId: string }[],
): { title: string; detail: string } {
  const count = approvals.length;
  const agents = new Set(approvals.map((a) => a.agentId)).size;
  return {
    title: `${String(count)} ${count === 1 ? "approval" : "approvals"} waiting`,
    detail:
      agents === 1
        ? "An agent needs your decision"
        : `${String(agents)} agents need your decision`,
  };
}
