import type { RefuseUndecidable } from "../../core/escalation.js";
import {
  createChildEgressRequests,
  type ChildEgressRequests,
} from "./services/child-egress-requests.js";
import {
  createChildEgressRelease,
  type ChildEgressRelease,
} from "./services/child-egress-release.js";
import type { Db } from "db";
import type {
  ApprovalsService,
  PromotionRule,
  SessionCategory,
  SpendLimitPayload,
  ToolApprovalReports,
} from "api-server-api";
import {
  createApprovalsRepository,
  deletePendingSpendQuestions,
} from "./infrastructure/approvals-repository.js";
import { emit, EventType } from "../../events.js";
import {
  createApprovalsService,
  type ApprovedPostSender,
  type ChildEgressAnswered,
  type EgressRuleWriter,
  type WebSearchRuleWriter,
  type WrapperFrameSender,
} from "./services/approvals-service.js";
import {
  createWebSearchGate,
  type ScheduledSessions,
  type WebSearchControl,
  type WebSearchRules,
} from "./services/web-search-gate.js";
import { createPatternQueryInspector } from "./services/query-inspector.js";
import type { QueryInspector } from "./services/web-search-hold.js";
import {
  createApprovalsRelayService,
  type ApprovalsRelayService,
} from "./services/approvals-relay-service.js";
import {
  createExtAuthzGate,
  type EgressAttendance,
  type OwnerCardReach,
  type EgressRuleMatcher,
  type ProviderScopes,
  type ExtAuthzDecision,
  type ExtAuthzGate,
  type AgentIdentityResolver,
  type WaitingRuleSpeaksFor,
} from "./services/ext-authz-gate.js";
import {
  createToolAccessGate,
  type ToolAccessConnections,
} from "./services/tool-access-gate.js";
import type { ToolCallLabels } from "./services/tool-call-hold.js";
import {
  createSpendLimitQuestions,
  type SpendLimitQuestions,
} from "./services/spend-limit-questions.js";
import type { SpendCheck } from "../spend/index.js";
import {
  createDeliverySweeper,
  type DeliverySweeper,
} from "./services/delivery-sweeper.js";
import { startWakeHeldCallsSaga } from "./sagas/wake-held-calls.js";
export { startChildEgressAnsweredSaga } from "./sagas/child-egress-answered.js";
import { createToolApprovalReports } from "./services/tool-approval-reports.js";
import {
  createEgressProposals,
  type EgressProposals,
} from "./services/egress-proposals.js";
import {
  createOutsidePostRequests,
  OUTSIDE_POST_APPROVAL_WINDOW_SECONDS,
  type OutsidePostRequests,
} from "./services/outside-post-requests.js";
import type { Subscription } from "rxjs";
import type { RedisBus } from "../../core/redis-bus.js";
import type { Redis } from "ioredis";
import { createHoldWaiters } from "./infrastructure/hold-waiters.js";
import {
  createPlatformSearchHold,
  type PlatformSearchHold,
} from "./services/platform-search-hold.js";
import { createTurnReleases } from "./infrastructure/turn-releases.js";
import { releaseTurnWaits } from "./services/held-verdict.js";
import {
  createOwnerRequestPorts,
  type OwnerRequestPorts,
} from "./services/owner-request-ports.js";
import {
  createHeldPrompts,
  type HeldPrompts,
} from "./services/held-prompts.js";

interface ComposeApprovalsServiceDeps {
  db: Db;
  refuseUndecidable: RefuseUndecidable;
  ownerSub: string;
  actor: string;
  actorEmail: string | null;
  agentBinding: readonly string[] | "*";
  via?: { surface: "slack"; slackUserId: string; teamId: string };
  isAgentOwnedBy(agentId: string, ownerSub: string): Promise<boolean>;
  egressRuleWriter: EgressRuleWriter;
  webSearchRuleWriter: WebSearchRuleWriter;
  wrapperFrameSender: WrapperFrameSender;
  childEgressSwitch?: {
    turnOnForRootOf(driverId: string, decidedBy: string): Promise<void>;
  };
  childEgressAnswered?: ChildEgressAnswered;
  approvedPostSender?: ApprovedPostSender;
}

export function composeApprovalsService(deps: ComposeApprovalsServiceDeps): {
  service: ApprovalsService;
} {
  const repo = createApprovalsRepository(deps.db);
  const service = createApprovalsService({
    repo,
    refuseUndecidable: deps.refuseUndecidable,
    egressRuleWriter: deps.egressRuleWriter,
    webSearchRuleWriter: deps.webSearchRuleWriter,
    wrapperFrameSender: deps.wrapperFrameSender,
    isAgentOwnedBy: deps.isAgentOwnedBy,
    ownerSub: deps.ownerSub,
    ...(deps.via ? { via: deps.via } : {}),
    actor: deps.actor,
    actorEmail: deps.actorEmail,
    agentBinding: deps.agentBinding,
    childEgressSwitch: deps.childEgressSwitch,
    childEgressAnswered: deps.childEgressAnswered,
    ...(deps.approvedPostSender
      ? { approvedPostSender: deps.approvedPostSender }
      : {}),
  });
  return { service };
}

