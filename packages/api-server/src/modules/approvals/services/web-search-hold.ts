import { randomUUID } from "node:crypto";
import type {
  FlaggedQuery,
  SensitiveDataKind,
  SensitiveSpan,
} from "api-server-api";
import type { ApprovalsRepository } from "../infrastructure/approvals-repository.js";
import type { RedisBus } from "../../../core/redis-bus.js";
import {
  buildWebSearchSynthFrame,
  injectChannelOf,
} from "../infrastructure/acp-frames.js";
import { emit, EventType } from "../../../events.js";
import {
  flaggedQueryOf,
  MAX_CHECKED_QUERY_LENGTH,
} from "../domain/sensitive-query.js";
import type { WebSearchRefusalReason } from "../domain/web-search-refusal.js";
import {
  closeAbandoned,
  type HoldWaiters,
  type TurnReleases,
  waitForVerdict,
} from "./held-verdict.js";
import { takeAllowOnce } from "./allow-once.js";
import type { AgentIdentityResolver } from "./ext-authz-gate.js";
import {
  type EgressAttendance,
  type OwnerCardReach,
  routeHold,
} from "./hold-route.js";

/* UNIT_BOUNDARY_DESCRIPTION: what the web search rules say of an agent's next search. A sub-agent is held to its own rule and its parent's: a deny of either refuses, only an allow of both lets it run unasked, and `parentAgentId` names the parent the owner must allow the search for too. */
export type WebSearchStanding =
  | { readonly kind: "allow" }
  | { readonly kind: "deny"; readonly by: "agent" | "parent" }
  | { readonly kind: "ask"; readonly parentAgentId: string | null };

export interface WebSearchRules {
  standingOf(agentId: string): Promise<WebSearchStanding>;
}

// UNIT_BOUNDARY_DESCRIPTION: whether the Session a search names was started by a schedule. The name is the Model Router's stamp or the platform MCP entry's session ref, both written in the machine, so it can only move a search from a hold to a refusal, never let one through.
export interface ScheduledSessions {
  isScheduled(agentId: string, sessionId: string): Promise<boolean>;
}

// UNIT_BOUNDARY_DESCRIPTION: what looks at the query of a web search for personal data and secrets before the search may leave. It gets the whole query and answers with the places it found, as offsets in that query. The platform's own patterns are one inspector; a classifier can be another. An inspector that fails rejects, and the search is then refused, never run unchecked.
export interface QueryInspector {
  inspect(query: string): Promise<readonly SensitiveSpan[]>;
}

export type EgressIdentity = NonNullable<
  Awaited<ReturnType<AgentIdentityResolver["resolve"]>>
>;

export interface WebSearchHoldDeps {
  repo: ApprovalsRepository;
  bus: RedisBus;
  attendance: EgressAttendance;
  cardReach: OwnerCardReach;
  waiters?: HoldWaiters;
  releases?: TurnReleases;
  rules: WebSearchRules;
  sessions: ScheduledSessions;
  inspector: QueryInspector;
  holdSeconds: number;
  allowOnceOutlivesClient?: (ownerSub: string) => Promise<boolean>;
  /* UNIT_BOUNDARY_DESCRIPTION: whether the Agent is a Restricted Agent. An answer to its held search is for the search that waited when it was given: a search sent again never takes an earlier answer, and the approval of a search whose client stopped waiting is closed at once. A platform search is left out, since its tool call stops waiting on purpose and asks again. */
  isRestricted?: (agentId: string) => Promise<boolean>;
}

export interface WebSearchHoldLog {
  (
    level: "info" | "warn",
    fields: {
      decision: "allow" | "deny" | "hold" | "expired";
      reason?: string;
      correlationId?: string;
      detail?: Record<string, unknown>;
    },
  ): void;
}

export interface WebSearchHoldInput {
  agentId: string;
  identity: EgressIdentity;
  query: string | null;
  wholeQuery: string | null;
  key: string;
  via: string | undefined;
  sessionId: string | null | undefined;
  signal?: AbortSignal;
  platform?: { waitMs: number };
  stillHeld?: () => Promise<boolean>;
  log: WebSearchHoldLog;
}

