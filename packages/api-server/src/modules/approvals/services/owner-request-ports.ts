import {
  answerableOption,
  describeApprovalPayload,
  gatewayRestartImpact,
  WEB_SEARCH_FOLLOW_UP_QUERIES,
  wildcardHostReach,
  type AcpPermissionOptionKind,
  type ApprovalStatus,
  type HeldPromptEnd,
  type ApprovalVerdict,
  type OwnerRoute,
  type PromotionRule,
  type RefusedIn,
  type SensitiveDataKind,
  type SessionCategory,
  type WebSearchPayload,
} from "api-server-api";
import { maskedQuery } from "../domain/sensitive-query.js";
import type { ApprovalsRepository } from "../infrastructure/approvals-repository.js";
import type { PendingApprovalRow } from "../domain/types.js";
import { emit, EventType } from "../../../events.js";
import { securityLog } from "../../../core/security-log.js";
import type { HoldWaiters, TurnRelease } from "./held-verdict.js";
import { reachOf } from "./child-egress-requests.js";

export interface OwnerRequestViewData {
  id: string;
  kind: string;
  status: ApprovalStatus;
  agentId: string;
  ownerSub: string;
  route: OwnerRoute | null;
  summary: string;
  host: string | null;
  createdAt: string;
  expiresAt: string;
  resolvedAt: string | null;
  verdict: ApprovalVerdict | null;
  decidedBy: string | null;
  call: {
    tool: string;
    connectionName: string;
    targetLabel: string | null;
    arguments: string | null;
    templateId: string | null;
    argumentsValue: unknown;
    argumentsBytes: number;
  } | null;
  network: {
    method: string;
    host: string;
    port: number | null;
    path: string;
    query: string | null;
  } | null;
  search: {
    query: string | null;
    followUps: number;
    flagged: SensitiveDataKind[] | null;
  } | null;
  from: { kind: "environment"; name: string } | { kind: "sub-agent" } | null;
  refusedIn: RefusedIn | null;
  timesToday: number;
  restart: { path: boolean; host: boolean };
  cardAgentId: string;
  launch: {
    reason: string;
    reach: string;
    driverName: string | null;
    wider: boolean;
    allowLabel: string;
    hostWideLabel: string | null;
    deadline: string | null;
  } | null;
  prompt: {
    title: string;
    input: string | null;
    options: AcpPermissionOptionKind[];
    session: SessionCategory | null;
    ended: HeldPromptEnd | null;
  } | null;
}

export const WEB_SEARCH_HOST = "web search";

const UNREACHABLE_DECIDER = "system:owner-unreachable";

const WAITING_FOR_OWNER_LIMIT = 100;

const PROMPT_OPTION_KINDS: readonly AcpPermissionOptionKind[] = [
  "allow_once",
  "allow_always",
  "reject_once",
  "reject_always",
];

function cardQueryOf(payload: WebSearchPayload): string | null {
  return payload.query !== null && payload.flagged
    ? maskedQuery(payload.query, payload.flagged.spans)
    : payload.query;
}

function summaryOf(row: PendingApprovalRow): string {
  const { payload } = row;
  if (payload.kind === "web_search" && payload.flagged)
    return `Web search: ${cardQueryOf(payload) ?? "The model chooses the query"}`;
  if (payload.kind === "ext_authz") {
    const host = `${payload.host}${payload.port ? `:${payload.port}` : ""}`;
    return payload.method === "*"
      ? `HTTPS to ${host}`
      : `${payload.method} ${host}${payload.path}`;
  }
  const described = describeApprovalPayload(payload);
  return described.subtitle
    ? `${described.title}: ${described.subtitle}`
    : described.title;
}

function callOf(row: PendingApprovalRow): OwnerRequestViewData["call"] {
  const { payload } = row;
  if (payload.kind !== "mcp_tool_call") return null;
  const args = payload.arguments;
  return {
    tool: payload.tool,
    connectionName: payload.connectionName,
    targetLabel: payload.targetLabel ?? null,
    arguments:
      args === undefined
        ? null
        : typeof args === "string"
          ? args
          : JSON.stringify(args, null, 2),
    templateId: payload.templateId ?? null,
    argumentsValue: args,
    argumentsBytes: payload.argumentsBytes,
  };
}

function hostOf(row: PendingApprovalRow): string | null {
  if (row.payload.kind === "ext_authz") return row.payload.host;
  return row.payload.kind === "web_search" ? WEB_SEARCH_HOST : null;
}

