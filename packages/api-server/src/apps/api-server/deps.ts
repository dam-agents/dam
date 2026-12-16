import type { CompanyRulesReader, FeaturedKitAddress } from "api-server-api";
import type { RestrictedEgress } from "../../modules/egress-rules/compose.js";
import type { SessionMessages } from "../../modules/runtime-delivery/index.js";
import type { CompanyPolicyForOperator } from "../../modules/company-policy/index.js";
import type { AgentPolicyForUser } from "../../modules/agent-policy/index.js";
import type { ActingFor } from "../../modules/tool-policy/domain/acting-for.js";
import type { AgentAccess } from "../../modules/agent-keys/index.js";
import type { CoreV1Api } from "@kubernetes/client-node";
import type { EnvironmentGate } from "../../modules/environments/index.js";
import type { EnvironmentsServiceImpl } from "../../modules/environments/index.js";
import type { Hono, MiddlewareHandler } from "hono";
import type { Db } from "db";
import type { XactTxLock } from "../../core/xact-lock.js";
import type { SubPseudonymizer } from "../../core/sub-pseudonymizer.js";
import type { SatellitesComposition } from "../../modules/satellites/index.js";
import type {
  E2eService,
  HarnessCatalog,
  LiveEventsService,
  ProviderStatusService,
  TermsService,
} from "api-server-api";
import type {
  FirePair,
  RunBoundary,
} from "../../modules/harness-config/index.js";
import type { RedisBus } from "../../core/redis-bus.js";
import type { OwnerActivity } from "../../core/owner-activity.js";
import type { SpendHoldGate, SpendSystem } from "../../modules/spend/index.js";
import type { UserBudgetsForOperator } from "../../modules/budgets/index.js";
import type { OutageAlertNotices } from "../../modules/outage-alerts/index.js";
import type { TtlStore } from "../../core/ttl-store.js";
import type { MeshSelfcheck } from "../../core/mesh-selfcheck.js";
import type {
  AgentCleanupHook,
  AgentsRepository,
  ContributionsProgressPort,
  PresetSeeder,
} from "../../modules/agents/index.js";
import type { K8sClient } from "../../modules/agents/infrastructure/k8s.js";
import type { OnboardingChecklistRepository } from "../../modules/starter-kits/index.js";
import type { AgentStateCache } from "../../modules/agents/infrastructure/agent-state-cache.js";
import type { KeycloakUserDirectory } from "../../modules/agents/infrastructure/keycloak-user-directory.js";
import type { PublicAgentPageService } from "../../modules/agents/index.js";
import type { composeApiKeysModule } from "../../modules/api-keys/index.js";
import type { ArtifactService } from "../../modules/artifacts/services/artifact-service.js";
import type { ArtifactLibraryFor } from "../../modules/artifact-library/index.js";
import type {
  ApprovalsRelayService,
  WrapperFrameSender,
} from "../../modules/approvals/compose.js";
import type { ChannelManager } from "../../modules/channels/services/channel-manager.js";
import type { IdentityLinkService } from "../../modules/channels/services/identity-link-service.js";
import type { SlackDmBridgeService } from "../../modules/channels/services/slack-dm-bridge-service.js";
import type { SlackOAuthPending } from "../../modules/channels/infrastructure/slack.js";
import type { SlackLinkConfirm } from "../../modules/channels/infrastructure/slack-oauth.js";
import type {
  TelegramBindFlowStore,
  TelegramOAuthPending,
} from "../../modules/channels/infrastructure/telegram-flows.js";
import type { SlackBindFlowStore } from "../../modules/channels/infrastructure/slack-flows.js";
import type { SlackInstallPending } from "../../modules/channels/infrastructure/slack-install-routes.js";
import type { SlackInstallService } from "../../modules/channels/services/slack-install-service.js";
import type { ConnectionsBootCompose } from "../../modules/connections/compose.js";
import type {
  OutboxRepo,
  RuntimeMutator,
} from "../../modules/runtime-delivery/index.js";
import type { SchedulesBoot } from "../../modules/schedules/index.js";
import type { SecretStore } from "../../modules/secret-store/index.js";
import type { SkillSourceSeed } from "../../modules/skills/index.js";
import type {
  MetricsReader,
  TelemetryReader,
} from "../../modules/telemetry/index.js";
import type { TemplatesRepository } from "../../modules/templates/infrastructure/templates-repository.js";
import type {
  KitUpstream,
  LinkedKits,
  StarterKitsRepository,
} from "../../modules/starter-kits/index.js";
import type { IsAcceptedPort } from "../../modules/terms/index.js";
import type { Config } from "../../config.js";
import type { createAuth, SurfaceAttribution } from "./admission/auth.js";
import type { startJwksWarmup } from "./admission/jwks-warmup.js";
import type { SessionPresence } from "./agent-proxies/session-presence.js";

import type { ApiVariables } from "../../core/http-context.js";
import type { AddressSets } from "../../core/address-sets.js";
import type {
  LoginTestimonialsForOperator,
  PublicTestimonials,
  TestimonialPhotos,
} from "../../modules/login-testimonials/index.js";
import type { GettingStartedModule } from "../../modules/getting-started/index.js";
import type { SidebarOrderModule } from "../../modules/sidebar-order/index.js";
import type { SessionPinsModule } from "../../modules/session-pins/index.js";
export type { ApiVariables };

