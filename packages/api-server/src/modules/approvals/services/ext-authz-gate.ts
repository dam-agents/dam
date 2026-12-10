import { randomUUID } from "node:crypto";
import { match } from "ts-pattern";
import type { ApprovalsRepository } from "../infrastructure/approvals-repository.js";
import type { RedisBus } from "../../../core/redis-bus.js";
import {
  buildExtAuthzSynthFrame,
  injectChannelOf,
} from "../infrastructure/acp-frames.js";
import { securityLog } from "../../../core/security-log.js";
import { emit, EventType } from "../../../events.js";
import { auditPath } from "../../../core/audit-path.js";
import { hasDotSegment } from "../domain/dot-segment.js";
import { canonicalEgressHost, PLATFORM_REFUSAL_HEADER } from "api-server-api";
import type { SpendCheck } from "../../spend/index.js";
import type { SpendLimitQuestions } from "./spend-limit-questions.js";
import {
  type HoldWaiters,
  type TurnReleases,
  type SettledVerdict,
  waitForVerdict,
} from "./held-verdict.js";
import {
  type EgressAttendance,
  type OwnerCardReach,
  routeHold,
} from "./hold-route.js";
import type { GatewayBody } from "../domain/check-body.js";
import type { WebSearchGate } from "./web-search-gate.js";
import type { ToolAccessGate } from "./tool-access-gate.js";
import { unheldConnectionRefusal } from "../domain/tool-access-refusal.js";
import { createToolCallHold, type ToolCallLabels } from "./tool-call-hold.js";
import { takeAllowOnce } from "./allow-once.js";

export type ExtAuthzVerdict = "allow" | "deny";

export interface DeniedResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

export type ExtAuthzDecision =
  | ExtAuthzVerdict
  | {
      readonly verdict: "refuse";
      readonly basis:
        | "spend"
        | "rule"
        | "web-search"
        | "tool-access"
        | "hold-released"
        | "allow-once-taken";
      readonly response: DeniedResponse;
    };

type SpendCall = Omit<
  Parameters<SpendCheck["checkCall"]>[0],
  "agentId" | "ownerSub" | "startedAt"
>;

interface ExtAuthzGateInput {
  agentId: string;
  host: string;
  port: number;
  tls: boolean;
  method: string;
  path: string;
  spendCall?: SpendCall | null;
  /* UNIT_BOUNDARY_DESCRIPTION: set when the request came over a model-provider chain, whose spend meter marks every request, billable or not, so a path spelled to look unbillable is still read for web search. `sessionId` is the Model Router's stamp when the meter kept it. */
  modelCall?: { sessionId: string | null };
  body?: GatewayBody;
  /* UNIT_BOUNDARY_DESCRIPTION: the Connection the gateway's address step says the request names. The gateway removes the marker the agent sent and writes its own, so the agent cannot choose it freely: it can only name a Connection in the request itself. */
  connectionId?: string | null;
  /* UNIT_BOUNDARY_DESCRIPTION: the server name of the request's TLS session, which a chain that checks bodies sends. It names the chain that carries the request, whatever Host header the agent wrote. */
  tlsHost?: string | null;
  /* UNIT_BOUNDARY_DESCRIPTION: aborts when the gateway cancels the check, which it does when the client that sent the request goes away. A held tool call then stops waiting, so it never uses up an approval on a request nobody reads. */
  signal?: AbortSignal;
}

export interface ExtAuthzGate {
  gateRequest(input: ExtAuthzGateInput): Promise<ExtAuthzDecision>;
}

// UNIT_BOUNDARY_DESCRIPTION: whose rules and approvals a request falls under: the agent itself, the driver of an invocation sub-agent, or the Owning Agent of an Environment, which `environment` then names so the approval says where the request came from; or a child whose egress is its own (`own`), whose open rules deny what they do not allow, and whose scoped rules are widened only by the user, on its parent.
export interface AgentIdentityResolver {
  resolve(agentId: string): Promise<{
    ownerSub: string;
    agentId: string;
    environment?: string;
    own?: { mode: "open" | "scoped"; parentAgentId: string };
  } | null>;
}

export interface MatchedEgressRule {
  readonly host: string;
  readonly port?: number;
  readonly method: string;
  readonly pathPattern: string;
}

