import type {
  ApprovalActionOutcome,
  ApprovalVerdict,
  ApprovalView,
  ApprovalsService,
  EgressRuleSource,
  SlackPostPayload,
} from "api-server-api";
import { TRPCError } from "@trpc/server";
import type { ApprovalsRepository } from "../infrastructure/approvals-repository.js";
import type { PendingApprovalRow } from "../domain/types.js";
import { randomUUID } from "node:crypto";
import {
  buildAcpPermissionResponse,
  pickOptionId,
} from "../infrastructure/wrapper-response-frames.js";
import { securityLog } from "../../../core/security-log.js";
import { auditedRulePath } from "../../../core/audit-path.js";
import { emit, EventType } from "../../../events.js";

function emitResolved(row: PendingApprovalRow, verdict: ApprovalVerdict): void {
  emit({
    type: EventType.ApprovalResolved,
    approvalId: row.id,
    agentId: row.agentId,
    ownerSub: row.ownerSub,
    resolution: verdict,
    ...(row.ownerRoute ? { ownerRoute: row.ownerRoute } : {}),
  });
}

interface WrittenEgressRule {
  id: string;
  verdict: "allow" | "deny";
  source: EgressRuleSource;
}

type EgressRuleWriteOutcome =
  | { kind: "inserted"; row: WrittenEgressRule }
  | {
      kind: "duplicate";
      row: WrittenEgressRule;
      tookOwnershipFrom?: EgressRuleSource;
    }
  | { kind: "verdict-clash"; existing: WrittenEgressRule };

export interface EgressRuleWriter {
  insert(input: {
    id: string;
    agentId: string;
    host: string;
    port?: number;
    method: string;
    pathPattern: string;
    verdict: "allow" | "deny";
    decidedBy: string;
    source: EgressRuleSource;
  }): Promise<EgressRuleWriteOutcome>;
}

// UNIT_BOUNDARY_DESCRIPTION: writes an agent's one web search rule, replacing whatever it held, so a permanent verdict on a held web search allows or refuses every later one. It is the agent's own rule, apart from its egress rules.
export interface WebSearchRuleWriter {
  write(input: {
    agentId: string;
    verdict: "allow" | "deny";
    decidedBy: string;
  }): Promise<void>;
}

// UNIT_BOUNDARY_DESCRIPTION: remembers an answer to a held tool call as the answer of the Ask once rules that asked for it, by id, so later calls follow it without asking. A rule deleted or changed since it asked is skipped. Answers the rules it wrote, with the grant each belongs to.
export interface ToolAnswerWriter {
  remember(
    ruleIds: readonly string[],
    answer: { verdict: "allow" | "deny"; answeredBy: string },
  ): Promise<
    readonly {
      ruleId: string;
      connectionId: string;
      agentId: string;
      rule: unknown;
    }[]
  >;
}

export interface WrapperFrameSender {
  send(agentId: string, frame: string): Promise<void>;
}

// UNIT_BOUNDARY_DESCRIPTION: posts the message of an approved post outside the Agent's connected conversations, as the Agent, into the conversation the approval names.
export interface ApprovedPostSender {
  send(post: {
    agentId: string;
    conversationId: string;
    teamId: string;
    text: string;
  }): Promise<{ ok: true } | { error: string }>;
}

interface CreateApprovalsServiceDeps {
  repo: ApprovalsRepository;
  approvedPostSender?: ApprovedPostSender;
  egressRuleWriter: EgressRuleWriter;
  webSearchRuleWriter: WebSearchRuleWriter;
  toolAnswerWriter?: ToolAnswerWriter;
  wrapperFrameSender: WrapperFrameSender;
  isAgentOwnedBy(agentId: string, ownerSub: string): Promise<boolean>;
  ownerSub: string;
  actor: string;
  actorEmail: string | null;
  agentBinding: readonly string[] | "*";
  // UNIT_BOUNDARY_DESCRIPTION: where the verdicts come from when they do not come from the web or the CLI: a click on an owner request card in Slack, by that Slack user in that workspace. The audit line of each verdict names them.
  via?: { surface: "slack"; slackUserId: string; teamId: string };
}

