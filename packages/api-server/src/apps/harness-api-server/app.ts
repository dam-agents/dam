import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { CoreV1Api } from "@kubernetes/client-node";
import type {
  AgentsService,
  ArtifactTouchService,
  RuntimeDeliveryService,
  SessionDirectoryService,
  SpendCallCostReader,
  SpendStatus,
  ToolApprovalReports,
} from "api-server-api";
import type { Db } from "db";
import type { OnboardingMarker } from "../../modules/starter-kits/services/onboarding-marker.js";
import type { OnboardingChecklistOps } from "../../modules/starter-kits/services/onboarding-checklist.js";
import {
  type AgentsRepository,
  type RuntimeProgressPort,
  hasSlackChannelHistory,
} from "../../modules/agents/index.js";
import type { KitUpdateReporter } from "../../modules/starter-kits/services/kit-update-reporter.js";
import {
  createAgentFileChannelRoutes,
  type SatellitesComposition,
} from "../../modules/satellites/index.js";
import type { AgentStateCache } from "../../modules/agents/infrastructure/agent-state-cache.js";
import {
  composeSchedulesForOwner,
  type SchedulesBoot,
} from "../../modules/schedules/index.js";
import type { ArtifactLibraryFor } from "../../modules/artifact-library/index.js";
import type { ArtifactService } from "../../modules/artifacts/services/artifact-service.js";
import {
  composeKbPublishGate,
  composeKbShareAgentOps,
  composeKbShareServing,
} from "../../modules/kb-shares/index.js";
import { createConnectionsRepository } from "../../modules/connections/infrastructure/connections-repository.js";
import type { SecretStore } from "../../modules/secret-store/index.js";
import { composeSkillsModule } from "../../modules/skills/compose.js";
import type { TemplatesRepository } from "../../modules/templates/infrastructure/templates-repository.js";
import type { SkillSourceSeed } from "../../modules/skills/index.js";
import {
  createEnvironmentCapabilitiesLoader,
  mountMcpRoutes,
} from "./mcp-endpoint.js";
import type { AgentSecretRequests } from "../../modules/connections/services/agent-secret-requests.js";
import type { EgressProposals } from "../../modules/approvals/services/egress-proposals.js";
import type { OutsidePostRequests } from "../../modules/approvals/services/outside-post-requests.js";
import type { AgentWebSearch } from "../../modules/web-search/services/platform-search.js";
import { mountAgentKbRoutes } from "./kb-endpoint.js";
import { resolveAgent } from "./agent-auth.js";
import { mountRuntimeTrpc } from "./runtime-trpc.js";
import { createAgentImageReader } from "./agent-image.js";
import {
  limitRequestBody,
  MAX_AGENT_REQUEST_BODY_BYTES,
} from "../../core/request-body-bounds.js";
import type { Config } from "../../config.js";
import type { ChannelManager } from "./../../modules/channels/services/channel-manager.js";
import type {
  RuntimeMutator,
  SessionMessages,
} from "../../modules/runtime-delivery/index.js";
import type {
  CaseStudyInspectionService,
  CaseStudySubmissionsService,
} from "../../modules/case-studies/index.js";
import type { AgentTelemetryService } from "../../modules/telemetry/index.js";
import { composeFeaturesForOwner } from "../../modules/features/index.js";
import { createChatFormPreferencesReader } from "../../modules/chat-forms/index.js";
import type { EnvironmentsServiceImpl } from "../../modules/environments/index.js";