export type WebSearchHoldOutcome =
  | { readonly kind: "allow"; readonly released: boolean }
  | {
      readonly kind: "refuse";
      readonly reason: WebSearchRefusalReason;
      readonly flagged?: readonly SensitiveDataKind[];
    }
  | { readonly kind: "waiting" };

const ALLOW: WebSearchHoldOutcome = { kind: "allow", released: false };
const RELEASED: WebSearchHoldOutcome = { kind: "allow", released: true };

function refuse(reason: WebSearchRefusalReason): WebSearchHoldOutcome {
  return { kind: "refuse", reason };
}

function refuseFlagged(flagged: FlaggedQuery): WebSearchHoldOutcome {
  return { kind: "refuse", reason: "sensitive", flagged: flagged.kinds };
}

/* UNIT_BOUNDARY_DESCRIPTION: whether a search the owner just allowed lies beyond the agent's parent: its rule stopped allowing the search while this one waited, and the answer was not for the parent. */
function beyondParent(now: WebSearchStanding, answeredFor: string | null) {
  return now.kind === "deny"
    ? now.by === "parent"
    : now.kind === "ask" &&
        now.parentAgentId !== null &&
        now.parentAgentId !== answeredFor;
}

// UNIT_BOUNDARY_DESCRIPTION: the decision about one web search of an agent with web search control on, shared by the gateway's check of a Messages call and by the platform's own search tool. The agent's web search rule answers first, with one exception: a query that the inspector flags as holding personal data or a secret is never allowed by the rule, and goes on to the approve once and the hold below, whose approval records what was found; a deny rule still refuses it, and a query the inspector could not check, or one too long to check, is refused. When a sub-agent's parent does not allow the search either, the approval names the parent, the owner answers for both, and an answer for the sub-agent alone does not count for it. A search that names a Connection the Agent holds no grant of is refused, before it uses up an approve once and again before it spends one, since an approve once sends only a request that still holds the Connection; an approve once given earlier for the same search is used up; otherwise the shared hold decision refuses the search at once (a channel turn nobody attends, a released Slack turn, a scheduled run whose owner cannot get cards) or holds it as a web search approval, which a search with the same key joins. The wait ends with the owner's verdict or the approval's expiry. A platform search (`platform`) cannot wait that long, because its tool call must end before the request times out: its wait stops after `waitMs` with "waiting", the approval stays open for the rest of its hold window, and an approve once given in that time is used by the next call with the same query, for every owner. A deny once given in that time is read by the next call in the same way, so the owner is not asked again for a search they just denied. One approve once lets one search run: of two calls that waited on the same approval, only the one that spends the answer runs, and the other is answered "waiting" when it is a platform search and its next call asks again, or refused as a failed search that says it did not get the answer when it is a Messages search. A platform search that joins an approval sends no second in-session prompt, while a Messages search does send its prompt again. "waiting" is also the answer when the client that sent the search went away.
export async function holdWebSearch(
  deps: WebSearchHoldDeps,
  input: WebSearchHoldInput,
): Promise<WebSearchHoldOutcome> {
  const { identity, query, key } = input;
  const queryKnown = query !== null;

  const standing = await deps.rules.standingOf(identity.agentId);
  if (standing.kind === "deny") {
    input.log("warn", {
      decision: "deny",
      detail: { basis: "rule", by: standing.by, queryKnown },
    });
    return refuse(standing.by === "parent" ? "parent" : "rule");
  }
  const parentAgentId = standing.kind === "ask" ? standing.parentAgentId : null;
  if ((input.wholeQuery?.length ?? 0) > MAX_CHECKED_QUERY_LENGTH) {
    input.log("warn", {
      decision: "deny",
      reason: "query-too-long",
      detail: { queryKnown },
    });
    return refuse("too-long");
  }
  const spans =
    input.wholeQuery === null
      ? []
      : await deps.inspector.inspect(input.wholeQuery).catch(() => null);
  if (spans === null) {
    input.log("warn", {
      decision: "deny",
      reason: "query-unchecked",
      detail: { queryKnown },
    });
    return refuse("unchecked");
  }
  const flagged = flaggedQueryOf(spans, query?.length ?? 0);
  const log: WebSearchHoldLog = flagged
    ? (level, fields) => {
        input.log(level, {
          ...fields,
          detail: { ...fields.detail, flagged: flagged.kinds },
        });
      }
    : input.log;
  if (standing.kind === "allow" && !flagged) {
    log("info", { decision: "allow", detail: { basis: "rule", queryKnown } });
    return ALLOW;
  }

  const attendee = identity.agentId;
  const holdMs = deps.holdSeconds * 1000;
  if (input.stillHeld && !(await input.stillHeld())) {
    log("warn", {
      decision: "deny",
      reason: "connection-unheld",
      detail: { basis: "hold", queryKnown },
    });
    return refuse("unheld");
  }
  const answeredWhileWaiting =
    !input.platform &&
    deps.isRestricted !== undefined &&
    (await deps.isRestricted(identity.agentId).catch(() => true));
  const usedOnce = answeredWhileWaiting
    ? null
    : await takeAllowOnce(deps, {
        agentId: identity.agentId,
        ownerSub: identity.ownerSub,
        shape: { type: "web_search", key, parentAgentId },
        ...(input.platform ? { untilExpiry: true } : {}),
      });
  if (usedOnce) {
    log("info", {
      decision: "allow",
      reason: "allow-once-used",
      correlationId: usedOnce,
      detail: { basis: "hold", queryKnown, parent: parentAgentId },
    });
    return RELEASED;
  }

  if (input.platform) {
    const deniedOnce = await deps.repo.consumeDenyOnce({
      agentId: identity.agentId,
      key,
    });
    if (deniedOnce) {
      log("warn", {
        decision: "deny",
        reason: "deny-once-read",
        correlationId: deniedOnce,
        detail: { basis: "hold", queryKnown },
      });
      return refuse("denied");
    }
  }

  const sessionId = input.sessionId;
  const decidedAt = Date.now();
  const routed = await routeHold(deps, {
    attendee,
    ownerSub: identity.ownerSub,
    ...(sessionId
      ? {
          scheduledWebSearch: () =>
            deps.sessions.isScheduled(input.agentId, sessionId),
        }
      : {}),
  });
  const routeDetail = {
    route: routed.route,
    decidedBy: routed.basis,
    addressed: routed.addressedTurnOpen,
    parent: parentAgentId,
  };

  const existing = await deps.repo.findActivePendingWebSearch({
    agentId: identity.agentId,
    key,
    parentAgentId,
  });
  const pendingId = existing?.id ?? randomUUID();
  let expiresAt = existing?.expiresAt ?? new Date(Date.now() + holdMs);
  if (!existing) {
    await deps.repo.insertPending({
      id: pendingId,
      type: "web_search",
      agentId: identity.agentId,
      ownerSub: identity.ownerSub,
      sessionId: null,
      payload: {
        kind: "web_search",
        query,
        key,
        ...(input.platform ? { platform: true as const } : {}),
        ...(flagged ? { flagged } : {}),
        ...(input.via ? { viaAgentId: input.via } : {}),
        ...(identity.environment
          ? { viaEnvironment: identity.environment }
          : {}),
        ...(parentAgentId === null ? {} : { parentAgentId }),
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
      log("info", {
        decision: "hold",
        reason: "route-raised",
        correlationId: pendingId,
        detail: { expiresAt: raisedUntil.toISOString(), queryKnown },
      });
    }
  } else if (
    routed.verdict === "hold" &&
    existing.payload.kind === "web_search" &&
    existing.payload.refusedIn
  ) {
    await deps.repo.clearRefusal(pendingId);
  }

  if (routed.verdict === "refuse") {
    log("warn", {
      decision: "deny",
      reason: routed.basis,
      correlationId: pendingId,
      detail: { basis: "unattended", queryKnown, ...routeDetail },
    });
    if (routed.basis === "released-turn") return refuse("released");
    return flagged ? refuseFlagged(flagged) : refuse("unattended");
  }

  if (!input.platform || !existing)
    void deps.bus.publish(
      injectChannelOf(identity.agentId),
      buildWebSearchSynthFrame({
        approvalId: pendingId,
        query,
        flagged: flagged?.kinds ?? null,
        parentAgentId,
      }),
    );
  log("warn", {
    decision: "hold",
    correlationId: pendingId,
    detail: { joined: existing !== null, queryKnown, ...routeDetail },
  });

  const waitCap = new AbortController();
  const capTimer = input.platform
    ? setTimeout(() => {
        waitCap.abort();
      }, input.platform.waitMs)
    : undefined;
  const signals = [input.signal, waitCap.signal].filter(
    (signal): signal is AbortSignal => signal !== undefined,
  );
  const settled = await waitForVerdict(deps, pendingId, {
    signal: AbortSignal.any(signals),
    expiresAt,
    ...(routed.route === "turn"
      ? {
          release: {
            agentId: attendee,
            sessionId: input.sessionId,
            decidedAt,
          },
        }
      : {}),
    tracked: {
      agentId: identity.agentId,
      ownerSub: identity.ownerSub,
      route: routed.route,
    },
  }).finally(() => {
    clearTimeout(capTimer);
  });
  if (settled.reason === "hold-expired" && settled.flipped) {
    emit({
      type: EventType.ApprovalResolved,
      approvalId: pendingId,
      agentId: identity.agentId,
      ownerSub: identity.ownerSub,
      resolution: "expired",
      ownerRoute: routed.route,
    });
  }
  if (settled.reason === "hold-abandoned") {
    const capped = waitCap.signal.aborted && input.signal?.aborted !== true;
    log(capped ? "info" : "warn", {
      decision: capped ? "hold" : "deny",
      reason: capped ? "wait-capped" : settled.reason,
      correlationId: pendingId,
      detail: { basis: "hold", queryKnown, ...routeDetail },
    });
    if (answeredWhileWaiting)
      await closeAbandoned(deps, pendingId, {
        agentId: identity.agentId,
        ownerSub: identity.ownerSub,
        route: routed.route,
      });
    return { kind: "waiting" };
  }
  if (
    settled.verdict === "allow" &&
    beyondParent(await deps.rules.standingOf(identity.agentId), parentAgentId)
  ) {
    log("warn", {
      decision: "deny",
      reason: "parent-not-asked",
      correlationId: pendingId,
      detail: { basis: "hold", queryKnown, ...routeDetail },
    });
    return refuse("parent");
  }
  const expired = settled.reason === "hold-expired";
  const singleUse = settled.verdict === "allow" && settled.singleUse;
  const unheld =
    singleUse && input.stillHeld ? !(await input.stillHeld()) : false;
  const spent =
    singleUse && !unheld
      ? await deps.repo
          .consumeAllowOnce({ id: pendingId })
          .catch(() => undefined)
      : undefined;
  const lost = singleUse && !unheld && spent == null;
  log(settled.verdict === "deny" || lost || unheld ? "warn" : "info", {
    decision: expired ? "expired" : lost || unheld ? "deny" : settled.verdict,
    reason: unheld
      ? "connection-unheld"
      : !lost
        ? settled.reason
        : spent === undefined
          ? "allow-once-unreadable"
          : "allow-once-taken",
    correlationId: pendingId,
    detail: { basis: "hold", queryKnown, ...routeDetail },
  });
  if (settled.verdict === "allow")
    return unheld
      ? refuse("unheld")
      : lost
        ? input.platform
          ? { kind: "waiting" }
          : refuse("used-up")
        : RELEASED;
  if (input.platform && settled.reason === "hold-resolved")
    await deps.repo
      .consumeDenyOnce({ agentId: identity.agentId, key })
      .catch(() => null);
  if (settled.reason === "hold-released") return refuse("released");
  return refuse(expired ? "expired" : "denied");
}