function matchesBinding(
  binding: readonly string[] | "*",
  agentId: string,
): boolean {
  return binding === "*" || binding.includes(agentId);
}

const NOT_ACTIONABLE: ApprovalActionOutcome = {
  outcome: "not_actionable",
  type: null,
  rule: null,
};

function toView(row: PendingApprovalRow): ApprovalView {
  return {
    id: row.id,
    type: row.type,
    agentId: row.agentId,
    sessionId: row.sessionId,
    payload: row.payload,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    verdict: row.verdict,
    status: row.status,
    ownerRoute: row.ownerRoute ?? null,
  };
}

async function loadOwned(
  deps: CreateApprovalsServiceDeps,
  id: string,
): Promise<PendingApprovalRow | null> {
  const row = await deps.repo.getPending(id);
  if (!row) return null;
  if (row.ownerSub !== deps.ownerSub) {
    securityLog("warn", "authz.owner_mismatch", {
      category: "authz",
      actor: deps.ownerSub,
      actorKind: "user",
      agentId: row.agentId,
      decision: "deny",
      reason: "not-owner",
      correlationId: id,
      detail: { surface: "approval.verdict" },
    });
    return null;
  }
  if (!matchesBinding(deps.agentBinding, row.agentId)) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `API key is not bound to agent ${row.agentId}`,
    });
  }
  return row;
}

function verdictConflict(
  deps: CreateApprovalsServiceDeps,
  row: PendingApprovalRow,
  attemptedVerdict: "allow" | "deny",
  ruleFields: Record<string, unknown>,
  existing: WrittenEgressRule,
): TRPCError {
  securityLog("warn", "approval.verdict_conflict", {
    category: "approval",
    actor: deps.actor,
    actorKind: "user",
    agentId: row.agentId,
    decision: "deny",
    correlationId: row.id,
    detail: {
      attemptedVerdict,
      ...ruleFields,
      existingRuleId: existing.id,
      existingVerdict: existing.verdict,
    },
  });
  return new TRPCError({
    code: "CONFLICT",
    message: `an equivalent rule already exists with verdict '${existing.verdict}' — revoke it under the agent's Network access, then answer again`,
  });
}

function auditRuleFields(
  outcome: Exclude<EgressRuleWriteOutcome, { kind: "verdict-clash" }>,
): Record<string, unknown> {
  return {
    ruleWritten: outcome.kind === "inserted",
    ruleId: outcome.row.id,
    ...(outcome.kind === "duplicate" && outcome.tookOwnershipFrom
      ? { takenOverFromSource: outcome.tookOwnershipFrom }
      : {}),
  };
}

function auditVerdict(
  deps: CreateApprovalsServiceDeps,
  row: PendingApprovalRow,
  decision: "allow" | "deny",
  detail: Record<string, unknown>,
): void {
  const via = deps.via
    ? {
        basis: deps.via.surface,
        slackUserId: deps.via.slackUserId,
        teamId: deps.via.teamId,
      }
    : {};
  securityLog("info", "approval.verdict", {
    category: "approval",
    actor: deps.actor,
    actorKind: "user",
    ...(deps.via ? { surface: deps.via.surface } : {}),
    agentId: row.agentId,
    decision,
    correlationId: row.id,
    detail:
      deps.actor === deps.ownerSub
        ? { ...detail, ...via }
        : { ...detail, ...via, ownerSub: deps.ownerSub },
  });
}

// UNIT_BOUNDARY_DESCRIPTION: whether a request waits with its content, so that its owner read that one request: no answer to it is remembered, whoever asks and whatever they hold.
function answersOneRequest(row: PendingApprovalRow): boolean {
  return (
    row.payload.kind === "ext_authz" && row.payload.contentKey !== undefined
  );
}