interface ComposeApprovalsSystemDeps {
  db: Db;
  bus: RedisBus;
  identityResolver: AgentIdentityResolver;
  ruleMatcher: EgressRuleMatcher;
  providerScopes: ProviderScopes;
  toolAccessConnections: ToolAccessConnections;
  toolCallLabels: ToolCallLabels;
  attendance: EgressAttendance;
  cardReach: OwnerCardReach;
  redis: Redis;
  spend: SpendCheck;
  webSearch: {
    control: WebSearchControl;
    rules: WebSearchRules;
    sessions: ScheduledSessions;
    platformSearch: boolean;
    /* UNIT_BOUNDARY_DESCRIPTION: what checks a search's query for personal data and secrets. Left out, the platform's own patterns do. */
    inspector?: QueryInspector;
  };
  wrapperFrameSender: WrapperFrameSender;
  holdSeconds: number;
  /* UNIT_BOUNDARY_DESCRIPTION: whether an owner's approve once outlives the client that asked, for a hold window after the answer: so for an owner with owner requests in Slack on; false keeps the rule from before that feature. */
  allowOnceOutlivesClient: (ownerSub: string) => Promise<boolean>;
  platformAllowedAuthorities: readonly string[];
  waitingRuleSpeaksFor: WaitingRuleSpeaksFor;
  promotionRulesOf: (
    agentId: string,
  ) => Promise<readonly (PromotionRule & { id: string })[]>;
  spawnDeadlineOf?: (agentId: string) => Promise<Date | null>;
  sessionCategoryOf?: (
    agentId: string,
    sessionId: string,
  ) => Promise<SessionCategory | null>;
}

export { turnReleaseChannelOf } from "./services/held-verdict.js";
export type { OwnerRequestPorts } from "./services/owner-request-ports.js";
export type { GatewayBody } from "./domain/check-body.js";
export type {
  HeldPromptOutcome,
  HeldPromptRequest,
  HeldPrompts,
} from "./services/held-prompts.js";

export function composeApprovalsSystem(deps: ComposeApprovalsSystemDeps): {
  relay: ApprovalsRelayService;
  gate: ExtAuthzGate;
  sweeper: DeliverySweeper;
  wakeSaga: Subscription;
  ownerRequests: OwnerRequestPorts;
  heldPrompts: HeldPrompts;
  platformSearchHold: PlatformSearchHold;
} {
  const repo = createApprovalsRepository(deps.db);
  const waiters = createHoldWaiters(deps.redis);
  const releases = createTurnReleases(deps.redis, deps.holdSeconds * 1000);
  const wakeSaga = startWakeHeldCallsSaga(deps.bus);
  const relay = createApprovalsRelayService({ repo, bus: deps.bus });
  const webSearchHold = {
    repo,
    bus: deps.bus,
    attendance: deps.attendance,
    cardReach: deps.cardReach,
    waiters,
    releases,
    rules: deps.webSearch.rules,
    sessions: deps.webSearch.sessions,
    inspector: deps.webSearch.inspector ?? createPatternQueryInspector(),
    holdSeconds: deps.holdSeconds,
    allowOnceOutlivesClient: deps.allowOnceOutlivesClient,
  };
  const gate = createExtAuthzGate({
    repo,
    bus: deps.bus,
    identityResolver: deps.identityResolver,
    ruleMatcher: deps.ruleMatcher,
    providerScopes: deps.providerScopes,
    attendance: deps.attendance,
    cardReach: deps.cardReach,
    waiters,
    releases,
    spend: deps.spend,
    questions: createSpendLimitQuestions({ repo }),
    webSearch: createWebSearchGate({
      ...webSearchHold,
      control: deps.webSearch.control,
      platformSearch: deps.webSearch.platformSearch,
    }),
    toolAccess: createToolAccessGate({
      connections: deps.toolAccessConnections,
    }),
    toolCallLabels: deps.toolCallLabels,
    holdSeconds: deps.holdSeconds,
    allowOnceOutlivesClient: deps.allowOnceOutlivesClient,
    platformAllowedAuthorities: deps.platformAllowedAuthorities,
    waitingRuleSpeaksFor: deps.waitingRuleSpeaksFor,
  });
  const sweeper = createDeliverySweeper({
    repo,
    wrapperFrameSender: deps.wrapperFrameSender,
    staleMs: 30_000,
    batchSize: 50,
  });
  const ownerRequests = createOwnerRequestPorts({
    repo,
    waiters,
    releaseTurnWaits: (agentId, release) =>
      releaseTurnWaits({ bus: deps.bus, releases }, agentId, release),
    promotionRulesOf: deps.promotionRulesOf,
    ...(deps.spawnDeadlineOf ? { spawnDeadlineOf: deps.spawnDeadlineOf } : {}),
    ...(deps.sessionCategoryOf
      ? { sessionCategoryOf: deps.sessionCategoryOf }
      : {}),
  });
  const heldPrompts = createHeldPrompts({
    relay,
    repo,
    bus: deps.bus,
    releases,
    holdSeconds: deps.holdSeconds,
  });
  return {
    relay,
    gate,
    sweeper,
    wakeSaga,
    ownerRequests,
    heldPrompts,
    platformSearchHold: createPlatformSearchHold(webSearchHold),
  };
}

