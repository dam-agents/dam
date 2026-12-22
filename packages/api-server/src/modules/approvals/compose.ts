import type { Db } from "db";
import type {
  ApprovalsService,
  EgressProposalsService,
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
  type PlatformItself,
} from "./services/ext-authz-gate.js";
import { createWithinParentGate } from "./services/within-parent-gate.js";
import { createCredentialBindingGate } from "./services/credential-binding-gate.js";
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
import {
  createRestrictedModelGate,
  type RestrictedModelPorts,
} from "./services/restricted-model-gate.js";

interface ComposeApprovalsServiceDeps {
  db: Db;
  ownerSub: string;
  actor: string;
  actorEmail: string | null;
  agentBinding: readonly string[] | "*";
  wholeAccount?: boolean;
  via?: { surface: "slack"; slackUserId: string; teamId: string };
  isAgentOwnedBy(agentId: string, ownerSub: string): Promise<boolean>;
  egressRuleWriter: EgressRuleWriter;
  webSearchRuleWriter: WebSearchRuleWriter;
  wrapperFrameSender: WrapperFrameSender;
  approvedPostSender?: ApprovedPostSender;
}

export function composeApprovalsService(deps: ComposeApprovalsServiceDeps): {
  service: ApprovalsService;
} {
  const repo = createApprovalsRepository(deps.db);
  const service = createApprovalsService({
    repo,
    egressRuleWriter: deps.egressRuleWriter,
    webSearchRuleWriter: deps.webSearchRuleWriter,
    wrapperFrameSender: deps.wrapperFrameSender,
    isAgentOwnedBy: deps.isAgentOwnedBy,
    ownerSub: deps.ownerSub,
    ...(deps.via ? { via: deps.via } : {}),
    actor: deps.actor,
    actorEmail: deps.actorEmail,
    agentBinding: deps.agentBinding,
    ...(deps.wholeAccount === undefined
      ? {}
      : { wholeAccount: deps.wholeAccount }),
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
  restrictedModels: RestrictedModelPorts;
  wrapperFrameSender: WrapperFrameSender;
  holdSeconds: number;
  /* UNIT_BOUNDARY_DESCRIPTION: whether an owner's approve once outlives the client that asked, for a hold window after the answer: so for an owner with owner requests in Slack on; false keeps the rule from before that feature. */
  allowOnceOutlivesClient: (ownerSub: string) => Promise<boolean>;
  platformAllowedAuthorities: readonly string[];
  /* UNIT_BOUNDARY_DESCRIPTION: the stored parent of a sub-agent, an App included, whose network rules bound every request of the sub-agent; null for every other Agent. */
  parentOf: (agentId: string) => Promise<string | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: the key of the credential each grant of an Agent names, by Connection, read through the held grants; null names the Connection's own Secret. Every credential the gateway injects must be the one named here. */
  heldKeysOf: (agentId: string) => Promise<ReadonlyMap<string, string | null>>;
  platformItself?: PlatformItself;
  promotionRulesOf: (
    agentId: string,
  ) => Promise<readonly (PromotionRule & { id: string })[]>;
  /* UNIT_BOUNDARY_DESCRIPTION: the access decision on the permission that opens an Agent's network, for a request's owner. A view of a request carries its answer, so a channel offers a remembered allowance only to an owner who holds it. */
  opensNetwork?: (ownerSub: string, agentId: string) => Promise<boolean>;
  /* UNIT_BOUNDARY_DESCRIPTION: whether an Agent is a Restricted Agent, for the hold of its web searches. */
  isRestricted?: (agentId: string) => Promise<boolean>;
  sessionCategoryOf?: (
    agentId: string,
    sessionId: string,
  ) => Promise<SessionCategory | null>;
}

export { turnReleaseChannelOf } from "./services/held-verdict.js";
export type {
  InHouseCheck,
  RestrictedModelPorts,
  RestrictedProviderConnection,
} from "./services/restricted-model-gate.js";
export type { OwnerRequestPorts } from "./services/owner-request-ports.js";
export type { GatewayBody } from "./domain/check-body.js";
export type { InjectedCredential } from "./services/ext-authz-gate.js";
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
    ...(deps.isRestricted ? { isRestricted: deps.isRestricted } : {}),
  };
  const gate = createCredentialBindingGate({
    heldKeysOf: deps.heldKeysOf,
    parentOf: deps.parentOf,
    gate: createWithinParentGate({
      parentOf: deps.parentOf,
      ruleMatcher: deps.ruleMatcher,
      providerScopes: deps.providerScopes,
      rulesOf: deps.promotionRulesOf,
      platformAllowedAuthorities: deps.platformAllowedAuthorities,
      gate: createExtAuthzGate({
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
        restrictedModels: createRestrictedModelGate(deps.restrictedModels),
        toolAccess: createToolAccessGate({
          connections: deps.toolAccessConnections,
        }),
        toolCallLabels: deps.toolCallLabels,
        holdSeconds: deps.holdSeconds,
        allowOnceOutlivesClient: deps.allowOnceOutlivesClient,
        platformAllowedAuthorities: deps.platformAllowedAuthorities,
        ...(deps.platformItself ? { platformItself: deps.platformItself } : {}),
      }),
    }),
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
    ...(deps.opensNetwork ? { opensNetwork: deps.opensNetwork } : {}),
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
  isRestricted?: (agentId: string) => Promise<boolean>;
}): EgressProposals {
  return createEgressProposals({
    repo: createApprovalsRepository(deps.db),
    ruleMatcher: deps.ruleMatcher,
    agentId: deps.agentId,
    ownerSub: deps.ownerSub,
    ...(deps.isRestricted ? { isRestricted: deps.isRestricted } : {}),
  });
}

/* UNIT_BOUNDARY_DESCRIPTION: the network rules proposed through the API for the owner's Agents, each for the one Agent the call names, after the enforcement point decided the call on that Agent. A proposal is an approval only the owner answers. */
export function composeEgressProposalsForOwner(deps: {
  db: Db;
  ruleMatcher: EgressRuleMatcher;
  ownerSub: string;
  isRestricted?: (agentId: string) => Promise<boolean>;
}): EgressProposalsService {
  const forAgent = (agentId: string) =>
    composeEgressProposals({ ...deps, agentId });
  return {
    propose: (agentId, input) => forAgent(agentId).propose(input),
    status: (agentId, id) => forAgent(agentId).status(id),
  };
}

export function listPendingApprovalAgentIds(db: Db): Promise<string[]> {
  return createApprovalsRepository(db).listDistinctAgentIds();
}

export type {
  EgressProposals,
  ApprovalsRelayService,
  ExtAuthzDecision,
  WebSearchRuleWriter,
  ExtAuthzGate,
  SpendLimitQuestions,
  WrapperFrameSender,
};