export function createApprovalsService(
  deps: CreateApprovalsServiceDeps,
): ApprovalsService {
  return {
    async listForOwner(opts) {
      const rows = await deps.repo.listPendingForOwner(deps.ownerSub, opts);
      const visible = rows.filter((r) =>
        matchesBinding(deps.agentBinding, r.agentId),
      );
      return visible.map(toView);
    },

    async listForInstance(agentId, opts) {
      if (!(await deps.isAgentOwnedBy(agentId, deps.ownerSub))) return [];
      const rows = await deps.repo.listPendingForInstance(agentId, opts);
      return rows.filter((r) => r.ownerSub === deps.ownerSub).map(toView);
    },

    async approveOnce(id) {
      const row = await loadOwned(deps, id);
      if (row?.type === "spend_limit") {
        return answerSpendQuestion(deps, row, "allow");
      }
      if (!row || row.status !== "pending") return NOT_ACTIONABLE;
      if (row.payload.kind === "egress_proposal") return NOT_ACTIONABLE;
      if (row.payload.kind === "slack_post")
        return sendApprovedPost(deps, row, row.payload);
      if (row.type === "mcp_tool_call" && row.expiresAt <= new Date())
        return NOT_ACTIONABLE;
      if (
        row.type === "ext_authz" ||
        row.type === "web_search" ||
        row.type === "mcp_tool_call"
      ) {
        return resolveOnce(deps, row, "allow_once", "allow");
      }
      return resolveAndDeliverAcpNative(deps, row, "allow_once");
    },

    async approvePermanent(id) {
      const row = await loadOwned(deps, id);
      if (row?.type === "spend_limit") {
        return answerSpendQuestion(deps, row, "allow");
      }
      if (!row || row.status === "resolved") return NOT_ACTIONABLE;
      if (
        row.payload.kind === "mcp_tool_call" ||
        row.payload.kind === "slack_post" ||
        answersOneRequest(row)
      )
        return NOT_ACTIONABLE;
      if (row.payload.kind === "web_search") {
        if (row.payload.flagged) return NOT_ACTIONABLE;
        return writeWebSearchRuleAndResolve(deps, row, "allow");
      }
      if (
        row.payload.kind === "ext_authz" ||
        row.payload.kind === "egress_proposal"
      ) {
        const { host, port, method, path } = row.payload;
        return writeRuleAndResolve(
          deps,
          row,
          { host, port, method, pathPattern: path, verdict: "allow" },
          { host, method, ...auditedRulePath(path) },
        );
      }
      return resolveAndDeliverAcpNative(deps, row, "allow");
    },

    async approveHost(id) {
      const row = await loadOwned(deps, id);
      if (row?.type === "spend_limit") {
        return answerSpendQuestion(deps, row, "allow");
      }
      if (!row || row.status === "resolved") return NOT_ACTIONABLE;
      if (
        row.payload.kind === "web_search" ||
        row.payload.kind === "mcp_tool_call" ||
        answersOneRequest(row)
      )
        return NOT_ACTIONABLE;
      if (
        row.payload.kind === "ext_authz" ||
        row.payload.kind === "egress_proposal"
      ) {
        const { host, port } = row.payload;
        return writeRuleAndResolve(
          deps,
          row,
          { host, port, method: "*", pathPattern: "*", verdict: "allow" },
          { host, hostWide: true },
        );
      }
      return resolveAndDeliverAcpNative(deps, row, "allow");
    },

    async denyForever(id) {
      const row = await loadOwned(deps, id);
      if (row?.type === "spend_limit") refuseSpendDeny();
      if (!row || row.status === "resolved") return NOT_ACTIONABLE;
      if (
        row.payload.kind === "mcp_tool_call" ||
        row.payload.kind === "slack_post"
      )
        return NOT_ACTIONABLE;
      if (row.payload.kind === "egress_proposal") {
        return declineProposal(deps, row);
      }
      if (row.payload.kind === "web_search") {
        if (row.payload.flagged) return NOT_ACTIONABLE;
        return writeWebSearchRuleAndResolve(deps, row, "deny");
      }
      if (row.type === "ext_authz" && row.payload.kind === "ext_authz") {
        const { host, port, method, path } = row.payload;
        return writeRuleAndResolve(
          deps,
          row,
          { host, port, method, pathPattern: path, verdict: "deny" },
          { host, method, ...auditedRulePath(path) },
        );
      }
      return resolveAndDeliverAcpNative(deps, row, "deny");
    },

    async dismiss(id) {
      const row = await loadOwned(deps, id);
      if (row?.type === "spend_limit") refuseSpendDeny();
      return dismissOne(deps, row);
    },

    // UNIT_BOUNDARY_DESCRIPTION: denies each listed request once and remembers nothing, as its confirmation says: a tool call held for an Ask once rule is refused and its rule gets no answer, so the next call asks again. Only a Deny on the call's own card, which says the answer is remembered, stores one.
    async dismissMany(ids) {
      let applied = 0;
      for (const id of new Set(ids)) {
        const row = await loadOwned(deps, id);
        if (row?.type === "spend_limit") continue;
        const { outcome } = await dismissOne(deps, row, { remember: false });
        if (outcome === "applied") applied += 1;
      }
      return { applied };
    },
  };
}

