import type { ArgumentExpression } from "../connections/tool-rules.js";
import type { z } from "zod";
import type { SpendLimitScope, SpendUnit } from "../spend/types.js";
import type {
  approvalActionOutcomeSchema,
  approvalListOptionsSchema,
  approvalStatusSchema,
  approvalTypeSchema,
  EgressProposalInput,
} from "./schemas.js";
import type { FlaggedQuery } from "./sensitive-data.js";

export type ApprovalType = z.infer<typeof approvalTypeSchema>;

export type ApprovalStatus = z.infer<typeof approvalStatusSchema>;

export type ApprovalVerdict = "allow_once" | "allow" | "deny_once" | "deny";

// UNIT_BOUNDARY_DESCRIPTION: how a held or refused request reaches its owner. `turn` is a request of an addressed Slack turn, whose owner gets a card at once while the person who asked waits; `background` is every other request a gate files, held or refused, which reaches the owner later. A route is set when the gate files the request and is never lowered.
export type OwnerRoute = "turn" | "background";

// UNIT_BOUNDARY_DESCRIPTION: where a gate refused a request at once, because nobody could answer it there: the kind of conversation a channel turn ran in, `unknown` when the turn's attendance was written before it recorded its kind, or `schedule` for a web search of a scheduled run.
export type RefusedIn =
  "slack" | "telegram" | "artifact" | "unknown" | "schedule";

/* UNIT_BOUNDARY_DESCRIPTION: `parentAgentId` is set when a sub-agent asked for what its parent is not allowed either. The owner then answers for both: an allow that stays is written on the parent too, in one step with the sub-agent's, and an allow once lets this one request through. A denial is the sub-agent's alone. */
interface AsksForParent {
  parentAgentId?: string;
}

interface ExtAuthzPayload extends AsksForParent {
  kind: "ext_authz";
  host: string;
  port?: number;
  method: string;
  path: string;
  viaAgentId?: string;
  viaEnvironment?: string;
  refusedIn?: RefusedIn;
  // UNIT_BOUNDARY_DESCRIPTION: set on a request of a Restricted Agent to a host outside its organization: a digest of the whole request, so an answer covers that request and no other, and only one answer at a time can be given: allow once or deny.
  contentKey?: string;
  // UNIT_BOUNDARY_DESCRIPTION: what such a request carries, for the owner to read before answering. Kept only while the approval waits.
  content?: EgressRequestContent;
}

// UNIT_BOUNDARY_DESCRIPTION: the headers and the body of a held request, as the agent sent them. A body that is not text is carried as base64.
export interface EgressRequestContent {
  headers: [name: string, value: string][];
  body: { text: string } | { base64: string } | null;
  bodyBytes: number;
}

export type AcpPermissionOptionKind =
  "allow_once" | "allow_always" | "reject_once" | "reject_always";

export interface AcpPermissionOption {
  optionId: string;
  kind?: AcpPermissionOptionKind;
}

interface AcpNativePayload {
  kind: "acp_native";
  toolName: string;
  toolCallId?: string;
  args?: unknown;
  rpcId?: number | string;
  options?: AcpPermissionOption[];
  optionsWhole?: true;
  // UNIT_BOUNDARY_DESCRIPTION: the addressed Slack turn a prompt waits in for its owner's answer: the workspace, the conversation, the thread and the person whose message started the turn.
  slackTurn?: {
    teamId: string;
    channelId: string;
    threadTs: string;
    startedBy: string | null;
  };
  // UNIT_BOUNDARY_DESCRIPTION: why a prompt held on a Slack turn ended without the owner's answer: the turn was stopped, or the person who asked pressed "Don't wait".
  ended?: HeldPromptEnd;
}

export type HeldPromptEnd = "stopped" | "released";

export interface SpendLimitPayload {
  kind: "spend_limit";
  limitId: string;
  scope: SpendLimitScope;
  unit: SpendUnit;
  day: string;
  amountMicros: number;
  extensions: number;
}

/* UNIT_BOUNDARY_DESCRIPTION: where a proposed network rule stands: waiting for the owner, allowed, declined or expired, or never filed because a rule already lets it through. */
export type EgressProposalState =
  | {
      id: string;
      status: "pending" | "allowed" | "declined" | "expired";
    }
  | { status: "already-allowed" };

/* UNIT_BOUNDARY_DESCRIPTION: the network rules proposed for one Agent to its owner, who alone writes a rule by allowing one. */
export interface EgressProposalsService {
  propose(
    agentId: string,
    input: EgressProposalInput,
  ): Promise<EgressProposalState>;
  status(agentId: string, id: string): Promise<EgressProposalState>;
}