export function composeToolApprovalReports(
  relay: ApprovalsRelayService,
  ownerSub: string,
): ToolApprovalReports {
  return createToolApprovalReports({ relay, ownerSub });
}

export function createApprovalsCleanupHook(
  db: Db,
): (agentId: string) => Promise<void> {
  const repo = createApprovalsRepository(db);
  return (agentId) => repo.deleteForAgent(agentId);
}

export function composeSpendLimitQuestions(db: Db): SpendLimitQuestions {
  return createSpendLimitQuestions({ repo: createApprovalsRepository(db) });
}

export function createSpendQuestionStore(db: Db): {
  read(approvalId: string): Promise<SpendLimitPayload | null>;
  closePending(input: { ownerSub: string; limitId: string }): Promise<void>;
} {
  const repo = createApprovalsRepository(db);
  return {
    async read(approvalId) {
      const row = await repo.getPending(approvalId);
      return row?.payload.kind === "spend_limit" ? row.payload : null;
    },
    async closePending({ ownerSub, limitId }) {
      const closed = await deletePendingSpendQuestions(db, ownerSub, limitId);
      for (const { id, agentId } of closed) {
        emit({
          type: EventType.ApprovalResolved,
          approvalId: id,
          agentId,
          ownerSub,
          resolution: "superseded",
        });
      }
    },
  };
}

export function composeOutsidePostRequests(deps: {
  db: Db;
  agentId: string;
  ownerSub: string;
}): OutsidePostRequests {
  return createOutsidePostRequests({
    repo: createApprovalsRepository(deps.db),
    agentId: deps.agentId,
    ownerSub: deps.ownerSub,
    windowSeconds: OUTSIDE_POST_APPROVAL_WINDOW_SECONDS,
  });
}

export function composeEgressProposals(deps: {
  db: Db;
  ruleMatcher: EgressRuleMatcher;
  agentId: string;
  ownerSub: string;
}): EgressProposals {
  return createEgressProposals({
    repo: createApprovalsRepository(deps.db),
    ruleMatcher: deps.ruleMatcher,
    agentId: deps.agentId,
    ownerSub: deps.ownerSub,
  });
}

export function composeChildEgressRelease(deps: {
  db: Db;
  writer: EgressRuleWriter;
  rootOf: (agentId: string) => Promise<string | null>;
  answered?: ChildEgressAnswered;
}): ChildEgressRelease {
  return createChildEgressRelease({
    repo: createApprovalsRepository(deps.db),
    writer: deps.writer,
    rootOf: deps.rootOf,
    ...(deps.answered && { answered: deps.answered }),
  });
}

// UNIT_BOUNDARY_DESCRIPTION: the requests a child's rules wait on with its owner, each with its host and request id, for a launch or an update to name them to the driver.
export function childEgressWaiting(
  db: Db,
): (childId: string) => Promise<{ host: string; id: string }[]> {
  const repo = createApprovalsRepository(db);
  return async (childId) =>
    (await repo.listPendingChildEgressRequests(childId)).flatMap((row) =>
      row.payload.kind === "egress_proposal"
        ? [{ host: row.payload.host, id: row.id }]
        : [],
    );
}

// UNIT_BOUNDARY_DESCRIPTION: which of the agents named have a rule their driver set that waits for the owner.
export function childEgressWaitingAmong(
  db: Db,
): (agentIds: readonly string[]) => Promise<Set<string>> {
  const repo = createApprovalsRepository(db);
  return async (agentIds) =>
    new Set(await repo.listAgentsWithPendingChildEgressRequests(agentIds));
}

export function composeChildEgressRequests(deps: {
  db: Db;
  ownerOf: (agentId: string) => Promise<string | null>;
  nameOf: (agentId: string) => Promise<string | null>;
  isEnvironment: (agentId: string) => Promise<boolean>;
}): ChildEgressRequests {
  return createChildEgressRequests({
    repo: createApprovalsRepository(deps.db),
    ownerOf: deps.ownerOf,
    nameOf: deps.nameOf,
    isEnvironment: deps.isEnvironment,
  });
}

export function listPendingApprovalAgentIds(db: Db): Promise<string[]> {
  return createApprovalsRepository(db).listDistinctAgentIds();
}

export type {
  ChildEgressRequests,
  EgressProposals,
  ApprovalsRelayService,
  ExtAuthzDecision,
  WebSearchRuleWriter,
  ExtAuthzGate,
  SpendLimitQuestions,
  WrapperFrameSender,
};