async function dismissOne(
  deps: CreateApprovalsServiceDeps,
  row: PendingApprovalRow | null,
  opts: { remember: boolean } = { remember: true },
): Promise<ApprovalActionOutcome> {
  if (!row || row.status !== "pending") return NOT_ACTIONABLE;
  if (row.payload.kind === "egress_proposal") {
    return declineProposal(deps, row);
  }
  if (
    row.type === "ext_authz" ||
    row.type === "web_search" ||
    row.type === "mcp_tool_call" ||
    row.type === "slack_post"
  ) {
    return resolveOnce(deps, row, "deny_once", "deny", opts);
  }
  return resolveAndDeliverAcpNative(deps, row, "deny_once");
}

async function declineProposal(
  deps: CreateApprovalsServiceDeps,
  row: PendingApprovalRow,
): Promise<ApprovalActionOutcome> {
  if (row.status !== "pending") return NOT_ACTIONABLE;
  const casWon = await deps.repo.resolvePending(row.id, "deny", deps.actor, {
    markDelivered: true,
  });
  if (casWon) emitResolved(row, "deny");
  auditVerdict(deps, row, "deny", { verdict: "deny", ruleWritten: false });
  return casWon
    ? { outcome: "applied", type: row.type, rule: null }
    : NOT_ACTIONABLE;
}

function refuseSpendDeny(): never {
  throw new TRPCError({
    code: "BAD_REQUEST",
    message:
      "a spend-limit question cannot be denied: the limit stays reached until you continue it, change it, or the UTC day ends.",
  });
}

async function answerSpendQuestion(
  deps: CreateApprovalsServiceDeps,
  row: PendingApprovalRow,
  verdict: "allow",
): Promise<ApprovalActionOutcome> {
  if (row.status !== "pending") return NOT_ACTIONABLE;
  if (deps.agentBinding !== "*") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "continuing a spend limit raises it, so it requires an unrestricted (wildcard) principal; agent-bound API keys are refused.",
    });
  }
  const casWon = await deps.repo.resolvePending(row.id, verdict, deps.actor);
  if (casWon) emitResolved(row, verdict);
  auditVerdict(deps, row, verdict, { verdict, spendLimit: true });
  return casWon
    ? { outcome: "applied", type: row.type, rule: null }
    : NOT_ACTIONABLE;
}

