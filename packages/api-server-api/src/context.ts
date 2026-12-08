import type {
  AgentsService,
  MachineLinksService,
} from "./modules/agents/types.js";
import type { Permission } from "./modules/access/permissions.js";
import type { Authenticated } from "./modules/access/principals.js";
import type { Call, RequestAccess, Target } from "./modules/access/targets.js";
import type { ApiKeysService } from "./modules/api-keys/types.js";
import type { LoginTestimonialsService } from "./modules/login-testimonials/types.js";
import type {
  CompanyPolicyService,
  CompanyRulesReader,
} from "./modules/company-policy/types.js";
import type { AgentPolicyService } from "./modules/agent-policy/types.js";
import type { ArtifactLibraryService } from "./modules/artifact-library/types.js";
import type {
  BudgetsService,
  UserBudgetsService,
} from "./modules/budgets/types.js";
import type { AttentionService } from "./modules/attention/types.js";
import type { CostReviewsService } from "./modules/cost-reviews/types.js";
import type { SecurityChecksService } from "./modules/security-checks/types.js";
import type {
  ApprovalsService,
  EgressProposalsService,
} from "./modules/approvals/types.js";
import type {
  SatellitesService,
  SatelliteWorkerOps,
} from "./modules/satellites/types.js";
import type {
  CaseStudiesService,
  CaseStudyAgentService,
} from "./modules/case-studies/types.js";
import type { ChannelsService } from "./modules/channels/types.js";
import type { ChatFormPreferencesService } from "./modules/chat-forms/preferences.js";
import type {
  AgentSecretRequestsService,
  ConnectionsService,
  SecretRequestsService,
} from "./modules/connections/types.js";
import type { E2eService } from "./modules/e2e/types.js";
import type {
  FeatureModes,
  FeaturesService,
} from "./modules/features/types.js";
import type { AssistantsService } from "./modules/assistants/types.js";
import type { EgressRulesService } from "./modules/egress-rules/types.js";
import type { WebSearchService } from "./modules/web-search/types.js";
import type { EnvironmentsService } from "./modules/environments/types.js";
import type { LiveEventsService } from "./modules/events/types.js";
import type { ProviderStatusService } from "./modules/provider-status/types.js";
import type { KbSharesService } from "./modules/kb-shares/types.js";
import type { Links } from "./modules/links/types.js";
import type { FilesService } from "./modules/files/router.js";
import type { GettingStartedService } from "./modules/getting-started/types.js";
import type { HarnessConfigService } from "./modules/harness-config/types.js";
import type { ProfilesService } from "./modules/profiles/types.js";
import type { SchedulesService } from "./modules/schedules/types.js";
import type { SidebarOrderService } from "./modules/sidebar-order/types.js";
import type { OwnerActivityService } from "./modules/owner-activity/types.js";
import type { SessionPinsService } from "./modules/session-pins/types.js";
import type { AgentSessionsService } from "./modules/sessions/types.js";
import type { SkillsService } from "./modules/skills/types.js";
import type {
  SpendCeilingsService,
  SpendService,
} from "./modules/spend/types.js";
import type {
  KitReportsService,
  StarterKitsService,
} from "./modules/starter-kits/types.js";
import type { MetricsService } from "./modules/metrics/types.js";
import type { TelemetryService } from "./modules/telemetry/types.js";
import type {
  HarnessCatalog,
  TemplatesService,
} from "./modules/templates/types.js";
import type { TermsService } from "./modules/terms/types.js";
import type { UsageService } from "./modules/usage/types.js";

export interface ApiContext {
  templates: TemplatesService;
  harnesses: HarnessCatalog;
  agents: AgentsService;
  schedules: SchedulesService;
  channels: ChannelsService;
  connections: ConnectionsService;
  secretRequests: SecretRequestsService;
  agentSecretRequests: AgentSecretRequestsService;
  skills: SkillsService;
  approvals: ApprovalsService;
  attention: AttentionService;
  costReviews: CostReviewsService;
  securityChecks: SecurityChecksService;
  egressRules: EgressRulesService;
  egressProposals: EgressProposalsService;
  webSearch: WebSearchService;
  environments: EnvironmentsService;
  starterKits: StarterKitsService;
  kitReports: KitReportsService;
  kbShares: KbSharesService;
  artifactLibrary: ArtifactLibraryService;
  caseStudies: CaseStudiesService;
  caseStudyAgent: CaseStudyAgentService;
  features: FeaturesService;
  chatFormPreferences: ChatFormPreferencesService;
  gettingStarted: GettingStartedService;
  sidebarOrder: SidebarOrderService;
  ownerActivity: OwnerActivityService;
  sessionPins: SessionPinsService;
  agentSessions: AgentSessionsService;
  files: FilesService;
  harnessConfig: HarnessConfigService;
  profiles: ProfilesService;
  links: Links;
  machineLinks: MachineLinksService;
  liveEvents: LiveEventsService;
  metrics: MetricsService;
  telemetry: TelemetryService;
  terms: TermsService;
  usage: UsageService;
  e2e: E2eService;
  apiKeys: ApiKeysService;
  satellites: SatellitesService;
  satelliteWorker: SatelliteWorkerOps;
  budgets: BudgetsService;
  userBudgets: UserBudgetsService;
  loginTestimonials: LoginTestimonialsService;
  companyPolicy: CompanyPolicyService;
  companyRules: CompanyRulesReader;
  agentPolicy: AgentPolicyService;
  spend: SpendService;
  spendCeilings: SpendCeilingsService;
  providerStatus: ProviderStatusService;
  /* UNIT_BOUNDARY_DESCRIPTION: who asks, as authentication proved it: a principal and its credential. Nothing is decided from it outside the enforcement point. */
  caller: Authenticated;
  /* UNIT_BOUNDARY_DESCRIPTION: what the enforcement point allowed this request: who acts, on which account, reaching which Agents. A request's services are made for it, so none can be used before the decision. */
  access: RequestAccess;
  assistants: AssistantsService;
  /* UNIT_BOUNDARY_DESCRIPTION: starts giving this person the assistant at their first admitted request, on an install that offers it to them: it returns at once and the create finishes behind the replica's guard, so no request waits for it. Called when a transport attaches and again after a first acceptance, because that makes no new request context. */
  provisionAssistant: () => void;
  e2eEnabled: boolean;
  featureModes: FeatureModes;
  telemetryBackend: boolean;
  /* UNIT_BOUNDARY_DESCRIPTION: Sentry on this install, for an Agent's Sentry switch: the install's name for it and what it says it does, or absent where the install has no Sentry, which shows no switch. */
  sentry?: { name: string; description?: string };
  /* UNIT_BOUNDARY_DESCRIPTION: the one enforcement point: finds the resource a call names, decides the permission on it, records the decision, and returns the context of what was allowed; a denial is thrown. Every procedure reaches it through its declaration (access-procedures.ts), and the sockets and file proxies through the same server function. */
  enforce: (
    permission: Permission,
    target: Target,
    call: Call,
  ) => Promise<ApiContext>;
}
