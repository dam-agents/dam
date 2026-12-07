import type { AgentsService } from "./modules/agents/types.js";
import type { AgentTarget } from "./modules/agents/agent-target.js";
import type { ApiKeysService } from "./modules/api-keys/types.js";
import { holds, type Scope } from "./scopes.js";
import type { LoginTestimonialsService } from "./modules/login-testimonials/types.js";
import type { ArtifactLibraryService } from "./modules/artifact-library/types.js";
import type {
  BudgetsService,
  UserBudgetsService,
} from "./modules/budgets/types.js";
import type { AttentionService } from "./modules/attention/types.js";
import type { CostReviewsService } from "./modules/cost-reviews/types.js";
import type { SecurityChecksService } from "./modules/security-checks/types.js";
import type { ApprovalsService } from "./modules/approvals/types.js";
import type {
  SatellitesService,
  SatelliteWorkerOps,
} from "./modules/satellites/types.js";
import type { CaseStudiesService } from "./modules/case-studies/types.js";
import type { ChannelsService } from "./modules/channels/types.js";
import type { ChatFormPreferencesService } from "./modules/chat-forms/preferences.js";
import type {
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
import type {
  InvocationsControlService,
  InvocationsQueryService,
} from "./modules/invocations/types.js";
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
import type { SkillsService } from "./modules/skills/types.js";
import type {
  SpendCeilingsService,
  SpendService,
} from "./modules/spend/types.js";
import type { StarterKitsService } from "./modules/starter-kits/types.js";
import type { MetricsService } from "./modules/metrics/types.js";
import type { TelemetryService } from "./modules/telemetry/types.js";
import type {
  HarnessCatalog,
  TemplatesService,
} from "./modules/templates/types.js";
import type { TermsService } from "./modules/terms/types.js";
import type { UsageService } from "./modules/usage/types.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: What a caller holds, by the kind of caller. A
 * person signed in holds every scope their role allows. An owner key holds its
 * scopes on all of its owner's Agents and on the account. An Agent key holds
 * two lists on one Agent: `itself` for that Agent, `subAgents` for the
 * sub-agents that belong to it; it reaches no other Agent and never the
 * account. The Agent's own key and one a person makes for an Agent are the
 * same kind, checked by the same code.
 */
export type Holder =
  | { kind: "person" }
  | { kind: "ownerKey"; scopes: readonly Scope[] }
  | {
      kind: "agentKey";
      agentId: string;
      itself: readonly Scope[];
      subAgents: readonly Scope[];
    };

export type AgentKeyHolder = Extract<Holder, { kind: "agentKey" }>;

export interface UserIdentity {
  sub: string;
  preferredUsername: string;
  holder: Holder;
  /* UNIT_BOUNDARY_DESCRIPTION: the Agents the request may touch, worked out by the server from the holder and narrowed to what the input names; never stored on a key. */
  agentIds: readonly string[] | "*";
  keyId?: string;
  isOperator?: boolean;
  email?: string;
  emailVerified?: boolean;
  actingEditor?: string;
  actingEditorEmail?: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: whether the caller holds a scope, for the routes outside the API's procedures: a person holds it, an owner key when its scopes give it. An Agent key holds nothing there: the door refuses it before any such route, and this refuses it again. */
export function holdsScope(
  user: Pick<UserIdentity, "holder">,
  scope: Scope,
): boolean {
  const { holder } = user;
  if (holder.kind === "person") return true;
  if (holder.kind === "ownerKey") return holds(holder.scopes, scope);
  return false;
}

/* UNIT_BOUNDARY_DESCRIPTION: the Agent a call is made as: the one Agent of an Agent key. A person and an owner key act as the owner. */
export function actingAgentOf(
  user: Pick<UserIdentity, "holder">,
): string | undefined {
  return user.holder.kind === "agentKey" ? user.holder.agentId : undefined;
}

/* UNIT_BOUNDARY_DESCRIPTION: The answer to an act on one Agent: the context the procedure runs in, or what the caller lacks. An Agent Editor lacks a scope that the list every editor holds does not name. An Agent key lacks the Agent when the target is neither its Agent nor a sub-agent of it, and the scope when its list for that Agent does not hold it. */
export type AgentActing =
  | { ok: true; ctx: ApiContext }
  | { ok: false; error: "Forbidden"; lacks: "scope" | "editorScope" }
  | { ok: false; error: "Forbidden"; lacks: "agent"; agentId: string };

export interface ApiContext {
  templates: TemplatesService;
  harnesses: HarnessCatalog;
  agents: AgentsService;
  schedules: SchedulesService;
  channels: ChannelsService;
  connections: ConnectionsService;
  secretRequests: SecretRequestsService;
  skills: SkillsService;
  approvals: ApprovalsService;
  attention: AttentionService;
  costReviews: CostReviewsService;
  securityChecks: SecurityChecksService;
  egressRules: EgressRulesService;
  webSearch: WebSearchService;
  invocationsQuery: InvocationsQueryService;
  invocationsControl: InvocationsControlService;
  environments: EnvironmentsService;
  starterKits: StarterKitsService;
  kbShares: KbSharesService;
  artifactLibrary: ArtifactLibraryService;
  caseStudies: CaseStudiesService;
  features: FeaturesService;
  chatFormPreferences: ChatFormPreferencesService;
  gettingStarted: GettingStartedService;
  sidebarOrder: SidebarOrderService;
  ownerActivity: OwnerActivityService;
  sessionPins: SessionPinsService;
  files: FilesService;
  harnessConfig: HarnessConfigService;
  profiles: ProfilesService;
  links: Links;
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
  spend: SpendService;
  spendCeilings: SpendCeilingsService;
  providerStatus: ProviderStatusService;
  user: UserIdentity;
  assistants: AssistantsService;
  /* UNIT_BOUNDARY_DESCRIPTION: starts giving this person the assistant at their first admitted request, on an install that offers it to them: it returns at once and the create finishes behind the replica's guard, so no request waits for it. Called when a transport attaches and again after a first acceptance, because that makes no new request context. */
  provisionAssistant: () => void;
  e2eEnabled: boolean;
  featureModes: FeatureModes;
  telemetryBackend: boolean;
  actOnAgent: (
    target: AgentTarget,
    needs: Scope,
    call: { path: string; mutation: boolean },
  ) => Promise<AgentActing>;
  /* UNIT_BOUNDARY_DESCRIPTION: the context a read across Agents runs in. An Agent key gets one bound to the Agents it holds the scope on: its own Agent, its sub-agents, or both. Every other caller keeps its own. */
  acrossAgents: (
    needs: Scope,
    call: "query" | "mutation" | "subscription",
  ) => Promise<ApiContext>;
}