// UNIT_BOUNDARY_DESCRIPTION: approve once of a post outside the Agent's connected conversations. The verdict is written first, so two answers never post the message twice, and the platform then posts the text the approval kept. When Slack does not take the post, the approval stays answered and the person who approved is told that nothing was posted.
async function sendApprovedPost(
  deps: CreateApprovalsServiceDeps,
  row: PendingApprovalRow,
  payload: SlackPostPayload,
): Promise<ApprovalActionOutcome> {
  const sender = deps.approvedPostSender;
  if (!sender || payload.text === undefined || row.expiresAt <= new Date())
    return NOT_ACTIONABLE;
  const casWon = await deps.repo.resolvePending(
    row.id,
    "allow_once",
    deps.actor,
    { markDelivered: true },
  );
  if (!casWon) return NOT_ACTIONABLE;
  emitResolved(row, "allow_once");
  auditVerdict(deps, row, "allow", {
    verdict: "allow_once",
    ruleWritten: false,
  });
  const sent = await sender.send({
    agentId: row.agentId,
    conversationId: payload.conversationId,
    teamId: payload.teamId,
    text: payload.text,
  });
  if ("error" in sent) {
    securityLog("warn", "approval.outside_post_failed", {
      category: "approval",
      actor: deps.actor,
      actorKind: "user",
      surface: "slack",
      agentId: row.agentId,
      correlationId: row.id,
      result: "failure",
      reason: sent.error,
      detail: { conversationId: payload.conversationId },
    });
    throw new TRPCError({
      code: "BAD_GATEWAY",
      message: `You approved the post, but it was not posted: ${sent.error}`,
    });
  }
  return { outcome: "applied", type: row.type, rule: null };
}

async function resolveOnce(
  deps: CreateApprovalsServiceDeps,
  row: PendingApprovalRow,
  verdict: "allow_once" | "deny_once",
  decision: "allow" | "deny",
  opts: { remember: boolean } = { remember: true },
): Promise<ApprovalActionOutcome> {
  const casWon = await deps.repo.resolvePending(row.id, verdict, deps.actor);
  try {
    if (casWon && opts.remember) await rememberToolAnswer(deps, row, decision);
  } finally {
    if (casWon) emitResolved(row, verdict);
  }
  auditVerdict(deps, row, decision, { verdict, ruleWritten: false });
  return casWon
    ? { outcome: "applied", type: row.type, rule: null }
    : NOT_ACTIONABLE;
}

// UNIT_BOUNDARY_DESCRIPTION: the answer to a tool call held for Ask once rules is remembered as their answer once the approval is answered on its own card, and each answer written goes to the security log. It is stored, and the policy's data pushed, before the held calls are woken: a call woken earlier is checked again against data the write has just made old, and refused though it was allowed. A deny of several requests at once is not remembered. A failure to write it is logged and leaves the call answered: the rule asks again next time.
async function rememberToolAnswer(
  deps: CreateApprovalsServiceDeps,
  row: PendingApprovalRow,
  verdict: "allow" | "deny",
): Promise<void> {
  if (row.payload.kind !== "mcp_tool_call") return;
  const ruleIds = row.payload.askOnceRules ?? [];
  if (ruleIds.length === 0 || !deps.toolAnswerWriter) return;
  const via = deps.via ? { surface: deps.via.surface } : {};
  try {
    const written = await deps.toolAnswerWriter.remember(ruleIds, {
      verdict,
      answeredBy: deps.actor,
    });
    for (const answer of written)
      securityLog("info", "connection.tool_answer_remember", {
        category: "authz-list",
        actor: deps.actor,
        actorKind: "user",
        ...via,
        agentId: answer.agentId,
        target: answer.connectionId,
        decision: verdict,
        result: "success",
        correlationId: row.id,
        detail: {
          ruleId: answer.ruleId,
          rule: answer.rule,
          tool: row.payload.tool,
        },
      });
  } catch (err) {
    securityLog("warn", "connection.tool_answer_remember", {
      category: "authz-list",
      actor: deps.actor,
      actorKind: "user",
      ...via,
      agentId: row.agentId,
      target: row.payload.connectionId,
      decision: verdict,
      result: "failure",
      reason: err instanceof Error ? err.message : "unknown",
      correlationId: row.id,
      detail: { ruleIds: ruleIds.length },
    });
  }
}