export interface HarnessApiServerAppDeps {
  agentStateCache: AgentStateCache;
  config: Config;
  api: CoreV1Api;
  db: Db;
  channelManager: ChannelManager;
  seedSources: SkillSourceSeed[];
  runtimeHello: RuntimeDeliveryService;
  sessionDirectory: SessionDirectoryService;
  schedulesBoot: SchedulesBoot;
  runtimeMutator: RuntimeMutator;
  artifacts: ArtifactService;
  agentsRepo: AgentsRepository;
  templatesRepo: TemplatesRepository;
  artifactLibraryFor: ArtifactLibraryFor;
  agentsServiceFor: (owner: string) => AgentsService;
  environmentsFor: (owner: string) => EnvironmentsServiceImpl;
  // UNIT_BOUNDARY_DESCRIPTION: whether the install gives Environments addresses, so an Agent may be shared one and should be able to list it, whatever its owner turned on.
  servesEnvironments: boolean;
  caseStudySubmissions: CaseStudySubmissionsService;
  caseStudyInspection: CaseStudyInspectionService;
  carriesInspectorRole: (sub: string) => Promise<boolean>;
  agentTelemetry: AgentTelemetryService;
  spendCalls: SpendCallCostReader;
  sessionMessages: SessionMessages;
  markOnboardingComplete: OnboardingMarker;
  onboardingChecklist: OnboardingChecklistOps;
  kitUpdateReporter: KitUpdateReporter;
  runtimeProgress: RuntimeProgressPort;
  satellitesBoot: SatellitesComposition;
  secretStore: SecretStore;
  spendStatusFor: (agentId: string, owner: string) => Promise<SpendStatus>;
  toolApprovalsFor: (owner: string) => ToolApprovalReports;
  agentSecretRequestsFor: (
    owner: string,
    agentId: string,
  ) => AgentSecretRequests;
  egressProposalsFor: (owner: string, agentId: string) => EgressProposals;
  outsidePostRequestsFor: (
    owner: string,
    agentId: string,
  ) => OutsidePostRequests;
  webSearchFor?: (agentId: string) => Promise<AgentWebSearch | null>;
}