export interface ApiServerDeps {
  config: Config;
  meshSelfcheck: MeshSelfcheck;
  api: CoreV1Api;
  db: Db;
  /* UNIT_BOUNDARY_DESCRIPTION: one per-owner transaction around the first result, taken by its report and by every onboarding reset. */
  assistantFirstResultLock: XactTxLock;
  channelManager: ChannelManager;
  identityLinkService: IdentityLinkService;
  slackDm: SlackDmBridgeService;
  pendingSlackOAuthFlows: TtlStore<SlackOAuthPending>;
  pendingSlackLinkConfirms: TtlStore<SlackLinkConfirm>;
  pendingTelegramOAuthFlows: TtlStore<TelegramOAuthPending>;
  pendingSlackInstalls: TtlStore<SlackInstallPending>;
  slackInstalls: SlackInstallService;
  resolveSlackWorkspace: (
    slackChannelId: string,
  ) => Promise<
    | { kind: "resolved"; teamId: string }
    | { kind: "unknown" }
    | { kind: "unreachable" }
    | { kind: "none" }
  >;
  telegramBindFlows?: TelegramBindFlowStore;
  slackBindFlows: SlackBindFlowStore;
  seedSources: SkillSourceSeed[];
  redisBus: RedisBus;
  spendForOwner: SpendSystem["forOwner"];
  spendCeilingsForOperator: SpendSystem["ceilingsForOperator"];
  spendHold: SpendHoldGate;
  userBudgetsForOperator: UserBudgetsForOperator;
  loginTestimonials: {
    forOperator: LoginTestimonialsForOperator;
    readPublic: PublicTestimonials;
    photos: TestimonialPhotos;
  };
  companyPolicy: {
    forOperator: CompanyPolicyForOperator;
    forAgent: CompanyRulesReader;
  };
  agentPolicy: {
    forUser: AgentPolicyForUser;
  };
  /* UNIT_BOUNDARY_DESCRIPTION: tells the tool-access policy's sync that something its data holds changed outside the Connections module, such as an Agent's Sentry switch. */
  toolPolicyChanged: () => void;
  /* UNIT_BOUNDARY_DESCRIPTION: whether an Agent has Sentry on, its own switch or that of the Agent that launched it. */
  agentHasSentry: (agentId: string) => Promise<boolean>;
  providerStatus: ProviderStatusService;
  outageAlerts: OutageAlertNotices;
  approvalsRelay: ApprovalsRelayService;
  wrapperFrameSender: WrapperFrameSender;
  presetSeeder: PresetSeeder;
  // UNIT_BOUNDARY_DESCRIPTION: what follows the platform's Environments egress rule: the Agent's key.
  platformAccess: AgentAccess;
  trustedHosts: readonly string[];
  insideHosts: readonly string[];
  // UNIT_BOUNDARY_DESCRIPTION: what says an Agent is a Restricted Agent, for the rule a proposal is checked against and for its refusal.
  restrictedEgress: RestrictedEgress;
  agentCleanupHooks: readonly AgentCleanupHook[];
  environmentsFor: (owner: string) => EnvironmentsServiceImpl;
  secretStore: SecretStore;
  runtimeMutator: RuntimeMutator;
  outboxRepo: OutboxRepo;
  contributionsProgress: ContributionsProgressPort;
  onboardingChecklists: OnboardingChecklistRepository;
  getAgentCapabilities: (agentId: string) => Promise<unknown>;
  schedulesBoot: SchedulesBoot;
  mountTelemetryRoutes: (app: Hono<{ Variables: ApiVariables }>) => void;
  mountUsageRoutes: (app: Hono<{ Variables: ApiVariables }>) => void;
  mountCaseStudiesRoutes: (app: Hono<{ Variables: ApiVariables }>) => void;
  listRegisteredAgentIds: (rawSub: string) => Promise<string[]>;
  /* UNIT_BOUNDARY_DESCRIPTION: `agents` keeps its owner pseudonymised, so a
   * module that joins it by owner hashes the caller's subject the same way. */
  subPseudonymizer: SubPseudonymizer;
  telemetryReader: (TelemetryReader & MetricsReader) | null;
  terms: TermsService;
  isTermsAccepted: IsAcceptedPort;
  e2e: E2eService;
  artifacts: ArtifactService;
  liveEvents: LiveEventsService;
  userDirectory: Pick<
    KeycloakUserDirectory,
    "resolveBySub" | "resolveVerifiedEmailBySub"
  >;

  k8sClient: K8sClient;
  agentStateCache: AgentStateCache;
  agentsRepo: AgentsRepository;
  connectionsBoot: ConnectionsBootCompose;
  /* UNIT_BOUNDARY_DESCRIPTION: tells the tool-access policy's sync that its data changed, and resolves once the new data was pushed or the push was tried. For a change whose caller must not go on before the policy can decide from it. */
  toolPolicyPushed: () => Promise<void>;
  templatesRepo: TemplatesRepository;
  harnessCatalog: HarnessCatalog;
  firePair: FirePair;
  runBoundary: RunBoundary;
  actingFor: ActingFor;
  starterKitsRepo: StarterKitsRepository;
  kitUpstream: KitUpstream;
  linkedKits: LinkedKits;
  featuredKits: readonly FeaturedKitAddress[];
  apiKeysModule: ReturnType<typeof composeApiKeysModule>;
  satellitesBoot: SatellitesComposition;
  auth: ReturnType<typeof createAuth>;
  jwksWarmup: ReturnType<typeof startJwksWarmup>;
  surfaceAttribution: SurfaceAttribution;
  addresses: AddressSets;
  shareHostGate: MiddlewareHandler;
  environmentGate: EnvironmentGate;
  publicAgentPageService: PublicAgentPageService;
  gettingStarted: GettingStartedModule;
  sidebarOrder: SidebarOrderModule;
  ownerActivity: OwnerActivity;
  sessionPins: SessionPinsModule;
  sessionPresence: SessionPresence;
  wakeAgent: (agentId: string) => Promise<void>;
  artifactLibraryFor: ArtifactLibraryFor;
  sessionMessages: SessionMessages;
}
