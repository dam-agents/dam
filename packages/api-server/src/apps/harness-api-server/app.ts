import { childEgressWaiting } from "../../modules/approvals/compose.js";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { CoreV1Api } from "@kubernetes/client-node";
import type {
  AgentsService,
  ArtifactTouchService,
  ConnectionsService,
  HarnessCatalog,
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
  startWaitOf,
  inheritanceOf,
} from "../../modules/agents/index.js";
import type { KitUpdateReporter } from "../../modules/starter-kits/services/kit-update-reporter.js";
import {
  createAgentFileChannelRoutes,
  type SatellitesComposition,
} from "../../modules/satellites/index.js";
import type { K8sClient } from "../../modules/agents/infrastructure/k8s.js";
import { ANN_SWEEPABLE } from "../../modules/agents/infrastructure/labels.js";
import type { AgentStateCache } from "../../modules/agents/infrastructure/agent-state-cache.js";
import {
  composeSchedulesForOwner,
  type SchedulesBoot,
} from "../../modules/schedules/index.js";
import type { ArtifactLibraryFor } from "../../modules/artifact-library/index.js";
import {
  composeSubAgentAwaitMarks,
  ASKING_IDLE_MIN,
  composeInvocationsForOwner,
  type ScriptOutputs,
  type DelegationFramesPort,
  type ReadHarnessConfigSupport,
} from "../../modules/invocations/index.js";
import type { SpendHoldGate } from "../../modules/spend/index.js";
import { composeBudgetsModule } from "../../modules/budgets/index.js";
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
import { mountMcpRoutes } from "./mcp-endpoint.js";
import type { AgentSecretRequests } from "../../modules/connections/services/agent-secret-requests.js";
import type { EgressProposals } from "../../modules/approvals/services/egress-proposals.js";
import type { OutsidePostRequests } from "../../modules/approvals/services/outside-post-requests.js";
import type { AgentWebSearch } from "../../modules/web-search/services/platform-search.js";
import { mountAgentKbRoutes } from "./kb-endpoint.js";
import { resolveAgent } from "./agent-auth.js";
import { mountRuntimeTrpc } from "./runtime-trpc.js";
import { mountInvocationRoutes } from "./invocation-endpoints.js";
import {
  runtimeDriverSessions,
  scriptSpawningSession,
} from "./spawning-session.js";
import {
  createDriverOps,
  driverDefaultModel,
  type DriverOpsDeps,
} from "./driver-ops.js";
import type { FirePair } from "../../modules/harness-config/index.js";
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
import type { AgentTelemetryService } from "../../modules/metrics/index.js";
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
  delegationFrames: DelegationFramesPort;
  k8sClient: K8sClient;
  agentsRepo: AgentsRepository;
  templatesRepo: TemplatesRepository;
  harnessCatalog: HarnessCatalog;
  firePair: FirePair;
  artifactLibraryFor: ArtifactLibraryFor;
  agentsServiceFor: (owner: string) => AgentsService;
  environmentsFor: (owner: string) => EnvironmentsServiceImpl;
  // UNIT_BOUNDARY_DESCRIPTION: whether the install gives Environments addresses, so an Agent may be shared one and should be able to list it, whatever its owner turned on.
  servesEnvironments: boolean;
  connectionsServiceFor: (owner: string) => ConnectionsService;
  caseStudySubmissions: CaseStudySubmissionsService;
  caseStudyInspection: CaseStudyInspectionService;
  carriesInspectorRole: (sub: string) => Promise<boolean>;
  agentTelemetry: AgentTelemetryService;
  spendCalls: SpendCallCostReader;
  wakeAgent: (agentId: string) => Promise<void>;
  readHarnessConfigSupport: ReadHarnessConfigSupport;
  scriptOutputs: ScriptOutputs;
  childEgressSeeder?: NonNullable<DriverOpsDeps["childEgress"]>;
  sessionMessages: SessionMessages;
  markOnboardingComplete: OnboardingMarker;
  onboardingChecklist: OnboardingChecklistOps;
  kitUpdateReporter: KitUpdateReporter;
  runtimeProgress: RuntimeProgressPort;
  satellitesBoot: SatellitesComposition;
  secretStore: SecretStore;
  spendHold: SpendHoldGate;
  openCalls: (agentId: string) => Promise<number>;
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
    k8sClient,
    agentsRepo,
    templatesRepo,
    harnessCatalog,
    firePair,
    artifactLibraryFor,
    agentsServiceFor,
    connectionsServiceFor,
    markOnboardingComplete,
    onboardingChecklist,
    kitUpdateReporter,
    caseStudySubmissions,
    caseStudyInspection,
    carriesInspectorRole,
    agentTelemetry,
    wakeAgent,
    readHarnessConfigSupport,
    runtimeProgress,
    secretStore,
    spendHold,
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

  const invocationsServiceFor = (owner: string) =>
    composeInvocationsForOwner({
      db,
      owner,
      agents: agentsServiceFor(owner),
      skills: composeSkills(owner),
      pinDriver: async (driverAgentId) => {
        await agentsRepo.setInvocationPin(driverAgentId);
      },
      pinTarget: async (targetAgentId) => {
        await agentsRepo.setInvocationPin(targetAgentId);
      },
      parkTarget: async (agentId) => {
        await agentsRepo.patchAnnotations(agentId, { [ANN_SWEEPABLE]: null });
        await agentsServiceFor(owner).update({
          id: agentId,
          hibernationTimeoutMin: ASKING_IDLE_MIN,
        });
      },
      readStartWait: async (agentId) => {
        const wait = startWaitOf(agentsRepo.peekCached(agentId));
        if (wait) return wait;
        const waiting = await childEgressWaiting(db)(agentId);
        return waiting.length > 0
          ? `It waits for your owner to answer the network rules you set for it: ${[...new Set(waiting.map((w) => w.host))].join(", ")}.`
          : null;
      },
      runtimeMutator,
      wakeAgent,
      frames: deps.delegationFrames,
      openCalls: deps.openCalls,
      readHarnessConfigSupport,
      scriptOutputsAvailable: Boolean(config.objectStorageEndpoint),
      spendHold,
      keepMaxMs: config.environmentExpiryMaxDays * 86_400_000,
      idleTimeoutMaxMin: config.environmentIdleTimeoutMaxMinutes,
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
      workspace: {
        agentHome: config.agentHome,
        agentWorkDir: config.agentWorkDir,
      },
      objectStoreConfigured: Boolean(config.objectStorageEndpoint),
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

  const driverOpsDeps: DriverOpsDeps = {
    agents: { get: (id) => agentsRepo.get(id) },
    invocationsServiceFor,
    connectionsServiceFor,
    templates: templatesRepo,
    harnesses: harnessCatalog,
    defaultModel: driverDefaultModel(firePair),
    budgetsFor: (owner) =>
      composeBudgetsModule({
        k8s: k8sClient,
        owner,
        cpuPool: {
          defaultCpu: config.defaultUserCpuBudget,
          machineCpus: config.vmMachineCpus,
          agentStore: { authority: config.agentStore, db },
        },
        listAgentIds: async () =>
          (await agentsRepo.list(owner)).map((a) => a.id),
        isSlackUnlinked: async () => false,
      }).budgets,
    scriptOutputs: deps.scriptOutputs,
    ...(deps.childEgressSeeder
      ? {
          childEgress: deps.childEgressSeeder,
          childEgressWaiting: childEgressWaiting(db),
          inheritanceOf: inheritanceOf(db),
        }
      : {}),
  };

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
    k8s: k8sClient,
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
    invocationsServiceFor,
    driverOpsFor: createDriverOps(driverOpsDeps),
    subAgentAwaitsFor: composeSubAgentAwaitMarks(db),
    kbShareOpsFor,
    agentHome: config.agentHome,
    caseStudySubmissions,
    caseStudyInspection,
    carriesInspectorRole,
    readsChannelHistory,
    chatFormPreferences: readChatFormPreferences,
    agentImage: createAgentImageReader((id) => deps.agentStateCache.get(id)),
    environments: async (owner, agentId) => {
      const manage = Boolean((await featureFlagsFor(owner)).environments);
      if (!manage && !deps.servesEnvironments) return null;
      const agent = await agentsRepo.get(agentId, owner);
      if (!agent || agent.spec.environmentOf) return null;
      return deps.environmentsFor(owner).forOwningAgent(agentId, { manage });
    },
    keptSubAgents: async (owner) =>
      Boolean((await featureFlagsFor(owner)).environments),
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
    k8s: k8sClient,
    readAgent: (id) => deps.agentStateCache.get(id),
    kbMcp,
    connections: connectionsRepo,
    secretStore,
  });
  mountInvocationRoutes(app, {
    readAgent: (id) => deps.agentStateCache.get(id),
    spawningSession: scriptSpawningSession(
      runtimeDriverSessions(config.namespace),
    ),
    ...driverOpsDeps,
  });
  mountRuntimeTrpc(app, {
    k8s: k8sClient,
    readAgent: (id) => deps.agentStateCache.get(id),
    hello: runtimeHello,
    sessionDirectory,
    artifactTouchesFor: (owner): ArtifactTouchService => ({
      recordTouch: (input) => mcpArtifactLibraryFor(owner).recordTouch(input),
    }),
    kbPublish: kbPublishGate,
    toolApprovalsFor: deps.toolApprovalsFor,
    invocationScripts: deps.scriptOutputs,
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
