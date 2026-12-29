import { shownRequestOf } from "../domain/shown-request.js";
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
  closeAbandoned,
  type HoldWaiters,
  type TurnReleases,
  waitForVerdict,
} from "./held-verdict.js";
import {
  type EgressAttendance,
  type OwnerCardReach,
  routeHold,
} from "./hold-route.js";
import type { GatewayBody } from "../domain/check-body.js";
import type { WebSearchGate } from "./web-search-gate.js";
import type { RestrictedModelGate } from "./restricted-model-gate.js";
import {
  ToolAccessUndecided,
  type ToolAccessGate,
} from "./tool-access-gate.js";
import { unheldConnectionRefusal } from "../domain/tool-access-refusal.js";
import { createToolCallHold, type ToolCallLabels } from "./tool-call-hold.js";
import { takeAllowOnce } from "./allow-once.js";
import {
  type AllowedForParent,
  type BoundedCheck,
  withinBounds,
  type RequestBounds,
} from "./request-bounds.js";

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
        | "outside"
        | "parent"
        | "credential"
        | "web-search"
        | "restricted-model"
        | "restricted-platform"
        | "tool-access"
        | "hold-released"
        | "allow-once-taken";
      readonly response: DeniedResponse;
    };

type SpendCall = Omit<
  Parameters<SpendCheck["checkCall"]>[0],
  "agentId" | "ownerSub" | "startedAt"
>;

export interface InjectedCredential {
  readonly connectionId: string;
  readonly key: string | null;
}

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
  /* UNIT_BOUNDARY_DESCRIPTION: the request's headers as the gateway sent them, when it decrypted the request. Read only to show a held request of a Restricted Agent to its owner, and never logged. */
  headers?: Readonly<Record<string, string>>;
  /* UNIT_BOUNDARY_DESCRIPTION: set by a check that came over a chain which hands over the whole request: every header line as the agent sent it, and the body. Only a Restricted Agent's chain does. `readable` is false when a header value is not text, or when the gateway's address step would read a prefix off the path, so that what a person would be shown is not what the upstream gets. */
  whole?: { readable: boolean };
  /* UNIT_BOUNDARY_DESCRIPTION: the Connection the gateway's address step says the request names. The gateway removes the marker the agent sent and writes its own, so the agent cannot choose it freely: it can only name a Connection in the request itself. */
  connectionId?: string | null;
  /* UNIT_BOUNDARY_DESCRIPTION: the server name of the request's TLS session, which a chain that checks bodies sends. It names the chain that carries the request, whatever Host header the agent wrote. */
  tlsHost?: string | null;
  /* UNIT_BOUNDARY_DESCRIPTION: the Connection credentials the gateway injects on the route the request took, each by its Connection and the key of its Secret, null for the Connection's own. An empty list injects none. Null, or left out, is a gateway rendered before it said so. */
  injects?: readonly InjectedCredential[] | null;
  /* UNIT_BOUNDARY_DESCRIPTION: aborts when the gateway cancels the check, which it does when the client that sent the request goes away. A held tool call then stops waiting, so it never uses up an approval on a request nobody reads. */
  signal?: AbortSignal;
}

export interface ExtAuthzGate {
  gateRequest(input: ExtAuthzGateInput): Promise<ExtAuthzDecision>;
}

// UNIT_BOUNDARY_DESCRIPTION: whose rules and approvals a request falls under: always the agent itself, a sub-agent and an Environment included, with `environment` naming an Environment so its approval says where the request came from.
export interface AgentIdentityResolver {
  resolve(agentId: string): Promise<{
    ownerSub: string;
    agentId: string;
    environment?: string;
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
  ): Promise<{
    verdict: ExtAuthzVerdict;
    rule: MatchedEgressRule;
    outside?: true;
  } | null>;
}

export interface ProviderScopes {
  covers(
    agentId: string,
    request: { host: string; port: number; tls: boolean; path: string },
  ): Promise<boolean>;
}

export type { EgressAttendance, OwnerCardReach } from "./hold-route.js";