export interface EgressRuleMatcher {
  match(
    agentId: string,
    host: string,
    port: number,
    tls: boolean,
    method: string,
    path: string,
  ): Promise<{ verdict: ExtAuthzVerdict; rule: MatchedEgressRule } | null>;
}

// UNIT_BOUNDARY_DESCRIPTION: whether a rule a child's driver asked for, which waits for the owner, would speak for a request once written, read as the gate's own lookup reads a stored rule.
export type WaitingRuleSpeaksFor = (
  rule: { host: string; port?: number; method: string; pathPattern: string },
  request: {
    host: string;
    port: number;
    tls: boolean;
    method: string;
    path: string;
  },
) => boolean;

export interface ProviderScopes {
  covers(
    agentId: string,
    request: { host: string; port: number; tls: boolean; path: string },
  ): Promise<boolean>;
}

export type { EgressAttendance, OwnerCardReach } from "./hold-route.js";

interface CreateExtAuthzGateDeps {
  repo: ApprovalsRepository;
  bus: RedisBus;
  identityResolver: AgentIdentityResolver;
  ruleMatcher: EgressRuleMatcher;
  providerScopes: ProviderScopes;
  attendance: EgressAttendance;
  cardReach: OwnerCardReach;
  waiters?: HoldWaiters;
  releases?: TurnReleases;
  spend: Pick<SpendCheck, "checkCall">;
  questions: SpendLimitQuestions;
  webSearch?: WebSearchGate;
  toolAccess: ToolAccessGate;
  toolCallLabels: ToolCallLabels;
  holdSeconds: number;
  allowOnceOutlivesClient?: (ownerSub: string) => Promise<boolean>;
  platformAllowedAuthorities: readonly string[];
  waitingRuleSpeaksFor: WaitingRuleSpeaksFor;
}