async function writeRuleAndResolve(
  deps: CreateApprovalsServiceDeps,
  row: PendingApprovalRow,
  rule: {
    host: string;
    port: number | undefined;
    method: string;
    pathPattern: string;
    verdict: "allow" | "deny";
  },
  ruleFields: Record<string, unknown>,
): Promise<ApprovalActionOutcome> {
  const written = await deps.egressRuleWriter.insert({
    id: randomUUID(),
    agentId: row.agentId,
    ...rule,
    decidedBy: deps.actor,
    source: "inbox",
  });
  if (written.kind === "verdict-clash") {
    throw verdictConflict(
      deps,
      row,
      rule.verdict,
      ruleFields,
      written.existing,
    );
  }
  const casWon = await deps.repo.resolvePending(
    row.id,
    rule.verdict,
    deps.actor,
    { markDelivered: row.type === "egress_proposal" },
  );
  const expiredFlipped = casWon
    ? false
    : await deps.repo.resolveExpired(row.id, rule.verdict, deps.actor);
  if (casWon || expiredFlipped) emitResolved(row, rule.verdict);
  auditVerdict(deps, row, rule.verdict, {
    verdict: rule.verdict,
    ...auditRuleFields(written),
    ...ruleFields,
  });
  return {
    outcome: casWon ? "applied" : "rule_written_expired",
    type: row.type,
    rule,
  };
}

// UNIT_BOUNDARY_DESCRIPTION: a permanent answer to a held web search. The answer settles the approval first and writes the agent's web search rule only when it won that settle, so when two answers race, the rule is the winner's and the losing answer changes nothing. A rule write that fails after the settle leaves no rule, and the next search asks again.
async function writeWebSearchRuleAndResolve(
  deps: CreateApprovalsServiceDeps,
  row: PendingApprovalRow,
  verdict: "allow" | "deny",
): Promise<ApprovalActionOutcome> {
  const casWon = await deps.repo.resolvePending(row.id, verdict, deps.actor);
  const expiredFlipped = casWon
    ? false
    : await deps.repo.resolveExpired(row.id, verdict, deps.actor);
  if (!casWon && !expiredFlipped) return NOT_ACTIONABLE;
  await deps.webSearchRuleWriter.write({
    agentId: row.agentId,
    verdict,
    decidedBy: deps.actor,
  });
  emitResolved(row, verdict);
  auditVerdict(deps, row, verdict, {
    verdict,
    webSearchRuleWritten: true,
  });
  return {
    outcome: casWon ? "applied" : "rule_written_expired",
    type: row.type,
    rule: null,
  };
}

async function resolveAndDeliverAcpNative(
  deps: CreateApprovalsServiceDeps,
  row: PendingApprovalRow,
  verdict: ApprovalVerdict,
): Promise<ApprovalActionOutcome> {
  if (row.payload.kind !== "acp_native") return NOT_ACTIONABLE;
  const casWon = await deps.repo.resolvePending(row.id, verdict, deps.actor);
  if (casWon) emitResolved(row, verdict);
  auditVerdict(deps, row, verdict.startsWith("allow") ? "allow" : "deny", {
    verdict,
    native: true,
  });
  const outcome: ApprovalActionOutcome = casWon
    ? { outcome: "applied", type: row.type, rule: null }
    : NOT_ACTIONABLE;
  if (!casWon) return outcome;
  const rpcId = row.payload.rpcId;
  if (rpcId === undefined || rpcId === null) return outcome;
  const optionId = pickOptionId(row.payload.options ?? [], verdict, {
    idsWhole: row.payload.optionsWhole === true,
  });
  const frame = JSON.stringify(
    buildAcpPermissionResponse(rpcId, optionId, {
      sub: deps.actor,
      ...(deps.actorEmail !== null && { email: deps.actorEmail }),
    }),
  );
  try {
    await deps.wrapperFrameSender.send(row.agentId, frame);
    await deps.repo.markDelivered(row.id);
  } catch {}
  return outcome;
}