export function startHarnessApiServerApp(deps: HarnessApiServerAppDeps) {
  const {
    config,
    api,
    db,
    channelManager,
    seedSources,
    runtimeHello,
    sessionDirectory,
    schedulesBoot,
    runtimeMutator,
    artifacts,
    agentsRepo,
    templatesRepo,
    artifactLibraryFor,
    agentsServiceFor,
    markOnboardingComplete,
    onboardingChecklist,
    kitUpdateReporter,
    caseStudySubmissions,
    caseStudyInspection,
    carriesInspectorRole,
    agentTelemetry,
    runtimeProgress,
    secretStore,
    spendStatusFor,
  } = deps;

  const publishLimits = {
    perFileMaxBytes: config.kbSharePerFileMaxBytes,
    totalMaxBytes: config.kbShareTotalMaxBytes,
    maxFiles: config.kbShareMaxFiles,
  };

  const composeSkills = (owner: string) =>
    composeSkillsModule({
      agentStateCache: deps.agentStateCache,
      agentStore: { authority: config.agentStore },
      surface: "mcp",
      api,
      namespace: config.namespace,
      owner,
      db,
      seedSources,
      brandName: config.brand.name,
      runtimeMutator,
      templatesRepo,
      runtimeProgress,
    });

  const mcpArtifactLibraryFor = (owner: string) =>
    artifactLibraryFor(owner, "mcp");

  const featureFlagsFor = (owner: string) =>
    composeFeaturesForOwner({
      db,
      owner,
      surface: "mcp",
      modes: config.featureModes,
    }).features.flags();

  const kbShareOpsFor = (owner: string) =>
    composeKbShareAgentOps({
      owner,
      db,
      agents: agentsServiceFor(owner),
      namespace: config.namespace,
      store: artifacts,
      ensureReady: (agentId) => agentsRepo.ensureReady(agentId),
      publishLimits,
    });

  const connectionsRepo = createConnectionsRepository(db);
  const kbMcp = composeKbShareServing({
    db,
    store: artifacts,
    getAgent: (id) => deps.agentStateCache.get(id),
    grepDeadlineMs: config.kbShareGrepDeadlineMs,
  });
  const kbPublishGate = composeKbPublishGate({
    db,
    store: artifacts,
    publishLimits,
  });

  const readChatFormPreferences = createChatFormPreferencesReader(db);
  const readsChannelHistory = hasSlackChannelHistory(db);
  const app = new Hono();
  app.route(
    "/",
    createAgentFileChannelRoutes({
      ownerOf: async (agentId) =>
        (await resolveAgent((id) => deps.agentStateCache.get(id), agentId))
          ?.owner ?? null,
      repo: deps.satellitesBoot.repo,
      fileChannel: deps.satellitesBoot.fileChannel,
    }),
  );
  app.use(limitRequestBody(MAX_AGENT_REQUEST_BODY_BYTES));
  mountMcpRoutes(app, {
    channelManager,
    namespace: config.namespace,
    readAgent: (id) => deps.agentStateCache.get(id),
    composeSkills,
    schedulesServiceFor: (owner) =>
      composeSchedulesForOwner({
        boot: schedulesBoot,
        owner,
        agentBinding: "*",
      }).schedules,
    markOnboardingComplete,
    onboardingChecklist,
    kitUpdateReporter,
    artifactLibraryFor: (owner, agentId) =>
      artifactLibraryFor(owner, "mcp", {
        scope: { kind: "agent", agentId },
      }),
    kbShareOpsFor,
    agentHome: config.agentHome,
    caseStudySubmissions,
    caseStudyInspection,
    carriesInspectorRole,
    readsChannelHistory,
    chatFormPreferences: readChatFormPreferences,
    agentImage: createAgentImageReader((id) => deps.agentStateCache.get(id)),
    environmentCapabilities: createEnvironmentCapabilitiesLoader({
      environmentsFlagFor: async (owner) =>
        Boolean((await featureFlagsFor(owner)).environments),
      servesEnvironments: deps.servesEnvironments,
      readAgent: (agentId, owner) => agentsRepo.get(agentId, owner),
      forOwningAgent: (owner, agentId, opts) =>
        deps.environmentsFor(owner).forOwningAgent(agentId, opts),
    }),
    agentTelemetry,
    spendStatusFor,
    satelliteOps: deps.satellitesBoot.agentOps,
    satelliteMounts: {
      filesFor: (agentId, owner) =>
        deps.satellitesBoot.repo.grantedFilesSatellites(agentId, owner),
      isPresent: (agentId) =>
        deps.satellitesBoot.fileChannel.isPresent(agentId),
    },
    satelliteWaitDeadlineMs: config.satelliteWaitDeadlineMs,
    sessionMessages: deps.sessionMessages,
    agentSecretRequestsFor: deps.agentSecretRequestsFor,
    egressProposalsFor: deps.egressProposalsFor,
    outsidePostRequestsFor: deps.outsidePostRequestsFor,
    ...(deps.webSearchFor ? { webSearchFor: deps.webSearchFor } : {}),
  });
  mountAgentKbRoutes(app, {
    readAgent: (id) => deps.agentStateCache.get(id),
    kbMcp,
    connections: connectionsRepo,
    secretStore,
  });
  mountRuntimeTrpc(app, {
    readAgent: (id) => deps.agentStateCache.get(id),
    hello: runtimeHello,
    sessionDirectory,
    artifactTouchesFor: (owner): ArtifactTouchService => ({
      recordTouch: (input) => mcpArtifactLibraryFor(owner).recordTouch(input),
    }),
    kbPublish: kbPublishGate,
    toolApprovalsFor: deps.toolApprovalsFor,
    spendCalls: deps.spendCalls,
  });

  const server = serve(
    { fetch: app.fetch, port: config.harnessServerPort },
    () => {
      process.stderr.write(
        `harness-api listening on http://localhost:${config.harnessServerPort}\n`,
      );
    },
  );

  server.on("upgrade", (_req, socket) => {
    socket.destroy();
  });

  return { server };
}