export interface EgressProposalPayload extends AsksForParent {
  kind: "egress_proposal";
  host: string;
  port?: number;
  method: string;
  path: string;
  reason: string;
}

// UNIT_BOUNDARY_DESCRIPTION: a web search that waits for an answer. Without `platform` it is a model call the gateway holds because it declares a native web search tool: `query` is what the search looks up when the call has Claude Code's shape, its separate search request whose prompt names the query; null when the model chooses the query itself, and an allowed call may run more queries that the model writes. With `platform` it is a call of the platform's own search tool: `query` is always known, and an allowed search runs that one query and no other. `key` tells a retry of the same search, which joins this approval, from a different one. `flagged` is set when the query looks like it holds personal data or a secret: such a search waits for the owner whatever the agent's web search rule says, and it takes only the answers approve once and deny once.
export interface WebSearchPayload extends AsksForParent {
  kind: "web_search";
  query: string | null;
  key: string;
  platform?: true;
  flagged?: FlaggedQuery;
  viaAgentId?: string;
  viaEnvironment?: string;
  refusedIn?: RefusedIn;
}

// UNIT_BOUNDARY_DESCRIPTION: a `tools/call` of a tool that does not read, on an MCP Connection in needs approval, which the gateway holds until someone answers approve once or deny once. `key` is the sha256 of the Connection id, the tool name and the arguments as canonical JSON, so the same call sent again joins this approval and a call with other arguments files its own. `arguments` is kept only while the approval waits: it holds the call's arguments when their JSON is at most `MCP_TOOL_CALL_ARGUMENTS_MAX_BYTES`, else the first part of that JSON text as a string. `argumentsBytes` is the size of the whole arguments' JSON, so a larger value than the limit says they were cut. `targetLabel` is a name for the call's target that the Connection's Template looked up when the approval was filed, such as the Slack conversation a post goes to, at most `MCP_TOOL_CALL_TARGET_LABEL_MAX` characters; it is absent when the Template labels no target or the lookup failed, and it is kept when the approval settles. `by` is the expressions of the owner's argument rule that made the call ask, kept only while the approval waits and absent when the rule of the whole tool did.
export interface McpToolCallPayload {
  kind: "mcp_tool_call";
  connectionId: string;
  connectionName: string;
  templateId: string | null;
  tool: string;
  key: string;
  arguments?: unknown;
  argumentsBytes: number;
  targetLabel?: string;
  by?: readonly ArgumentExpression[];
  viaAgentId?: string;
  viaEnvironment?: string;
  refusedIn?: RefusedIn;
}

// UNIT_BOUNDARY_DESCRIPTION: a new top-level post an Agent wants to make into a Slack conversation it is not connected to. Nothing is posted until its owner answers: approve once makes the platform post `text` there as the Agent, once, and deny once or the end of the approval drops it. `text` is the whole message and is kept only while the approval waits. `key` is the sha256 of the conversation id and the text, so the same post asked again joins this approval. `targetLabel` is the conversation's name when Slack gave one.
export interface SlackPostPayload {
  kind: "slack_post";
  conversationId: string;
  teamId: string;
  targetLabel?: string;
  text?: string;
  key: string;
}

export type ApprovalPayload =
  | SlackPostPayload
  | ExtAuthzPayload
  | AcpNativePayload
  | SpendLimitPayload
  | EgressProposalPayload
  | WebSearchPayload
  | McpToolCallPayload;

export interface ApprovalView {
  id: string;
  type: ApprovalType;
  agentId: string;
  sessionId: string | null;
  payload: ApprovalPayload;
  createdAt: string;
  expiresAt: string;
  resolvedAt: string | null;
  verdict: ApprovalVerdict | null;
  status: ApprovalStatus;
  ownerRoute?: OwnerRoute | null;
}

export type ApprovalListOptions = z.infer<typeof approvalListOptionsSchema>;

export type ApprovalActionOutcome = z.infer<typeof approvalActionOutcomeSchema>;

export interface ApprovalDismissManyOutcome {
  applied: number;
}

export interface ApprovalsService {
  listForOwner(opts?: ApprovalListOptions): Promise<ApprovalView[]>;
  listForInstance(
    agentId: string,
    opts?: ApprovalListOptions,
  ): Promise<ApprovalView[]>;
  approveOnce(id: string): Promise<ApprovalActionOutcome>;
  approvePermanent(id: string): Promise<ApprovalActionOutcome>;
  approveHost(id: string): Promise<ApprovalActionOutcome>;
  denyForever(id: string): Promise<ApprovalActionOutcome>;
  dismiss(id: string): Promise<ApprovalActionOutcome>;
  dismissMany(ids: readonly string[]): Promise<ApprovalDismissManyOutcome>;
}