function networkOf(row: PendingApprovalRow): OwnerRequestViewData["network"] {
  if (row.payload.kind !== "ext_authz") return null;
  const { method, host, port, path } = row.payload;
  const mark = path.indexOf("?");
  return {
    method,
    host,
    port: port ?? null,
    path: mark < 0 ? path : path.slice(0, mark),
    query: mark < 0 ? null : path.slice(mark),
  };
}

function fromOf(row: PendingApprovalRow): OwnerRequestViewData["from"] {
  const { payload } = row;
  if (
    payload.kind !== "ext_authz" &&
    payload.kind !== "web_search" &&
    payload.kind !== "mcp_tool_call"
  )
    return null;
  if (payload.viaEnvironment)
    return { kind: "environment", name: payload.viaEnvironment };
  return payload.forAgentId ? { kind: "sub-agent" } : null;
}

function refusedInOf(row: PendingApprovalRow): RefusedIn | null {
  const { payload } = row;
  return (payload.kind === "ext_authz" || payload.kind === "web_search") &&
    payload.refusedIn
    ? payload.refusedIn
    : null;
}

function startOfDay(now: Date): Date {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
}

// UNIT_BOUNDARY_DESCRIPTION: what the approvals module gives the Slack cards of owner requests: a view of one routed request in the platform's own words, with the agent whose cards hold it, which for a sub-agent's request is the agent it surfaces on, the refusal of a `turn` request whose card cannot reach its owner (denied as the system, so the thread does not wait for a card that never comes), the "Don't wait" release of a Slack turn's waits, whether any held request still waits for an answer, the routed requests that still wait, bounded by age, of the owners who can get cards and not yet on a card, for the sweep, and every pending request of one owner, newest first, as the web's approvals list has them.
export function createOwnerRequestPorts(deps: {
  repo: Pick<
    ApprovalsRepository,
    | "getPending"
    | "resolvePending"
    | "countSince"
    | "listPendingRouted"
    | "listPendingForOwner"
  >;
  waiters: HoldWaiters;
  releaseTurnWaits: (agentId: string, release: TurnRelease) => Promise<void>;
  promotionRulesOf: (
    agentId: string,
  ) => Promise<readonly (PromotionRule & { id: string })[]>;
  spawnDeadlineOf?: (agentId: string) => Promise<Date | null>;
  sessionCategoryOf?: (
    agentId: string,
    sessionId: string,
  ) => Promise<SessionCategory | null>;
}) {
  async function restartOf(
    row: PendingApprovalRow,
  ): Promise<OwnerRequestViewData["restart"]> {
    if (
      row.payload.kind !== "ext_authz" &&
      row.payload.kind !== "egress_proposal"
    )
      return { path: false, host: false };
    const { host, port, method, path } = row.payload;
    const current = await deps.promotionRulesOf(row.agentId).catch(() => []);
    const restarts = (rule: Omit<PromotionRule, "source">) =>
      gatewayRestartImpact({
        current,
        adds: [{ ...rule, ...(port ? { port } : {}), source: "inbox" }],
      }).willRestart;
    return {
      path: restarts({ host, method, pathPattern: path }),
      host: restarts({ host, method: "*", pathPattern: "*" }),
    };
  }

  async function launchOf(
    row: PendingApprovalRow,
  ): Promise<OwnerRequestViewData["launch"]> {
    const { payload } = row;
    if (payload.kind !== "egress_proposal" || !payload.forAgentId) return null;
    const wider = payload.widerThanDriver === true;
    const deadline = deps.spawnDeadlineOf
      ? await deps.spawnDeadlineOf(row.agentId).catch(() => null)
      : null;
    return {
      reason: payload.reason,
      reach: reachOf(
        {
          host: payload.host,
          ...(payload.port !== undefined ? { port: payload.port } : {}),
          method: payload.method,
          pathPattern: payload.path,
        },
        wider ? "wider" : "wildcard",
      ),
      driverName: payload.forAgentName ?? null,
      wider,
      allowLabel: wider
        ? "Allow this"
        : `Allow ${wildcardHostReach(payload.host)}`,
      hostWideLabel:
        wider && (payload.method !== "*" || payload.path !== "*")
          ? `Allow all of ${payload.host}`
          : null,
      deadline: deadline ? deadline.toISOString() : null,
    };
  }

  async function promptOf(
    row: PendingApprovalRow,
  ): Promise<OwnerRequestViewData["prompt"]> {
    const { payload } = row;
    if (payload.kind !== "acp_native") return null;
    const args = payload.args;
    const session =
      deps.sessionCategoryOf && row.sessionId
        ? await deps
            .sessionCategoryOf(row.agentId, row.sessionId)
            .catch(() => null)
        : null;
    return {
      title: payload.toolName,
      input:
        args === undefined || args === null
          ? null
          : typeof args === "string"
            ? args
            : JSON.stringify(args, null, 2),
      options: PROMPT_OPTION_KINDS.filter(
        (kind) =>
          answerableOption(payload.options ?? [], kind, {
            idsWhole: payload.optionsWhole === true,
          }) !== undefined,
      ),
      session,
      ended: payload.ended ?? null,
    };
  }

  async function timesTodayOf(row: PendingApprovalRow): Promise<number> {
    if (row.type !== "ext_authz" && row.type !== "web_search") return 0;
    return deps.repo
      .countSince({
        agentId: row.agentId,
        type: row.type,
        host: row.payload.kind === "ext_authz" ? row.payload.host : null,
        since: startOfDay(new Date()),
      })
      .catch(() => 0);
  }

  return {
    async view(id: string): Promise<OwnerRequestViewData | null> {
      const row = await deps.repo.getPending(id);
      if (!row) return null;
      return {
        id: row.id,
        kind: row.type,
        status: row.status,
        agentId: row.agentId,
        ownerSub: row.ownerSub,
        route: row.ownerRoute ?? null,
        summary: summaryOf(row),
        host: hostOf(row),
        createdAt: row.createdAt.toISOString(),
        expiresAt: row.expiresAt.toISOString(),
        resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : null,
        verdict: row.verdict,
        decidedBy: row.decidedBy,
        call: callOf(row),
        network: networkOf(row),
        search:
          row.payload.kind === "web_search"
            ? {
                query: cardQueryOf(row.payload),
                followUps: row.payload.platform
                  ? 0
                  : WEB_SEARCH_FOLLOW_UP_QUERIES,
                flagged: row.payload.flagged?.kinds ?? null,
              }
            : null,
        from: fromOf(row),
        refusedIn: refusedInOf(row),
        timesToday: await timesTodayOf(row),
        restart: await restartOf(row),
        cardAgentId:
          "forAgentId" in row.payload && row.payload.forAgentId
            ? row.payload.forAgentId
            : row.agentId,
        launch: await launchOf(row),
        prompt: await promptOf(row),
      };
    },

    async refuseUnreachable(id: string): Promise<boolean> {
      const row = await deps.repo.getPending(id);
      if (!row || row.status !== "pending") return false;
      const denied = await deps.repo.resolvePending(
        id,
        "deny_once",
        UNREACHABLE_DECIDER,
      );
      if (!denied) return false;
      emit({
        type: EventType.ApprovalResolved,
        approvalId: id,
        agentId: row.agentId,
        ownerSub: row.ownerSub,
        resolution: "deny_once",
        ...(row.ownerRoute ? { ownerRoute: row.ownerRoute } : {}),
      });
      securityLog("warn", "egress.decision", {
        category: "egress",
        actor: row.ownerSub,
        actorKind: "system",
        surface: "slack",
        agentId: row.agentId,
        decision: "deny",
        correlationId: id,
        reason: "owner-unreachable",
      });
      return true;
    },

    releaseTurnWaits(agentId: string, release: TurnRelease): Promise<void> {
      return deps.releaseTurnWaits(agentId, release);
    },

    async anyoneWaits(id: string): Promise<boolean> {
      return (await deps.waiters.count(id)) > 0;
    },

    waiting(input: {
      since: Date;
      limit: number;
      ownerSubs: readonly string[];
      excluding: readonly string[];
    }): Promise<string[]> {
      return deps.repo.listPendingRouted(input);
    },

    async waitingFor(ownerSub: string): Promise<string[]> {
      const rows = await deps.repo.listPendingForOwner(ownerSub, {
        status: "pending",
        limit: WAITING_FOR_OWNER_LIMIT,
      });
      return rows.map((row) => row.id);
    },
  };
}

export type OwnerRequestPorts = ReturnType<typeof createOwnerRequestPorts>;