export function createExtAuthzGate(deps: CreateExtAuthzGateDeps): ExtAuthzGate {
  const toolCallHold = createToolCallHold(deps);
  return {
    async gateRequest({
      agentId,
      host: requestHost,
      port,
      tls,
      method,
      path,
      spendCall,
      modelCall,
      body,
      connectionId,
      tlsHost,
      signal,
    }) {
      const host = canonicalEgressHost(requestHost);
      const identity = await deps.identityResolver.resolve(agentId);
      if (!identity) {
        securityLog("warn", "egress.decision", {
          category: "egress",
          actor: null,
          actorKind: "agent",
          surface: "ext-authz",
          agentId,
          target: host,
          decision: "deny",
          reason: "identity-unresolved",
          detail: { method, ...auditPath(path) },
        });
        return "deny";
      }

      const via = identity.agentId !== agentId ? agentId : undefined;
      /* UNIT_BOUNDARY_DESCRIPTION: the request as the tool-access check reads it, kept so that a released request is checked again whole and not only for the grants it names. */
      const toolAccessInput = {
        agentId,
        identity,
        via,
        host,
        tls,
        tlsHost: tlsHost ? canonicalEgressHost(tlsHost) : null,
        method,
        path,
        connectionId: connectionId ?? null,
        body,
      };
      const unheldConnection = (): ExtAuthzDecision => {
        securityLog("warn", "egress.decision", {
          category: "egress",
          actor: identity.ownerSub,
          actorKind: "agent",
          surface: "ext-authz",
          agentId: identity.agentId,
          target: host,
          decision: "deny",
          reason: "tool-access-connection-unheld",
          detail: {
            method,
            ...auditPath(path),
            basis: "tool-access",
            via,
          },
        });
        return {
          verdict: "refuse",
          basis: "tool-access",
          response: unheldConnectionRefusal({ host }),
        };
      };
      const released = new Set<string>();
      let toolCallApproved = false;
      const unheldAfterWait = async (verdict: ExtAuthzDecision) =>
        verdict === "allow" &&
        !(await deps.toolAccess.stillHeld({
          agentId,
          connectionIds: [
            ...new Set([
              ...(connectionId != null ? [connectionId] : []),
              ...released,
            ]),
          ],
          input: toolAccessInput,
          toolCallApproved,
        }));
      const dotSegmentDeny = (): ExtAuthzDecision => {
        securityLog("warn", "egress.decision", {
          category: "egress",
          actor: identity.ownerSub,
          actorKind: "agent",
          surface: "ext-authz",
          agentId: identity.agentId,
          target: host,
          decision: "deny",
          reason: "dot-segment",
          detail: { method, ...auditPath(path), via },
        });
        return "deny";
      };

      if (spendCall) {
        const spend = await deps.spend.checkCall({
          ...spendCall,
          agentId,
          ownerSub: identity.ownerSub,
          startedAt: new Date(),
        });
        if (spend.verdict === "refuse") {
          await deps.questions.ask({
            agentId: spendCall.payer,
            ownerSub: identity.ownerSub,
            questions: spend.questions,
          });
          securityLog("warn", "egress.decision", {
            category: "egress",
            actor: identity.ownerSub,
            actorKind: "agent",
            surface: "ext-authz",
            agentId: identity.agentId,
            target: host,
            decision: "deny",
            reason: match(spend.reason)
              .with("ceiling", () => "spend-ceiling")
              .with("limit", () => "spend-limit")
              .exhaustive(),
            detail: {
              method,
              ...auditPath(path),
              basis: "spend",
              status: spend.response.status,
              via,
            },
          });
          return {
            verdict: "refuse",
            basis: "spend",
            response: spend.response,
          };
        }
      }

      if (modelCall && deps.webSearch) {
        const searched = await deps.webSearch.check({
          agentId,
          identity,
          via,
          host,
          path,
          body,
          sessionId: modelCall.sessionId,
          signal,
          ...(connectionId != null
            ? {
                stillHeld: () =>
                  deps.toolAccess.stillHeld({
                    agentId,
                    connectionIds: [connectionId],
                    input: toolAccessInput,
                    toolCallApproved,
                  }),
              }
            : {}),
        });
        if (!searched.pass)
          return {
            verdict: "refuse",
            basis: "web-search",
            response: searched.response,
          };
        if (searched.released && connectionId != null)
          released.add(connectionId);
      }

      const tools = await deps.toolAccess.check(toolAccessInput);
      if (tools.kind === "refuse")
        return {
          verdict: "refuse",
          basis: "tool-access",
          response: tools.response,
        };
      if (tools.kind === "pass")
        for (const id of tools.connectionIds) released.add(id);
      if (tools.kind === "hold") {
        if (hasDotSegment(path)) return dotSegmentDeny();
        const held = await toolCallHold.hold({
          identity,
          via,
          method,
          path,
          toolCall: tools.toolCall,
          signal,
          stillHeld: () =>
            deps.toolAccess.stillHeld({
              agentId,
              connectionIds: [
                ...new Set([
                  tools.toolCall.connection.connectionId,
                  ...(connectionId != null ? [connectionId] : []),
                ]),
              ],
              input: toolAccessInput,
              toolCallApproved: true,
            }),
        });
        if (held.kind !== "allow")
          return match(held)
            .returnType<ExtAuthzDecision>()
            .with({ kind: "abandoned" }, () => "deny")
            .with({ kind: "unheld" }, () => unheldConnection())
            .with({ kind: "refuse" }, ({ response }) => ({
              verdict: "refuse",
              basis: "tool-access",
              response,
            }))
            .exhaustive();
        if (connectionId != null) released.add(connectionId);
        released.add(tools.toolCall.connection.connectionId);
        toolCallApproved = true;
      }
      const releasedConnectionGone = async () =>
        released.size > 0 &&
        !(await deps.toolAccess.stillHeld({
          agentId,
          connectionIds: [...released],
          input: toolAccessInput,
          toolCallApproved,
        }));

      if (deps.platformAllowedAuthorities.includes(`${host}:${port}`)) {
        if (await releasedConnectionGone()) return unheldConnection();
        securityLog("info", "egress.decision", {
          category: "egress",
          actor: identity.ownerSub,
          actorKind: "agent",
          surface: "ext-authz",
          agentId: identity.agentId,
          target: host,
          decision: "allow",
          detail: {
            method,
            ...auditPath(path),
            basis: "platform",
            via,
          },
        });
        return "allow";
      }

      if (hasDotSegment(path)) return dotSegmentDeny();

      const matched = await deps.ruleMatcher.match(
        identity.agentId,
        host,
        port,
        tls,
        method,
        path,
      );
      if (
        matched?.verdict !== "allow" &&
        (await deps.providerScopes.covers(agentId, { host, port, tls, path }))
      ) {
        if (await releasedConnectionGone()) return unheldConnection();
        const overridden = matched?.verdict === "deny";
        securityLog(overridden ? "warn" : "info", "egress.decision", {
          category: "egress",
          actor: identity.ownerSub,
          actorKind: "agent",
          surface: "ext-authz",
          agentId: identity.agentId,
          target: host,
          decision: "allow",
          ...(overridden ? { reason: "provider-over-deny-rule" } : {}),
          detail: { method, ...auditPath(path), basis: "provider", via },
        });
        return "allow";
      }
      if (matched) {
        if (matched.verdict === "allow" && (await releasedConnectionGone()))
          return unheldConnection();
        securityLog(
          matched.verdict === "deny" ? "warn" : "info",
          "egress.decision",
          {
            category: "egress",
            actor: identity.ownerSub,
            actorKind: "agent",
            surface: "ext-authz",
            agentId: identity.agentId,
            target: host,
            decision: matched.verdict,
            detail: { method, ...auditPath(path), basis: "rule", via },
          },
        );
        return matched.verdict === "deny"
          ? {
              verdict: "refuse",
              basis: "rule",
              response: ruleRefusal(host, matched.rule),
            }
          : matched.verdict;
      }

      if (toolCallApproved)
        return (await releasedConnectionGone()) ? unheldConnection() : "allow";

      if (identity.own?.mode === "open") {
        const waiting = (
          await deps.repo.listPendingChildEgressRequests(identity.agentId)
        ).find(
          (row) =>
            row.payload.kind === "egress_proposal" &&
            deps.waitingRuleSpeaksFor(
              {
                host: row.payload.host,
                ...(row.payload.port !== undefined
                  ? { port: row.payload.port }
                  : {}),
                method: row.payload.method,
                pathPattern: row.payload.path,
              },
              { host, port, tls, method, path },
            ),
        );
        if (waiting) {
          securityLog("warn", "egress.hold", {
            category: "egress",
            actor: identity.ownerSub,
            actorKind: "agent",
            surface: "ext-authz",
            agentId: identity.agentId,
            target: host,
            decision: "hold",
            correlationId: waiting.id,
            detail: {
              method,
              ...auditPath(path),
              via,
              basis: "child-rule-waiting",
            },
          });
          const settled = await waitForVerdict(deps, waiting.id, {
            ownsRequest: false,
          });
          securityLog(
            settled.verdict === "deny" ? "warn" : "info",
            "egress.decision",
            {
              category: "egress",
              actor: identity.ownerSub,
              actorKind: "agent",
              surface: "ext-authz",
              agentId: identity.agentId,
              target: host,
              decision:
                settled.reason === "hold-expired" ? "expired" : settled.verdict,
              correlationId: waiting.id,
              reason: settled.reason,
              detail: {
                method,
                ...auditPath(path),
                basis: "child-rule-waiting",
                via,
              },
            },
          );
          if (await unheldAfterWait(settled.verdict)) return unheldConnection();
          return settled.verdict === "allow"
            ? "allow"
            : {
                verdict: "refuse",
                basis: "rule",
                response: waitingRefusal(host, settled.reason),
              };
        }
        securityLog("warn", "egress.decision", {
          category: "egress",
          actor: identity.ownerSub,
          actorKind: "agent",
          surface: "ext-authz",
          agentId: identity.agentId,
          target: host,
          decision: "deny",
          reason: "open-child-unlisted",
          detail: { method, ...auditPath(path), via },
        });
        return "deny";
      }

      const attendee = identity.own?.parentAgentId ?? identity.agentId;
      const nonDefaultPort = port === (tls ? 443 : 80) ? undefined : port;
      const holdMs = deps.holdSeconds * 1000;
      const usedOnce = await takeAllowOnce(deps, {
        agentId: identity.agentId,
        ownerSub: identity.ownerSub,
        shape: { type: "ext_authz", host, port: nonDefaultPort, method, path },
      });
      if (usedOnce) {
        if (await unheldAfterWait("allow")) return unheldConnection();
        securityLog("info", "egress.decision", {
          category: "egress",
          actor: identity.ownerSub,
          actorKind: "agent",
          surface: "ext-authz",
          agentId: identity.agentId,
          target: host,
          decision: "allow",
          correlationId: usedOnce,
          reason: "allow-once-used",
          detail: { method, ...auditPath(path), basis: "hold", via },
        });
        return "allow";
      }

      const decidedAt = Date.now();
      const routed = await routeHold(deps, {
        attendee,
        ownerSub: identity.ownerSub,
      });
      const routeDetail = {
        route: routed.route,
        decidedBy: routed.basis,
        addressed: routed.addressedTurnOpen,
      };

      const existing = await deps.repo.findActivePendingExtAuthz({
        agentId: identity.agentId,
        host,
        port: nonDefaultPort,
        method,
        path,
      });
      const pendingId = existing?.id ?? randomUUID();
      let expiresAt = existing?.expiresAt ?? new Date(Date.now() + holdMs);
      if (!existing) {
        await deps.repo.insertPending({
          id: pendingId,
          type: "ext_authz",
          agentId: identity.agentId,
          ownerSub: identity.ownerSub,
          sessionId: null,
          payload: {
            kind: "ext_authz",
            host,
            ...(nonDefaultPort ? { port: nonDefaultPort } : {}),
            method,
            path,
            viaAgentId: via,
            ...(identity.environment
              ? { viaEnvironment: identity.environment }
              : {}),
            ...(identity.own ? { forAgentId: identity.own.parentAgentId } : {}),
            ...(routed.refusedIn ? { refusedIn: routed.refusedIn } : {}),
          },
          expiresAt,
          ownerRoute: routed.route,
        });
        emit({
          type: EventType.ApprovalRequested,
          approvalId: pendingId,
          agentId: identity.agentId,
          ownerSub: identity.ownerSub,
          ...(identity.own ? { forAgentId: identity.own.parentAgentId } : {}),
          ownerRoute: routed.route,
        });
      } else if (routed.route === "turn" && existing.ownerRoute !== "turn") {
        const raisedUntil = new Date(Date.now() + holdMs);
        if (await deps.repo.raiseRoute(pendingId, raisedUntil)) {
          expiresAt = raisedUntil;
          emit({
            type: EventType.ApprovalRouteRaised,
            approvalId: pendingId,
            agentId: identity.agentId,
            ownerSub: identity.ownerSub,
            ownerRoute: "turn",
          });
          securityLog("info", "egress.hold_raised", {
            category: "egress",
            actor: identity.ownerSub,
            actorKind: "agent",
            surface: "ext-authz",
            agentId: identity.agentId,
            target: host,
            decision: "hold",
            correlationId: pendingId,
            detail: {
              method,
              ...auditPath(path),
              via,
              expiresAt: raisedUntil.toISOString(),
            },
          });
        }
      } else if (
        routed.verdict === "hold" &&
        existing.payload.kind === "ext_authz" &&
        existing.payload.refusedIn
      ) {
        await deps.repo.clearRefusal(pendingId);
      }

      if (routed.verdict === "refuse") {
        securityLog("warn", "egress.decision", {
          category: "egress",
          actor: identity.ownerSub,
          actorKind: "agent",
          surface: "ext-authz",
          agentId: identity.agentId,
          target: host,
          decision: "deny",
          correlationId: pendingId,
          reason: routed.basis,
          detail: {
            method,
            ...auditPath(path),
            basis: "unattended",
            via,
            ...routeDetail,
          },
        });
        return "deny";
      }

      const frame = buildExtAuthzSynthFrame({
        approvalId: pendingId,
        host,
        port: nonDefaultPort,
        method,
        path,
      });
      void deps.bus.publish(injectChannelOf(identity.agentId), frame);
      securityLog("warn", "egress.hold", {
        category: "egress",
        actor: identity.ownerSub,
        actorKind: "agent",
        surface: "ext-authz",
        agentId: identity.agentId,
        target: host,
        decision: "hold",
        correlationId: pendingId,
        detail: {
          method,
          ...auditPath(path),
          via,
          joined: existing !== null,
          ...routeDetail,
        },
      });

      const settledVerdict = await waitForVerdict(deps, pendingId, {
        signal,
        expiresAt,
        ...(routed.route === "turn"
          ? { release: { agentId: attendee, decidedAt } }
          : {}),
        tracked: {
          agentId: identity.agentId,
          ownerSub: identity.ownerSub,
          route: routed.route,
        },
      });
      const { verdict, reason } = settledVerdict;
      if (settledVerdict.reason === "hold-expired" && settledVerdict.flipped) {
        emit({
          type: EventType.ApprovalResolved,
          approvalId: pendingId,
          agentId: identity.agentId,
          ownerSub: identity.ownerSub,
          resolution: "expired",
          ownerRoute: routed.route,
        });
      }
      if (verdict === "allow" && settledVerdict.singleUse) {
        if (await unheldAfterWait(verdict)) return unheldConnection();
        const claimed = await deps.repo
          .consumeAllowOnce({ id: pendingId })
          .catch(() => undefined);
        if (claimed === undefined) {
          securityLog("warn", "egress.decision", {
            category: "egress",
            actor: identity.ownerSub,
            actorKind: "agent",
            surface: "ext-authz",
            agentId: identity.agentId,
            target: host,
            decision: "deny",
            correlationId: pendingId,
            reason: "allow-once-unreadable",
            detail: {
              method,
              ...auditPath(path),
              basis: "hold",
              via,
              ...routeDetail,
            },
          });
          return "deny";
        }
        if (claimed === null) {
          securityLog("warn", "egress.decision", {
            category: "egress",
            actor: identity.ownerSub,
            actorKind: "agent",
            surface: "ext-authz",
            agentId: identity.agentId,
            target: host,
            decision: "deny",
            correlationId: pendingId,
            reason: "allow-once-taken",
            detail: {
              method,
              ...auditPath(path),
              basis: "hold",
              via,
              ...routeDetail,
            },
          });
          return {
            verdict: "refuse",
            basis: "allow-once-taken",
            response: takenRefusal(host),
          };
        }
      }
      if (await unheldAfterWait(verdict)) return unheldConnection();
      securityLog(verdict === "deny" ? "warn" : "info", "egress.decision", {
        category: "egress",
        actor: identity.ownerSub,
        actorKind: "agent",
        surface: "ext-authz",
        agentId: identity.agentId,
        target: host,
        decision: reason === "hold-expired" ? "expired" : verdict,
        correlationId: pendingId,
        reason,
        detail: {
          method,
          ...auditPath(path),
          basis: "hold",
          via,
          ...routeDetail,
        },
      });
      if (reason === "hold-released")
        return {
          verdict: "refuse",
          basis: "hold-released",
          response: releasedRefusal(host),
        };
      return verdict;
    },
  };
}