interface CreateExtAuthzGateDeps {
  bounds: RequestBounds;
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
  restrictedModels?: RestrictedModelGate;
  toolAccess: ToolAccessGate;
  toolCallLabels: ToolCallLabels;
  holdSeconds: number;
  allowOnceOutlivesClient?: (ownerSub: string) => Promise<boolean>;
  platformAllowedAuthorities: readonly string[];
  platformItself?: PlatformItself;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The platform's own addresses, as a Restricted
 * Agent's machine may reach them. Such an Agent acts on the platform with its
 * own key only, so its gateway sends the platform a request only when that
 * request names the Agent's platform Connection, whose credential the gateway
 * then puts in. Every other request to the api-server is refused, whatever
 * credential it carries: a person's sign-in typed or approved from the
 * Agent's machine would otherwise let the Agent act as that person. The web
 * app and the sign-in service are refused outright for the same reason, also
 * when the install lists them as hosts inside the organization.
 */
export interface PlatformItself {
  /* UNIT_BOUNDARY_DESCRIPTION: the host the platform Connection points at: the api-server's own Service. */
  apiHost: string | null;
  /* UNIT_BOUNDARY_DESCRIPTION: the hosts of the web app and of the sign-in service, as a browser and the CLI's sign-in reach them. */
  signInHosts: ReadonlySet<string>;
  isRestricted: (agentId: string) => Promise<boolean>;
  isPlatformConnection: (connectionId: string) => Promise<boolean>;
}

/* UNIT_BOUNDARY_DESCRIPTION: the egress check the gateway asks about every request, inside its bounds. The decision within them is not exported, so nothing answers the gateway without them. */
export function createExtAuthzGate(deps: CreateExtAuthzGateDeps): ExtAuthzGate {
  return withinBounds(deps.bounds, createDecision(deps));
}

function createDecision(
  deps: Omit<CreateExtAuthzGateDeps, "bounds">,
): BoundedCheck {
  const toolCallHold = createToolCallHold(deps);
  const gate: BoundedCheck = {
    async gateRequest(
      {
        agentId,
        host: requestHost,
        port,
        tls,
        method,
        path,
        spendCall,
        modelCall,
        body,
        headers,
        whole,
        connectionId,
        tlsHost,
        signal,
      },
      asked,
    ) {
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
      if (
        deps.platformItself &&
        (await refusedOnPlatform(deps.platformItself, {
          agentId: identity.agentId,
          host,
          connectionId: connectionId ?? null,
          method,
          path,
        }))
      ) {
        securityLog("warn", "egress.decision", {
          category: "egress",
          actor: identity.ownerSub,
          actorKind: "agent",
          surface: "ext-authz",
          agentId: identity.agentId,
          target: host,
          decision: "deny",
          reason: "restricted-platform",
          detail: { method, ...auditPath(path), via },
        });
        return {
          verdict: "refuse",
          basis: "restricted-platform",
          response: restrictedPlatformRefusal(host),
        };
      }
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

      if (deps.restrictedModels) {
        const kept = await deps.restrictedModels.check({
          agentId,
          ownerSub: identity.ownerSub,
          via,
          method,
          host,
          path,
          body,
          connectionId: connectionId ?? null,
        });
        if (!kept.pass)
          return {
            verdict: "refuse",
            basis: "restricted-model",
            response: kept.response,
          };
      }

      if (spendCall) {
        const spend = await deps.spend.checkCall({
          ...spendCall,
          agentId,
          ownerSub: identity.ownerSub,
          startedAt: new Date(),
        });
        if (spend.verdict === "refuse") {
          await deps.questions.ask({
            agentId: spend.payer,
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
        asked === null &&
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
      const denied = matched?.verdict === "deny" && !matched.outside;
      /* UNIT_BOUNDARY_DESCRIPTION: a Restricted Agent's request to a host outside its organization, or outside its parent's, as its owner is shown it. A request the gateway decrypted and sent whole is not refused here: it goes on to wait for the owner, under a key of its whole content. One that cannot be shown whole, or was not decrypted, is refused at once. */
      const outside =
        !denied &&
        (matched?.outside === true || asked?.outsideOrganization === true);
      const shown = outside
        ? shownRequestOf({
            method,
            host,
            port,
            path,
            headers,
            body,
            decrypted: Boolean(tlsHost) && whole?.readable === true,
          })
        : null;
      if (outside && shown?.kind !== "whole") {
        securityLog("warn", "egress.decision", {
          category: "egress",
          actor: identity.ownerSub,
          actorKind: "agent",
          surface: "ext-authz",
          agentId: identity.agentId,
          target: host,
          decision: "deny",
          reason:
            shown?.kind === "too-large"
              ? "not-shown-whole"
              : shown?.kind === "stream"
                ? "outside-stream"
                : "outside",
          detail: { method, ...auditPath(path), basis: "outside", via },
        });
        return {
          verdict: "refuse",
          basis: "outside",
          response:
            shown?.kind === "too-large"
              ? notShownWholeRefusal(host)
              : shown?.kind === "stream"
                ? streamRefusal(host)
                : outsideRefusal(host),
        };
      }
      const contentKey = shown?.kind === "whole" ? shown.key : undefined;
      if (matched && (denied || (matched.verdict === "allow" && !asked))) {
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
            detail: {
              method,
              ...auditPath(path),
              basis: "rule",
              via,
            },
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

      if (toolCallApproved && !outside && !asked)
        return (await releasedConnectionGone()) ? unheldConnection() : "allow";

      /* UNIT_BOUNDARY_DESCRIPTION: the parent the owner's answer must cover too, which the approval names, so an answer given for the sub-agent alone is never taken for both. */
      const parentAgentId = asked?.parentId ?? null;
      const allowed: ExtAuthzDecision | AllowedForParent =
        parentAgentId === null
          ? "allow"
          : { verdict: "allow", answeredFor: parentAgentId };
      const attendee = identity.agentId;
      const nonDefaultPort = port === (tls ? 443 : 80) ? undefined : port;
      const holdMs = deps.holdSeconds * 1000;
      /* UNIT_BOUNDARY_DESCRIPTION: an answer to a request that waits with its content is for the request that was waiting when it was given. A request sent again never takes an earlier answer: it waits and is read again. */
      const usedOnce =
        contentKey === undefined
          ? await takeAllowOnce(deps, {
              agentId: identity.agentId,
              ownerSub: identity.ownerSub,
              shape: {
                type: "ext_authz",
                host,
                port: nonDefaultPort,
                method,
                path,
                parentAgentId,
              },
            })
          : null;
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
          detail: {
            method,
            ...auditPath(path),
            basis: "hold",
            via,
            parent: parentAgentId,
          },
        });
        return allowed;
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
        contentKey,
        parentAgentId,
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
            ...(parentAgentId === null ? {} : { parentAgentId }),
            ...(routed.refusedIn ? { refusedIn: routed.refusedIn } : {}),
            ...(shown?.kind === "whole"
              ? { contentKey: shown.key, content: shown.content }
              : {}),
          },
          expiresAt,
          ownerRoute: routed.route,
        });
        emit({
          type: EventType.ApprovalRequested,
          approvalId: pendingId,
          agentId: identity.agentId,
          ownerSub: identity.ownerSub,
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
        parentAgentId,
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
          parent: parentAgentId,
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
      if (reason === "hold-abandoned" && contentKey !== undefined)
        await closeAbandoned(deps, pendingId, {
          agentId: identity.agentId,
          ownerSub: identity.ownerSub,
          route: routed.route,
        });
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
          parent: parentAgentId,
          ...routeDetail,
        },
      });
      if (reason === "hold-released")
        return {
          verdict: "refuse",
          basis: "hold-released",
          response: releasedRefusal(host),
        };
      return verdict === "allow" ? allowed : verdict;
    },
  };
  return {
    gateRequest: (input, asked) =>
      gate.gateRequest(input, asked).catch((error: unknown) => {
        if (!(error instanceof ToolAccessUndecided)) throw error;
        return {
          verdict: "refuse",
          basis: "tool-access",
          response: error.response,
        };
      }),
  };
}

const VERSION_PATH = "/api/version";

/* UNIT_BOUNDARY_DESCRIPTION: whether a request to one of the platform's own addresses is refused because its Agent is a Restricted Agent: one to the web app or the sign-in service always, and one to the api-server unless it names the Agent's platform Connection. One question to the api-server needs no Connection: which version it runs. The CLI asks it before every command and sends no key with it, so without it no command of a Restricted Agent would run; the answer says nothing of anyone. */
async function refusedOnPlatform(
  platform: PlatformItself,
  request: {
    agentId: string;
    host: string;
    connectionId: string | null;
    method: string;
    path: string;
  },
): Promise<boolean> {
  const signIn = platform.signInHosts.has(request.host);
  if (!signIn && request.host !== platform.apiHost) return false;
  if (!(await platform.isRestricted(request.agentId))) return false;
  if (signIn) return true;
  if (request.method === "GET" && request.path === VERSION_PATH) return false;
  return (
    request.connectionId === null ||
    !(await platform.isPlatformConnection(request.connectionId))
  );
}

function restrictedPlatformRefusal(host: string): DeniedResponse {
  return {
    status: 403,
    headers: {
      "content-type": "text/plain",
      [PLATFORM_REFUSAL_HEADER]: "egress",
    },
    body: `Blocked by the egress gateway, not the upstream: this agent is restricted, so it acts on the platform with its own key only, through its platform connection. A request to ${host} that does not name that connection is not sent, and neither is a sign-in: do not ask anyone to sign in or to approve a sign-in from this machine.`,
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

function streamRefusal(host: string): DeniedResponse {
  return {
    status: 403,
    headers: {
      "content-type": "text/plain",
      [PLATFORM_REFUSAL_HEADER]: "egress",
    },
    body: `Blocked by the egress gateway, not the upstream: this agent is restricted, and ${host} is outside its organization. Its owner approves a request to such a host by reading all of it, and this request asks to change the connection's protocol (an upgrade, such as a WebSocket), so what would follow it cannot be shown. It was not sent. No setting or network rule changes this for a restricted agent.`,
  };
}

function notShownWholeRefusal(host: string): DeniedResponse {
  return {
    status: 413,
    headers: {
      "content-type": "text/plain",
      [PLATFORM_REFUSAL_HEADER]: "egress",
    },
    body: `Blocked by the egress gateway, not the upstream: this agent is restricted, and ${host} is outside its organization. Its owner approves such a request by reading all of it, and this request's body is 64 KiB or more, so it cannot be shown whole. It was not sent. No setting or network rule changes this for a restricted agent: send less than 64 KiB in one request.`,
  };
}

function outsideRefusal(host: string): DeniedResponse {
  return {
    status: 403,
    headers: {
      "content-type": "text/plain",
      [PLATFORM_REFUSAL_HEADER]: "egress",
    },
    body: `Blocked by the egress gateway, not the upstream: this agent is restricted, and ${host} is outside its organization. Its owner approves a request to such a host one at a time, by reading it, and this request could not be read. It was not sent. No setting or network rule changes this for a restricted agent.`,
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: a network rule as a refusal names it to the agent. */
export function ruleInWords(
  verdict: ExtAuthzVerdict,
  rule: MatchedEgressRule,
): string {
  const ruleHost = rule.port ? `${rule.host}:${rule.port}` : rule.host;
  return `${verdict} ${ruleHost}, method ${rule.method}, path ${rule.pathPattern}`;
}

function ruleRefusal(host: string, rule: MatchedEgressRule): DeniedResponse {
  return {
    status: 403,
    headers: {
      "content-type": "text/plain",
      [PLATFORM_REFUSAL_HEADER]: "egress",
    },
    body: `Blocked by network rule "${ruleInWords("deny", rule)}": the egress gateway refused this request to ${host}, not the upstream. The agent's owner can change the rule in the agent's network settings.`,
  };
}