function takenRefusal(host: string): DeniedResponse {
  return {
    status: 403,
    headers: {
      "content-type": "text/plain",
      [PLATFORM_REFUSAL_HEADER]: "egress",
    },
    body: `Blocked by the egress gateway, not the upstream: the owner allowed one request to ${host}, and another request was already made with that answer. This request was not sent.`,
  };
}

function releasedRefusal(host: string): DeniedResponse {
  return {
    status: 403,
    headers: {
      "content-type": "text/plain",
      [PLATFORM_REFUSAL_HEADER]: "egress",
    },
    body: `The wait for the owner's answer about ${host} was ended in Slack, so the egress gateway did not send this request. The request was not denied: it still waits for the agent's owner, and the person who asked can ask again once the owner allows it.`,
  };
}

function ruleRefusal(host: string, rule: MatchedEgressRule): DeniedResponse {
  const ruleHost = rule.port ? `${rule.host}:${rule.port}` : rule.host;
  return {
    status: 403,
    headers: {
      "content-type": "text/plain",
      [PLATFORM_REFUSAL_HEADER]: "egress",
    },
    body: `Blocked by network rule "deny ${ruleHost}, method ${rule.method}, path ${rule.pathPattern}": the egress gateway refused this request to ${host}, not the upstream. The agent's owner can change the rule in the agent's network settings.`,
  };
}

function waitingRefusal(
  host: string,
  reason: SettledVerdict["reason"],
): DeniedResponse {
  const why = match(reason)
    .with(
      "hold-resolved",
      () => "the agent's owner declined the network rule that would allow it",
    )
    .with(
      "hold-withdrawn",
      () =>
        "the network rule that would allow it is no longer asked of the agent's owner",
    )
    .with(
      "hold-expired",
      () =>
        "the network rule that would allow it still waits for the owner's approval, and the owner did not answer in time",
    )
    .with(
      "hold-abandoned",
      "hold-released",
      () =>
        "the network rule that would allow it still waits for the owner's approval, and the request stopped waiting",
    )
    .exhaustive();
  return {
    status: 403,
    headers: {
      "content-type": "text/plain",
      [PLATFORM_REFUSAL_HEADER]: "egress",
    },
    body: `Blocked by the egress gateway, not the upstream: this request to ${host} was not allowed because ${why}. The agent that launched this one set the rule; its owner approves it on Home.`,
  };
}
