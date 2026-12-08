import { randomUUID } from "node:crypto";
import { createClient as createClickHouseClient } from "@clickhouse/client";
import { createRemoteJWKSet } from "jose";
import { readFileSync } from "node:fs";
import { composeLoginTestimonialsModule } from "./modules/login-testimonials/index.js";
import { sweepTestimonialPhotos } from "./modules/login-testimonials/infrastructure/testimonial-photos.js";
import {
  agentChatFormPreferences,
  agentChildEgressGrants,
  agentCostReviews,
  agentEnv,
  agentInheritance,
  and,
  assistantSchedules,
  channels,
  controlAgents,
  createDb,
  eq,
  identityLinks,
  inArray,
  invocations,
  runMigrations,
  sessionPins as sessionPinsTable,
  sidebarAgentOrder,
  slackOwnedThreads as slackOwnedThreadsTable,
  spendLimits,
  telegramConversations,
  webSearchRules,
} from "db";
import {
  type TriggerEventPayload,
  type InvocationCancelEventPayload,
  workspaceMutationEventKinds,
} from "agent-runtime-api";
import {
  ChannelType,
  CURVE_BENDER_DEPLOYMENT_TEMPLATE_ID,
  agentPageUrl,
  type AgentCreateInput,
} from "api-server-api";
import {
  createAgentInformer,
  createApi,
  createK8sClient,
  createLeaseApi,
  currentClusterServer,
  agentServiceAddress,
  createAuthorizationApi,
  type KubeObject,
} from "./modules/agents/infrastructure/k8s.js";
import {
  createAgentChangeFeed,
  postgresChangeSource,
} from "./modules/agent-store/feed.js";
import { createControlAgentStateCache } from "./modules/agent-store/cache.js";
import { createControlAgentsRepository } from "./modules/agent-store/agents-repository.js";
import { createL7HostsPortFor } from "./modules/agent-store/l7-hosts.js";
import { match } from "ts-pattern";
import {
  readAgentRows,
  readOneAgent,
} from "./modules/agent-store/control-read.js";
import { createControlAgentL7HostsPort } from "./modules/agent-store/l7-hosts.js";
import {
  CONTRACT_MARKER_KEY,
  CONTRACT_REHEARSAL_KEY,
  CONTRACT_REHEARSAL_VALUE,
  agentStoreMarkerName,
  agentStoreRefusal,
  readAgentStoreMarker,
  readsRows,
  verifyAgentStoreWriteFence,
  writeAgentStoreMarker,
} from "./modules/agent-store/fence.js";
import {
  contractVerdict,
  describeContract,
  readContractFacts,
} from "./modules/agent-store/contract.js";
import { createObjectStoreReader } from "./modules/agent-store/object-store.js";
import { reportAbsorbPreview } from "./modules/agent-store/preview.js";
import { absorbAgentStore } from "./modules/agent-store/absorb.js";
import { passCutoverBarrier } from "./modules/agent-store/barrier.js";
import {
  composeStorageGate,
  composeUserBudgetsAdmin,
  listRunnerUsageOwners,
  readRunnerUsage,
} from "./modules/budgets/index.js";
import { composeResourceAlerts } from "./modules/resource-alerts/index.js";
import { parseInfraAgent } from "./modules/agents/infrastructure/agent-mappers.js";
import { createKitUpdateMarks } from "./modules/agents/infrastructure/kit-update-marks.js";
import { createSeedStamp } from "./modules/agents/infrastructure/kit-stamp.js";
import {
  AGENTS_PLURAL,
  ANN_STARTER_KIT,
  ANN_STARTER_KIT_ONBOARDED,
  INVOCATIONS_ACTIVE_KEY,
  LAST_ACTIVITY_KEY,
  LABEL_OWNER,
} from "./modules/agents/infrastructure/labels.js";
import {
  childrenMirroringConnections,
  childrenTakingConnections,
  connectionsParentOf,
  nearestOwnEgress,
  childEgressGrants,
  ownEgressAgentIds,
  composeAgentEditors,
  composeAgentsModule,
  composePublicAgentPage,
  attachProviderToBareAgents,
  connectionGrantProvisioner,
  createAgentsRepository,
  createAgentRegistrySecretPort,
  createKeycloakUserDirectory,
  findChannelOwnerByAgent,
  listChannelsByOwner,
  claimUnscopedSlackBindings,
  findSlackBindingsByChannelId,
  findSlackChannelsByAgent,
  deleteSlackChannelBinding,
  setSlackChannelAmbient,
  setSlackChannelHistory,
  setSlackChannelDefault,
  createAgentSweep,
  createImageUpdate,
  createIdleOverrideSweep,
  agentServiceIsIdle,
  startWaitOf,
} from "./modules/agents/index.js";
import {
  composePrStateResolver,
  connectScanCacheBus,
  createAgentSkillsRepository,
  parseSeedSources,
  scanPublicGithubArchive,
} from "./modules/skills/index.js";
import {
  composeKbShareServing,
  createKbShareAgentCleanup,
  createShareHostApp,
  findKbShareOwnerByAgent,
  listKbShareAgentIds,
  startKbShareSync,
} from "./modules/kb-shares/index.js";
import { createAcpClient, type AcpClientFactory } from "./core/acp-client.js";
import { retryWhileUnreachable } from "./core/retry-unreachable.js";
import { provisionBucketInBackground } from "./modules/artifacts/services/provision-bucket.js";
import { isStoreUnavailable } from "./modules/artifacts/infrastructure/store-unavailable.js";
import { createPostgresState } from "@chat-adapter/state-pg";
import {
  createSlackWorker,
  PENDING_DM_TTL_MS,
  type ChannelRegistry,
  type SlackDmBridgePort,
  type SlackOAuthPending,
} from "./modules/channels/infrastructure/slack.js";
import type { SlackLinkConfirm } from "./modules/channels/infrastructure/slack-oauth.js";
import { createAgentWorkspaceFiles } from "./modules/channels/infrastructure/agent-workspace-files.js";
import { DEFAULT_SETTLE_MS } from "./modules/channels/domain/turn-coalescing.js";
import { createBoltSlackGateway } from "./modules/channels/infrastructure/bolt-slack-gateway.js";
import { createSlackIgnoredAppsRepository } from "./modules/channels/infrastructure/slack-ignored-apps-repository.js";
import { createSlackUntaggedReplyNotesRepository } from "./modules/channels/infrastructure/slack-untagged-reply-notes-repository.js";
import { createSlackOwnedThreadsRepository } from "./modules/channels/infrastructure/slack-owned-threads-repository.js";
import { createSlackLoopGuardDropsRepository } from "./modules/channels/infrastructure/slack-loop-guard-drops-repository.js";
import {
  createFakeSlackGateway,
  FAKE_WORKSPACE,
} from "./modules/channels/infrastructure/fake-slack-gateway.js";
import { createFakeSlackTokenRotation } from "./modules/channels/infrastructure/fake-slack-token-rotation.js";
import { createTelegramWorker } from "./modules/channels/infrastructure/telegram.js";
import {
  createChannelManager,
  channelRpcRequestSchema,
  type ChannelRpcRequest,
} from "./modules/channels/services/channel-manager.js";
import { createIdentityLinkService } from "./modules/channels/services/identity-link-service.js";
import {
  createSlackDmBridgeService,
  createSlackDmRevoker,
  greetingOutcome,
} from "./modules/channels/services/slack-dm-bridge-service.js";
import { createSlackDmBridgesRepository } from "./modules/channels/infrastructure/slack-dm-bridges-repository.js";
import { createSlackDmProposalsRepository } from "./modules/channels/infrastructure/slack-dm-proposals-repository.js";
import {
  slackBindingGeneration,
  verifySlackDmCommit,
  writeSlackDmCommit,
} from "./modules/channels/infrastructure/slack-dm-commit.js";
import type { SlackDmActionsPorts } from "./modules/channels/services/slack-dm-actions.js";
import {
  channelJoinNotice,
  dmCreatePlanOf,
  persistedMatchesPlan,
  type DmCreatePlan,
} from "./modules/channels/domain/slack-dm-actions.js";
import { createSessionPairRepo } from "./modules/harness-config/infrastructure/session-pair-repo.js";
import {
  findIdentityByExternalUser,
  findExternalUsersByIdentity,
  readIdentityLinkGeneration,
  upsertIdentityLink,
  findExternalLinksByIdentity,
  deleteIdentityLink,
} from "./modules/channels/infrastructure/identity-links-repository.js";
import {
  findAgentByConversation,
  bindConversation,
  listConversationsByAgent,
  listConversationsAuthorizedBy,
  unbindConversation,
  setConversationAmbient,
} from "./modules/channels/infrastructure/telegram-conversations-repository.js";
import type {
  TelegramOAuthPending,
  TelegramPendingBind,
} from "./modules/channels/infrastructure/telegram-flows.js";
import type { SlackPendingBind } from "./modules/channels/infrastructure/slack-flows.js";
import { createFlowStore } from "./modules/channels/infrastructure/bind-flow-store.js";
import type { SlackInstallPending } from "./modules/channels/infrastructure/slack-install-routes.js";
import {
  findSlackInstall,
  listSlackInstalls,
  setSlackCredentialState,
  upsertSlackInstall,
} from "./modules/channels/infrastructure/slack-installs-repository.js";
import { createSlackWorkspaceProbe } from "./modules/channels/services/slack-workspace-probe.js";
import { createSlackInstallService } from "./modules/channels/services/slack-install-service.js";
import { createOwnerCardReach } from "./modules/channels/services/owner-card-reach.js";
import {
  createOwnerRequestCardsRepository,
  ownerRequestsAudience,
} from "./modules/channels/infrastructure/owner-request-cards-repository.js";
import type {
  OwnerQuestionPortsForSlack,
  OwnerRequestPortsForSlack,
} from "./modules/channels/infrastructure/slack-owner-requests.js";
import { startOwnerRequestCardsSaga } from "./modules/channels/sagas/owner-request-cards.js";
import { createSlackAppTokenService } from "./modules/channels/services/slack-app-token-service.js";
import { slackAppTokenSource } from "./modules/channels/services/slack-app-token-source.js";
import { createRedisSpentRefreshTokens } from "./modules/channels/infrastructure/slack-spent-refresh-tokens.js";
import { createChannelProfiles } from "./modules/channels/infrastructure/channel-profile.js";
import { createChannelProviderOutage } from "./modules/channels/infrastructure/provider-outage-copy.js";
import {
  createSlackTokenRotation,
  noSlackTokenRotation,
  type SlackTokenRotation,
} from "./modules/channels/infrastructure/slack-token-rotation.js";
import {
  composeRuntimeDelivery,
  createBullConnection,
  sessionPairFields,
} from "./modules/runtime-delivery/index.js";
import {
  createHarnessConfigSnapshotWriter,
  harnessConfigSupportOf,
  composeConvertingFirePair,
  composeDefaultConverter,
  composeFirePair,
  composeScheduleModelForFire,
  composeSessionChoicesValidator,
  composeSharedCurveBender,
  createInitializationPairResolver,
  createRunBoundary,
  isNoDefaultModelError,
} from "./modules/harness-config/index.js";
import {
  composeSchedulesAtBoot,
  createSchedulesCleanupHook,
} from "./modules/schedules/index.js";
import { createKubernetesSecretStore } from "./modules/secret-store/index.js";
import {
  composeAttentionItemsOf,
  composeAttentionRetention,
  composeSessionWatcher,
  createAttentionCleanupHook,
  listAttentionAgentIds,
} from "./modules/attention/index.js";
import { composeSessionDirectory } from "./modules/session-directory/index.js";
import { createAssistantsRepository } from "./modules/assistants/index.js";
import { createAssistantUsageMarker } from "./modules/assistants/services/usage-marker.js";
import { composeUsageModule } from "./modules/usage/compose.js";
import { composeGettingStartedModule } from "./modules/getting-started/index.js";
import { composeSidebarOrderModule } from "./modules/sidebar-order/index.js";
import { composeSessionPinsModule } from "./modules/session-pins/index.js";
import {
  createUsageAgentsCleanupHook,
  listUsageAgentIds,
} from "./modules/usage/index.js";
import { listAgentIdsByOwner } from "./modules/usage/infrastructure/agents-postgres-repository.js";
import {
  createAgentTelemetry,
  createClickhouseTelemetryReader,
  createTelemetryRoutes,
} from "./modules/telemetry/index.js";
import { carriesInspectorRole } from "./modules/usage/infrastructure/actor-role-flags.js";
import { composeCaseStudiesModule } from "./modules/case-studies/index.js";
import { composeAuditModule } from "./modules/audit/index.js";
import { composeLiveEventsModule } from "./modules/live-events/index.js";
import { emit, EventType } from "./events.js";
import { composeE2eModule } from "./modules/e2e/compose.js";
import { composeTermsModule } from "./modules/terms/index.js";
import { agentsInstallSettings, loadConfig } from "./config.js";
import { configureLogger, getLogger } from "./core/logger.js";
import { reconcileUsageViewGrants } from "./modules/usage/infrastructure/usage-view-grants.js";
import { reconcileControlGrants } from "./modules/agent-store/infrastructure/control-grants.js";
import { reportControlGrants } from "./modules/agent-store/infrastructure/control-grants-report.js";
import { reportUsageViewGrants } from "./modules/usage/infrastructure/usage-view-grants-report.js";
import { metrics } from "@opentelemetry/api";
import {
  composeUsageMetricsModule,
  createStateCountsRepository,
} from "./modules/usage-metrics/index.js";
import { formatError } from "./core/format-error.js";
import type { ApiServerDeps } from "./apps/api-server/deps.js";
import {
  createAuth,
  type SurfaceAttribution,
} from "./apps/api-server/admission/auth.js";
import { startJwksWarmup } from "./apps/api-server/admission/jwks-warmup.js";
import { createSessionPresence } from "./apps/api-server/agent-proxies/session-presence.js";
import { readAgentSkill } from "./apps/api-server/routes/agent-discovery.js";
import { createBrandIconRoutes } from "./apps/api-server/routes/brand.js";
import { createAgentFavicon } from "./modules/artifact-library/infrastructure/agent-favicon.js";
import {
  composeApiKeysModule,
  createApiKeysCleanupHook,
  isApiKeyToken,
  listApiKeyAgentIds,
} from "./modules/api-keys/index.js";
import {
  composeArtifactExpirySweeper,
  composeArtifactLibraryForOwner,
  composeShareAuth,
  composeShareRelayTokens,
  composeShareRenderTokens,
  composeArtifactPromptDelivery,
  composeShareBridge,
  composeShareViewer,
  createAgentApiClient,
  createByLinkHostGate,
  createContentApp,
  createShareAuthRoutes,
  loginPath,
  readShareSignIn,
  createShareViewerApp,
  shareSessionCookie,
  type ArtifactLibraryFor,
} from "./modules/artifact-library/index.js";
import { withChannelArtifactLinks } from "./modules/artifact-library/channel-links.js";
import type { LinkOutboundArtifacts } from "./modules/channels/infrastructure/outbound-artifact-links.js";
import { composeArtifactsModule } from "./modules/artifacts/compose.js";
import { createTemplatesRepository } from "./modules/templates/infrastructure/templates-repository.js";
import {
  createHarnessCatalog,
  DEFAULT_TEMPLATE_ID,
} from "./modules/templates/domain/harness-catalog.js";
import {
  catalogEntryHosts,
  createCatalogSourceFromLocator,
  createOnboardingChecklist,
  createOnboardingChecklistRepository,
  createOnboardingMarker,
  createCatalogRefresh,
  createGitCatalogSource,
  createGitHosts,
  createGitRefResolver,
  createKitUpstream,
  createKitUpdateNudge,
  createSessionListReader,
  createTurnReplyReader,
  createKitUpdateReporter,
  createLinkedKits,
  createKitSeedOutcome,
  createResolvedCatalogRepository,
  parseCatalogSeeds,
  parseKitRef,
} from "./modules/starter-kits/index.js";
import {
  composeInvocationLivenessSweep,
  composeSubAgentOutcomeDelivery,
  composeQuestionDeadlines,
  composeOwnerQuestionPorts,
  createInvocationsRepository,
  type OwnerQuestionPorts,
  createDriverResolutionAdapter,
  createSpawnSessionsAdapter,
  createInvocationTasksAdapter,
  createInvocationStartAdapter,
  createInvocationEgressHoldAdapter,
  createInvocationsCleanupHook,
  createDelegationFramesClient,
  createInvocationSetupFailure,
  createInvocationCancelOutcome,
  composeScriptOutputs,
  runtimeRunsScripts,
  HARNESS_CONFIG_STEP,
  composeInvocationPinReconciler,
  listInvocationAgentIds,
  recordEgressAnswerAdapter,
} from "./modules/invocations/index.js";
import {
  composeEnvironmentGate,
  composeEnvironments,
  createEgressIdentityResolver,
  environmentNameLookup,
  environmentsDomainOf,
  environmentsPortOf,
} from "./modules/environments/index.js";
import { composeAgentKeys } from "./modules/agent-keys/index.js";
import {
  composeApprovalsSystem,
  composeEgressProposals,
  composeOutsidePostRequests,
  composeChildEgressRequests,
  childEgressWaiting,
  startChildEgressAnsweredSaga,
  composeSpendLimitQuestions,
  composeToolApprovalReports,
  createApprovalsCleanupHook,
  createSpendQuestionStore,
  listPendingApprovalAgentIds,
  turnReleaseChannelOf,
  type HeldPrompts,
  type OwnerRequestPorts,
  composeApprovalsService,
} from "./modules/approvals/compose.js";
import { createWrapperFrameSender } from "./modules/approvals/infrastructure/wrapper-frame-sender.js";
import {
  composeSpendSystem,
  type SpendHoldGate,
} from "./modules/spend/index.js";
import type { ChannelSpendHold } from "./modules/channels/infrastructure/spend-hold-copy.js";
import { composeProviderStatus } from "./modules/provider-status/index.js";
import { composeOutageAlerts } from "./modules/outage-alerts/index.js";
import { startSpendAlerts } from "./modules/spend-alerts/index.js";
import {
  createEgressRuleMatchAdapter,
  ruleSpeaksFor,
  createEgressRulesCleanupHook,
  createK8sAgentL7Source,
  createL7PromotionReconcile,
  createPresetSeederAdapter,
  createChildEgressSeederAdapter,
  listEgressRuleAgentIds,
  markTrustedRowsTakenOverAdapter,
  createEgressRuleWriterAdapter,
  createPromotionRulesReader,
} from "./modules/egress-rules/compose.js";
import {
  createWebSearchGatePorts,
  createWebSearchRuleWriter,
  composeWebSearchProvider,
  createAgentWebSearch,
  UNKNOWN_SEARCHING_AGENT,
} from "./modules/web-search/compose.js";
import {
  composeConnectionsAtBoot,
  composeAgentSecretRequests,
  composeConnectionsForOwner,
  createConnectionGrantsCleanupHook,
  createConnectionNames,
  createGrantedConnectionTemplates,
  createPricedConnections,
  damKeyPortOf,
  convertGitHubChildConnections,
  listAgentIdsWithDerivedCredentials,
  listConnectionsDerivedForAgent,
  listGitHubParentsGrantedTo,
  createProviderEgressScopes,
  createToolAccessConnections,
  createToolCallLabels,
  listConnectionGrantAgentIds,
  listConnectionTemplateIds,
  listManagedConnectionOwners,
} from "./modules/connections/compose.js";
import { oauthCallbackUrl } from "./modules/connections/domain/oauth-callback-url.js";
import { outboundFetch } from "./modules/connections/infrastructure/outbound-fetch.js";
import { configureOutboundTargets } from "./modules/connections/infrastructure/refused-target.js";
import { SECRET_REQUEST_TTL_MS } from "./modules/connections/services/secret-requests.js";
import { startAttachFirstProviderSaga } from "./modules/connections/sagas/attach-first-provider.js";
import { sweepManagedConnections } from "./modules/connections/sagas/managed-connections.js";
import { grantPlatformDefaults } from "./modules/connections/sagas/platform-default-grants.js";
import { createFeaturesRepository } from "./modules/features/infrastructure/features-repository.js";
import { composeFeaturesForOwner } from "./modules/features/index.js";
import { createConnectionRulesSyncAdapter } from "./modules/egress-rules/compose.js";
import {
  createAgentArtifactsSweeper,
  tableAgentCleanup,
  type AgentCleanupSource,
} from "./sagas/agent-artifacts-sweeper.js";
import { createPeriodicJobs } from "./core/periodic-jobs.js";
import { createRedisTtlStore } from "./core/ttl-store.js";
import {
  createMeshSelfcheck,
  registerMeshSelfcheckMetrics,
} from "./core/mesh-selfcheck.js";
import {
  createAddressSets,
  keycloakRealmUrl,
  type AddressSet,
} from "./core/address-sets.js";
import { createXactLock, createXactTxLock } from "./core/xact-lock.js";
import { createRedisBus } from "./core/redis-bus.js";
import { createBusRpc } from "./core/bus-rpc.js";
import { createRedisBlobHandoff } from "./core/blob-handoff.js";
import { createLeaderLease, type LeaderRole } from "./core/leader-lease.js";
import { createOwnerActivity } from "./core/owner-activity.js";
import {
  startAgentStateCache,
  createLiveAgentStateCache,
} from "./modules/agents/infrastructure/agent-state-cache.js";
import { createOutOfMemoryWatch } from "./modules/agents/infrastructure/out-of-memory-watch.js";
import { createReadyWatch } from "./modules/agents/infrastructure/ready-watch.js";
import { agentRemovalWatch } from "./modules/agents/infrastructure/agent-removal-watch.js";
import { createTurnAttendance } from "./core/turn-attendance.js";
import { createSubPseudonymizer } from "./core/sub-pseudonymizer.js";
import {
  composeProfileResolver,
  composeProfileResolverOn,
} from "./modules/profiles/index.js";
import { createProfilesRepository } from "./modules/profiles/infrastructure/profiles-repository.js";
import { newAgentDefault } from "./modules/profiles/services/profiles-service.js";
import { composeStartPair } from "./modules/harness-config/index.js";
import {
  composeSatellitesModule,
  createOutcomeDelivery,
  createOutcomeWakeRetry,
} from "./modules/satellites/index.js";

export async function bootstrap() {
  const config = loadConfig();
  configureLogger({
    level: config.logLevel,
    base: { appVersion: config.appVersion },
  });
  configureOutboundTargets({
    allowPrivateTargets: config.connectionsOutboundAllowPrivateTargets,
  });
  getLogger().info("api-server starting");

  const { api } = createApi(config.namespace);
  const markerName =
    config.agentStoreMarker ?? agentStoreMarkerName(config.releaseName);
  const k8sClient = createK8sClient(api, config.namespace);
  const leaseApi = createLeaseApi();
  const bootRetry = {
    budgetMs: 120_000,
    delayMs: 2_000,
    log: (msg: string) => getLogger().warn(msg),
  };
  const agentStoreMarker = await readAgentStoreMarker(
    api,
    config.namespace,
    markerName,
    bootRetry,
  );
  if (config.agentStore === "crd") {
    const refusal = agentStoreRefusal(config.agentStore, agentStoreMarker);
    if (refusal) {
      getLogger().error(
        { agentStore: config.agentStore, release: config.releaseName },
        refusal,
      );
      throw new Error(refusal);
    }
  }
  if (config.agentStoreFrozen) {
    const refusal =
      "the Agent store is frozen for a rollback: this build serves and writes nothing until the rollback clears the freeze.";
    getLogger().error({ agentStore: config.agentStore }, refusal);
    throw new Error(refusal);
  }
  const dbTls = {
    ca: config.databaseCaCertPath
      ? readFileSync(config.databaseCaCertPath, "utf8")
      : undefined,
  };
  await retryWhileUnreachable(
    "migrations",
    () => runMigrations(config.databaseUrl, config.migrationsPath, dbTls),
    bootRetry,
  );
  const { db, sql } = createDb(config.databaseUrl, {
    tls: dbTls,
    poolMax: config.databasePoolMax,
  });
  reportUsageViewGrants(getLogger(), await reconcileUsageViewGrants(db));
  reportControlGrants(getLogger(), await reconcileControlGrants(db));

  const artifactsModule = composeArtifactsModule({
    maxBytes: config.maxArtifactBytes,
    objectStorage: config.objectStorageEndpoint
      ? {
          endpoint: config.objectStorageEndpoint,
          agentEndpoint:
            config.objectStorageAgentEndpoint ?? config.objectStorageEndpoint,
          publicEndpoint: config.objectStoragePublicEndpoint ?? null,
          region: config.objectStorageRegion,
          bucket: config.objectStorageBucket,
          forcePathStyle: config.objectStorageForcePathStyle,
          credentials:
            config.objectStorageAccessKeyId != null &&
            config.objectStorageSecretAccessKey != null
              ? {
                  accessKeyId: config.objectStorageAccessKeyId,
                  secretAccessKey: config.objectStorageSecretAccessKey,
                }
              : null,
        }
      : null,
  });
  if (config.objectStorageEndpoint)
    void provisionBucketInBackground(() => artifactsModule.ensureReady(), {
      retryable: isStoreUnavailable,
      log: {
        info: (msg) => getLogger().info(msg),
        warn: (msg) => getLogger().warn(msg),
        error: (msg) => getLogger().error(msg),
      },
    });
  const artifacts = artifactsModule.service;
  const snapshotStore = artifactsModule.store
    ? {
        put: (key: string, body: Buffer) =>
          artifactsModule.store!.put({
            key,
            content: body,
            contentType: "application/yaml",
          }),
        get: async (key: string) =>
          (await artifactsModule.store!.get(key))?.content ?? null,
      }
    : null;

  if (config.agentStorePreviewReport && config.agentStore === "crd")
    await reportAbsorbPreview({
      listCustomObjects: (plural) => k8sClient.listCustomObjects(plural),
      db,
      logger: getLogger(),
      defaults: {
        cpuLimit: config.agentDefaultCpuLimit,
        memoryLimit: config.agentDefaultMemoryLimit,
      },
    });

  if (readsRows(config.agentStore)) {
    const writeFence = await verifyAgentStoreWriteFence(
      createAuthorizationApi(),
      config.namespace,
    );
    if (writeFence) throw new Error(writeFence);
  }
  const absorbsEmpty = config.agentStoreContractEmptyArchive;
  if (
    readsRows(config.agentStore) &&
    (config.agentStore === "postgres" || absorbsEmpty)
  ) {
    if (agentStoreMarker?.store !== "postgres") {
      await retryWhileUnreachable(
        "object storage",
        () => artifactsModule.ensureReady(),
        { ...bootRetry, retryable: isStoreUnavailable },
      );
      await absorbAgentStore({
        db,
        logger: getLogger(),
        listCustomObjects:
          config.agentStore === "contract"
            ? async () => []
            : (plural) => k8sClient.listCustomObjects(plural),
        writeMarker: (data) =>
          writeAgentStoreMarker(api, config.namespace, markerName, data),
        readMarker: () =>
          readAgentStoreMarker(api, config.namespace, markerName, bootRetry),
        install: {
          releaseName: config.releaseName,
          namespace: config.namespace,
          apiServer: currentClusterServer(),
        },
        store: snapshotStore,
        backupKeyPrefix: `crd-snapshots/${config.releaseName}`,
        backupRefPrefix: config.objectStorageEndpoint
          ? `s3://${config.objectStorageBucket}`
          : "",
        defaults: {
          cpuLimit: config.agentDefaultCpuLimit,
          memoryLimit: config.agentDefaultMemoryLimit,
        },
        absorbedByVersion: config.appVersion,
        now: new Date(),
      });
    }
  }

  if (readsRows(config.agentStore)) {
    const switched = await readAgentStoreMarker(
      api,
      config.namespace,
      markerName,
      bootRetry,
    );
    const refusal = agentStoreRefusal(config.agentStore, switched);
    if (refusal) throw new Error(refusal);
    await passCutoverBarrier({
      db,
      leases: leaseApi,
      namespace: config.namespace,
      leaseName: `${config.releaseName}-controller`,
      markerAbsorbedAt: switched?.["absorbed-at"] ?? null,
      log: (message, fields) => getLogger().info(fields ?? {}, message),
    });
    if (config.agentStore === "contract") {
      const objectStore = config.objectStorageEndpoint
        ? createObjectStoreReader({
            endpoint: config.objectStorageEndpoint,
            region: config.objectStorageRegion,
            bucket: config.objectStorageBucket,
            forcePathStyle: config.objectStorageForcePathStyle,
            credentials:
              config.objectStorageAccessKeyId !== null &&
              config.objectStorageSecretAccessKey !== null
                ? {
                    accessKeyId: config.objectStorageAccessKeyId,
                    secretAccessKey: config.objectStorageSecretAccessKey,
                  }
                : null,
          })
        : null;
      const rehearsalClock = config.agentStoreContractNow;
      const now = rehearsalClock ? new Date(rehearsalClock) : new Date();
      const verdict = contractVerdict(
        await readContractFacts(db, {
          now,
          attestedSha256: config.agentStoreContractSha256 ?? null,
          emptyArchive: config.agentStoreContractEmptyArchive,
          expectedRecipient: config.agentStoreBackupRecipient ?? null,
          readObject: objectStore,
        }),
      );
      if (!verdict.ok)
        throw new Error(
          `the contract release refuses: ${verdict.reason}. This install keeps its custom resources until it can.`,
        );
      await writeAgentStoreMarker(api, config.namespace, markerName, {
        ...(switched ?? {}),
        [CONTRACT_MARKER_KEY]:
          switched?.[CONTRACT_MARKER_KEY] ?? now.toISOString(),
        ...(verdict.archived
          ? { "contract-sha256": verdict.sha256 }
          : { "contract-empty-archive": "true" }),
        ...(rehearsalClock
          ? { [CONTRACT_REHEARSAL_KEY]: CONTRACT_REHEARSAL_VALUE }
          : {}),
      });
      getLogger().info(
        {
          agentStore: config.agentStore,
          release: config.releaseName,
          contract: describeContract(verdict),
        },
        "agentStore.contract.armed",
      );
    }
  }

  if (!config.redisUrl)
    throw new Error("REDIS_URL is required (Redis is a platform primitive)");
  const redisPassword = config.redisPassword ?? undefined;
  const bullConnection = createBullConnection(config.redisUrl, redisPassword);
  const redisBus = createRedisBus(config.redisUrl, { password: redisPassword });
  const sharedRedis = createBullConnection(
    config.redisUrl,
    redisPassword,
  ) as import("ioredis").Redis;

  const turnAttendance = createTurnAttendance(sharedRedis);
  const ownerActivity = createOwnerActivity(sharedRedis);
  connectScanCacheBus(redisBus);

  const meshSelfcheck = createMeshSelfcheck({
    redis: sharedRedis,
    releaseName: config.releaseName,
    name: config.podName,
    ip: config.podIp,
    node: config.nodeName,
    port: config.port,
    now: () => Date.now(),
  });
  registerMeshSelfcheckMetrics(
    metrics.getMeter("platform-apiserver"),
    meshSelfcheck.snapshot,
  );

  const periodicJobs = createPeriodicJobs({
    connection: bullConnection,
    redis: sharedRedis,
    log: (msg) => process.stderr.write(`[periodic-jobs] ${msg}\n`),
  });

  const outOfMemoryWatch = createOutOfMemoryWatch();
  let deliverOnReady: (agentId: string) => Promise<void> = async () => {};
  const readyWatch = createReadyWatch((agentId) => {
    deliverOnReady(agentId).catch((err: unknown) =>
      getLogger().warn(
        { err },
        `[runtime] ${agentId}: re-delivery on Ready failed; the outbox sweep will carry it`,
      ),
    );
  });
  let agentHint: (agentId: string, ownerSub: string) => void = () => {};
  // UNIT_BOUNDARY_DESCRIPTION: each replica's Slack worker forgets the name it holds for an Agent that changed, so a rename shows in Slack at once whichever replica posts. The row feed tells every replica of a change as it lands; with custom resources, every replica's informer observes it.
  let slackAgentChanged: (agentId: string | null) => void = () => {};
  const observe = ((kind: "add" | "update" | "delete", obj: KubeObject) => {
    outOfMemoryWatch(kind, obj);
    readyWatch(kind, obj);
    agentRemovalWatch(kind, obj);
    const agentId = obj.metadata?.name;
    const ownerSub = obj.metadata?.labels?.[LABEL_OWNER];
    if (agentId && !readsRows(config.agentStore)) slackAgentChanged(agentId);
    if (agentId && ownerSub) agentHint(agentId, ownerSub);
  }) as (kind: "add" | "update" | "delete", obj: KubeObject) => void;
  const agentStateCache = readsRows(config.agentStore)
    ? (() => {
        let refresh: () => Promise<void> = async () => {};
        let invalidate: (id: string | null) => void = () => {};
        const feed = createAgentChangeFeed({
          source: postgresChangeSource(sql),
          snapshot: () => refresh(),
          onChange: (id) => {
            invalidate(id);
            slackAgentChanged(id);
          },
          log: (message, fields) =>
            getLogger().warn(fields ?? {}, `[agents] ${message}`),
        });
        const cache = createControlAgentStateCache({
          db,
          feed,
          observe,
          log: (message, fields) =>
            getLogger().warn(fields ?? {}, `[agents] ${message}`),
        });
        refresh = cache.snapshot;
        invalidate = cache.invalidate;
        return cache;
      })()
    : startAgentStateCache({
        informer: createAgentInformer(config.namespace),
        live: k8sClient,
        namespace: config.namespace,
        log: (m) => getLogger().warn(`[agents] ${m}`),
        observe,
      });
  const agentsRepo = readsRows(config.agentStore)
    ? createControlAgentsRepository(db, agentStateCache)
    : createAgentsRepository(k8sClient, agentStateCache);
  const delegationFrames = createDelegationFramesClient({
    namespace: config.namespace,
    isReady: (agentId) => agentsRepo.isReady(agentId),
  });
  const liveAgentsRepo = readsRows(config.agentStore)
    ? agentsRepo
    : createAgentsRepository(k8sClient, createLiveAgentStateCache(k8sClient));

  const templatesRepo = createTemplatesRepository(config.agentTemplatesPath);
  const harnessCatalog = createHarnessCatalog(
    config.harnesses,
    (await templatesRepo.get(DEFAULT_TEMPLATE_ID)) !== null,
  );
  const resolvedCatalog = createResolvedCatalogRepository(db);
  const kitGitHosts = createGitHosts({
    host: config.githubEnterpriseHost,
    token: config.githubEnterpriseToken,
  });
  const kitRefs = createGitRefResolver(kitGitHosts);
  const kitUpstream = createKitUpstream({ hosts: kitGitHosts, refs: kitRefs });
  const scanKitSkills = async (gitUrl: string, ref: string, subPath: string) =>
    (await scanPublicGithubArchive(gitUrl, subPath, ref)).map((skill) => ({
      name: skill.name,
      description: skill.description,
    }));
  const kitSourceForEntry = (gitUrl: string, ref: string) =>
    createGitCatalogSource(kitGitHosts, gitUrl, ref);
  const linkedKits = createLinkedKits({
    refs: kitRefs,
    appVersion: config.appVersion,
    scanSkills: scanKitSkills,
    sourceForEntry: kitSourceForEntry,
  });
  const starterKitsRefresh = createCatalogRefresh({
    catalogs: parseCatalogSeeds(
      config.starterKitsCatalogs,
      kitGitHosts,
    ).flatMap((c) => {
      const located = createCatalogSourceFromLocator(
        kitGitHosts,
        c.locator,
        c.kind,
        c.ref,
        c.dir,
      );
      if (!located) return [];
      return [
        {
          name: c.name,
          builtin: c.kind === "path",
          ...located,
          entryHosts: catalogEntryHosts(kitGitHosts, located.gitUrl),
        },
      ];
    }),
    repo: resolvedCatalog,
    refs: kitRefs,
    sourceForEntry: kitSourceForEntry,
    appVersion: config.appVersion,
    scanSkills: scanKitSkills,
  });
  const userDirectory = createKeycloakUserDirectory({
    keycloakUrl: config.keycloakUrl,
    keycloakRealm: config.keycloakRealm,
    clientId: config.keycloakApiClientId,
    clientSecret: config.keycloakApiClientSecret,
    requiredRole: config.keycloakRequiredRole,
  });
  const apiKeysModule = composeApiKeysModule({
    db,
    hmacKey: config.apiKeyHmacKey,
    isAgentOwnedBy: (agentId, ownerSub) =>
      agentsRepo.isOwnedBy(agentId, ownerSub),
    ownerDirectory: userDirectory,
  });
  const addresses = createAddressSets(
    {
      uiBaseUrl: config.uiBaseUrl,
      keycloakExternalUrl: config.keycloakExternalUrl,
      shareBaseUrl: config.shareBaseUrl,
      contentBaseUrl: config.contentBaseUrl,
    },
    config.backchannel,
  );
  const loginTestimonials = composeLoginTestimonialsModule({
    db,
    photoUrl: (id) => `${addresses.public.uiBaseUrl}/api/public/avatars/${id}`,
  });
  const auth = createAuth(
    {
      issuers: addresses.all.map((set) =>
        keycloakRealmUrl(set, config.keycloakRealm),
      ),
      jwksUrl: `${config.keycloakUrl}/realms/${config.keycloakRealm}/protocol/openid-connect/certs`,
      audience: config.keycloakApiAudience,
      requiredRole: config.keycloakRequiredRole,
      operatorRole: config.keycloakOperatorRole,
    },
    {
      verifyApiKey: apiKeysModule.validator,
      verifyOwnerActive: apiKeysModule.verifyOwnerActive,
    },
  );
  const jwksWarmup = startJwksWarmup(auth.warmJwks);
  const surfaceAttribution: SurfaceAttribution = {
    uiClientId: config.keycloakClientId,
    cliClientId: config.keycloakCliClientId,
    coreRole: config.keycloakInspectorRole,
  };
  const shareViewer = composeShareViewer({ db, artifacts });
  const shareRenderTokens = composeShareRenderTokens({ redis: sharedRedis });
  const shareRelayTokens = composeShareRelayTokens({ redis: sharedRedis });
  const shareSignInFor = (set: AddressSet, storePrefix: string) => ({
    set,
    auth: composeShareAuth({
      redis: sharedRedis,
      keycloak: {
        externalUrl: set.keycloakExternalUrl,
        internalUrl: config.keycloakUrl,
        realm: config.keycloakRealm,
        clientId: config.keycloakShareClientId,
      },
      shareBaseUrl: set.shareBaseUrl,
      storePrefix,
    }),
    cookie: shareSessionCookie(set.shareBaseUrl),
  });
  const publicShareSignIn = shareSignInFor(addresses.public, "share");
  const shareSignIns = [
    publicShareSignIn,
    ...(config.backchannel
      ? [shareSignInFor(config.backchannel, "share-backchannel")]
      : []),
  ];
  const { auth: shareAuth, cookie: shareCookie } = publicShareSignIn;
  const agentKeys = composeAgentKeys({
    db,
    k8s: k8sClient,
    hmacKey: config.apiKeyHmacKey,
    domain: environmentsDomainOf(config.environmentsUrl),
    port: environmentsPortOf(config.environmentsUrl),
    listAgents: async () =>
      (await agentsRepo.list()).flatMap((a) =>
        a.owner
          ? [{ id: a.id, owner: a.owner, environmentOf: a.spec.environmentOf }]
          : [],
      ),
    identityOf: (agentId) => agentsRepo.resolveIdentity(agentId),
    log: (m) => getLogger().warn(`[agent-keys] ${m}`),
  });
  const environmentTokenKeys = createRemoteJWKSet(
    new URL(
      `${config.keycloakUrl}/realms/${config.keycloakRealm}/protocol/openid-connect/certs`,
    ),
  );
  const { gate: environmentGate, frontDoor: environmentFrontDoor } =
    composeEnvironmentGate({
      db,
      editorsOf: composeAgentEditors(db).editorsOf,
      redis: sharedRedis,
      urlTemplate: config.environmentsUrl,
      shareBaseUrl: config.shareBaseUrl,
      share: {
        visitor: async (c) => {
          const signIn = await readShareSignIn(c, shareAuth, shareCookie);
          return signIn
            ? {
                sub: signIn.session.sub,
                email: signIn.session.emailVerified
                  ? signIn.session.email
                  : null,
                shareSession: signIn.id,
              }
            : null;
        },
        alive: async (id) => (await shareAuth.getSession(id)) !== null,
        end: (id) => shareAuth.endSession(id),
        loginPath: (next) => loginPath(next),
        logoutPath: "/auth/logout",
        logoutUrl: (next) => shareAuth.logoutUrl(next),
      },
      platform: {
        issuers: [
          ...addresses.all.map((set) =>
            keycloakRealmUrl(set, config.keycloakRealm),
          ),
          `${config.keycloakUrl}/realms/${config.keycloakRealm}`,
        ],
        isApiKey: isApiKeyToken,
      },
      oauth: {
        issuer: keycloakRealmUrl(addresses.public, config.keycloakRealm),
        keys: environmentTokenKeys,
      },
      ensureReady: (agentId, opts) => agentsRepo.ensureReady(agentId, opts),
      stampActivity: (agentId) =>
        agentsRepo.patchAnnotation(
          agentId,
          LAST_ACTIVITY_KEY,
          new Date().toISOString(),
        ),
      namespace: config.namespace,
      brandName: config.brand.name,
      agentOfKey: async (key) => {
        const found = await agentKeys.access.resolve(key);
        return found ? { agentId: found.agentId } : null;
      },
    });
  await periodicJobs.register(
    "login-testimonial-photos-sweep",
    3_600_000,
    async () => {
      const removed = await sweepTestimonialPhotos(
        loginTestimonials.photos,
        await loginTestimonials.photoIds(),
      );
      if (removed > 0)
        getLogger().info({ removed }, "login_testimonial_photos.swept");
    },
  );
  const sessionPresence = createSessionPresence(liveAgentsRepo, sharedRedis);
  await periodicJobs.register("session-presence-reconcile", 60_000, () =>
    sessionPresence.reconcile(),
  );

  const l7PromotionReconcile = createL7PromotionReconcile(
    db,
    readsRows(config.agentStore)
      ? {
          l7Hosts: createControlAgentL7HostsPort(db),
          listAgentL7State: async () => {
            const own = await ownEgressAgentIds(db)();
            return (await readAgentRows(db)).map((row) => ({
              agentId: row.agent.id,
              current: row.hosts,
              ...(row.agent.environmentOf && !own.has(row.agent.id)
                ? { environmentOf: row.agent.environmentOf }
                : {}),
            }));
          },
        }
      : createK8sAgentL7Source(k8sClient),
    (m) => getLogger().info(`[l7-reconcile] ${m}`),
  );
  await periodicJobs.register(
    "l7-promotion-reconcile",
    5 * 60_000,
    async () => {
      const { drifted, failed } = await l7PromotionReconcile();
      if (drifted > 0 || failed > 0)
        getLogger().warn(
          `[l7-reconcile] re-projected ${drifted} drifted agent(s), ${failed} failed`,
        );
    },
  );

  /* UNIT_BOUNDARY_DESCRIPTION: the `dam` skill this image carries, the one the api-server serves to a person's own agent; the DAM Connection writes these same files into an Agent. */
  const damSkill = (readAgentSkill(config.agentSkillPath)?.files ?? []).map(
    (file) => ({
      path: file.path,
      content: new TextDecoder().decode(file.bytes),
    }),
  );
  const resolveAgentOwner = async (agentId: string) =>
    (await agentsRepo.get(agentId).catch(() => null))?.owner ?? null;
  const featuresRepo = createFeaturesRepository(db);
  const ownerRequestsMode = config.featureModes["slack-owner-requests"];
  /* UNIT_BOUNDARY_DESCRIPTION: whether an owner has owner requests in Slack on: the install's mode decides, and in `user` the person's own switch, which is off where nothing is stored. Off, the owner gets the behavior from before the feature: no card, no hold on a Slack turn, the agent text that does not mention Slack, the runtime's own wait for a prompt nobody watches, and the earlier approve-once rule. */
  const ownerRequestsOnFor = async (ownerSub: string): Promise<boolean> => {
    if (ownerRequestsMode !== "user") return ownerRequestsMode === "on";
    const stored = await featuresRepo.listEnabled(ownerSub);
    return stored["slack-owner-requests"] === true;
  };
  const ownerRequestsAvailable = ownerRequestsMode !== "off";
  const resolveAgentName = async (agentId: string) =>
    (await agentsRepo.getLive(agentId, undefined))?.name ?? null;
  const resolveWebSearchControl = async (agentId: string) =>
    (await agentsRepo.getLive(agentId, undefined))?.spec.webSearchControl ===
    true;

  const runtimeDelivery = composeRuntimeDelivery({
    db,
    namespace: config.namespace,
    damSkill,
    mcpToolTimeoutSeconds: config.approvalHoldSeconds,
    permissionWaitMs: async (ownerSub) =>
      (await ownerRequestsOnFor(ownerSub))
        ? config.approvalHoldSeconds * 1000
        : undefined,
    bullConnection,
    agentRunningPort: {
      isRunning: (agentId) => agentsRepo.isReady(agentId),
    },
    snapshotWriter: createHarnessConfigSnapshotWriter({
      db,
      resolveOwner: resolveAgentOwner,
    }),
    harnessServerUrl: config.harnessServerUrl,
    telemetryEnv: harnessCatalog.telemetryEnv,
    resolveOwner: resolveAgentOwner,
    resolveAgentName,
    resolveWebSearchControl,
    platformWebSearch: config.webSearchApiKey !== null,
    resolveEvent: async (agentId, event) => {
      const paired = await resolveInitializationPair(agentId, event);
      const released = paired && (await holdForEgress(agentId, paired));
      return released && resolveInvocationStart(agentId, released);
    },
    deliveryConcurrency: config.runtimeDeliveryConcurrency,
  });
  deliverOnReady = async (agentId) => {
    if (!(await runtimeDelivery.contributionsProgress(agentId)).settled)
      await runtimeDelivery.queue.enqueue(agentId);
  };
  const subPseudonymizer = createSubPseudonymizer(config.activityHmacKey);
  const resolveProfile = composeProfileResolver(db, subPseudonymizer);
  /* UNIT_BOUNDARY_DESCRIPTION: the saved chat default as the row holds it, read
   * without a run's resolution and without asking the runtime, which answers
   * nothing until a new machine has started. */
  const sessionPairRepo = createSessionPairRepo(db, resolveProfile);

  const capabilitiesOf = async (agentId: string) =>
    (await runtimeDelivery.agentsRuntimeRepo.get(agentId))
      ?.runtimeCapabilities ?? null;
  /* UNIT_BOUNDARY_DESCRIPTION: the owner's catalog for one agent's Connections, the same listing the picker offers, and the settings a run's payload carries: the one place the server derives the native subagent keys (D193B). */
  const ownerCatalogOf = async (agentId: string) => {
    const owner = await resolveAgentOwner(agentId);
    return owner === null
      ? { providers: [] }
      : connectionsServiceFor(owner).modelCatalog(agentId);
  };
  /* UNIT_BOUNDARY_DESCRIPTION: bound below, once the Connections services exist, and asked for only where the deployment offers its shared CurveBender; a run for an Agent holding no provider kicks it and reports itself as still setting up. */
  let grantSharedCurveBender: (agentId: string) => Promise<void> = async () =>
    undefined;
  const sharedCurveBenderConfigured = config.curveBenderDeployment !== null;
  const firePair = composeFirePair({
    db,
    catalog: harnessCatalog,
    ownerCatalog: ownerCatalogOf,
    resolveProfile,
    getCapabilities: capabilitiesOf,
    specHarness: async (agentId) =>
      (await agentsRepo.get(agentId))?.spec.harness,
    ...(sharedCurveBenderConfigured && {
      onNoProvider: (agentId) => void grantSharedCurveBender(agentId),
    }),
  });
  /* UNIT_BOUNDARY_DESCRIPTION: the one helper every path that builds a run's payload uses, so a channel fallback, a schedule following its default and the defaults event cannot skip the derivation (D193B). */
  const runBoundary = createRunBoundary({
    inputsOf: async (agentId) => ({
      capabilities: await capabilitiesOf(agentId).catch(() => null),
      catalog: await ownerCatalogOf(agentId).catch(() => null),
    }),
    resolvePair: firePair,
  });
  let convertDefault: (agentId: string) => Promise<unknown> = async () => {};
  const resolveInvocationStart = createInvocationStartAdapter(db, (msg) =>
    getLogger().warn(msg),
  );
  const egressWaitingOf = childEgressWaiting(db);
  const holdForEgress = createInvocationEgressHoldAdapter(db, egressWaitingOf);
  /* UNIT_BOUNDARY_DESCRIPTION: why a sub-agent has not started, for its driver and for the reason it fails with if it never does: its owner's memory is full, or a network rule its driver set at launch waits for the owner. */
  const startWaitReason = async (agentId: string): Promise<string | null> => {
    const wait = startWaitOf(agentsRepo.peekCached(agentId));
    if (wait) return wait;
    const waiting = await egressWaitingOf(agentId);
    return waiting.length > 0
      ? `It waits for your owner to answer the network rules you set for it: ${[...new Set(waiting.map((w) => w.host))].join(", ")}.`
      : null;
  };
  startChildEgressAnsweredSaga((childId) => {
    void runtimeDelivery.queue.enqueue(childId).catch((err: unknown) => {
      getLogger().warn(
        `[invocation-egress-hold] ${childId}: redelivery after the owner's answer not queued: ${formatError(err)}`,
      );
    });
  });
  const resolveInitializationPair = createInitializationPairResolver({
    firePair: async (agentId, preferred) => {
      await convertDefault(agentId);
      return firePair(agentId, "chat", preferred);
    },
    log: (msg) => getLogger().warn(msg),
  });
  const outcomePairFields = async (
    agentId: string,
  ): Promise<Record<string, unknown>> =>
    sessionPairFields(
      await firePair(agentId, "chat", {}).catch((err: unknown) => {
        if (!isNoDefaultModelError(err)) throw err;
        getLogger().info(
          { err, agentId },
          "outcome turn: no saved default to run it on",
        );
        return null;
      }),
    );
  await periodicJobs.register("starter-kits-refresh", 600_000, () =>
    starterKitsRefresh.run(),
  );
  void starterKitsRefresh
    .run()
    .catch((err: unknown) =>
      getLogger().warn({ err }, "starter kits: initial refresh failed"),
    );

  await periodicJobs.register("runtime-outbox-sweep", 60_000, () =>
    runtimeDelivery.sweep.tick(),
  );
  const onboardingChecklists = createOnboardingChecklistRepository(db);

  let deliverSatelliteOutcome: (
    agentId: string,
  ) => Promise<boolean> = async () => false;
  const satellitesBoot = composeSatellitesModule({
    db,
    redis: sharedRedis,
    bus: redisBus,
    blobs: createRedisBlobHandoff(sharedRedis),
    maxConcurrentCeiling: config.satelliteMaxConcurrentCeiling,
    ownerOf: (agentId) => agentsRepo.getOwner(agentId),
    agentName: async (agentId) => (await agentsRepo.get(agentId))?.name ?? null,
    isAgentOwnedBy: (agentId, ownerSub) =>
      agentsRepo.isOwnedBy(agentId, ownerSub),
    spillLog: async (agentId, ref, output) => {
      try {
        return await createAgentWorkspaceFiles(agentId, config.namespace).write(
          {
            path: `.dam/satellite-jobs/${ref.replace("#", "-")}.log`,
            bytes: Buffer.from(output, "utf8"),
            contentType: "text/plain",
          },
        );
      } catch {
        return null;
      }
    },
    deliverOutcome: async ({ agentId }) => {
      await deliverSatelliteOutcome(agentId);
    },
  });

  const outcomeDeliveryDeps = {
    repo: satellitesBoot.repo,
    pairFields: outcomePairFields,
    bump: (
      agentId: string,
      events: Parameters<typeof runtimeDelivery.runtimeMutator.bump>[1],
    ) => runtimeDelivery.runtimeMutator.bump(agentId, events),
    enqueue: (agentId: string) =>
      runtimeDelivery.runtimeMutator.enqueueAfterCommit(agentId),
    wakeUnlessStopped: (agentId: string) =>
      agentsRepo.wakeUnlessStopped(agentId),
    spillLog: satellitesBoot.spillLog,
    log: (msg: string) => {
      process.stderr.write(`${msg}\n`);
    },
  };
  deliverSatelliteOutcome = createOutcomeDelivery(outcomeDeliveryDeps);
  await periodicJobs.register("satellite-lease-sweep", 60_000, () =>
    satellitesBoot.sweepLeases().then(() => undefined),
  );
  await periodicJobs.register("satellite-file-summary", 60_000, () =>
    satellitesBoot.fileChannel.flushSummary(),
  );
  const retrySatelliteOutcomes = createOutcomeWakeRetry(
    outcomeDeliveryDeps,
    deliverSatelliteOutcome,
  );
  await periodicJobs.register("satellite-outcome-wake-retry", 3_600_000, () =>
    retrySatelliteOutcomes().then(() => undefined),
  );

  const contributionsProgressPort = {
    status: runtimeDelivery.contributionsStatus,
    statusMany: runtimeDelivery.contributionsStatusMany,
    progress: runtimeDelivery.contributionsProgress,
    retryWorkspaceMutation: runtimeDelivery.retryWorkspaceMutation,
  };
  const secretStore = createKubernetesSecretStore({ k8s: k8sClient });

  const OAUTH_FLOW_TTL_MS = 10 * 60 * 1000;
  const SLACK_INSTALL_HANDOFF_TTL_MS = 24 * 60 * 60 * 1000;
  const connectionsBoot = composeConnectionsAtBoot({
    db,
    shareBaseUrl: config.shareBaseUrl,
    damBaseUrl: config.apiserverUrl,
    brandName: config.brand.name,
    damSkill,
    curveBenderDeployment: config.curveBenderDeployment !== null,
    e2eEnabled: config.e2eEnabled,
    secretStore,
    pendingFlowStore: createRedisTtlStore(
      sharedRedis,
      "oauth:connections",
      OAUTH_FLOW_TTL_MS,
    ),
    secretRequestStores: {
      pending: createRedisTtlStore(
        sharedRedis,
        "connections:secret-request",
        SECRET_REQUEST_TTL_MS,
      ),
      outcomes: createRedisTtlStore(
        sharedRedis,
        "connections:secret-request-outcome",
        SECRET_REQUEST_TTL_MS,
      ),
    },
    operatorCredentials: {
      ...(config.defaultGithubClientId && config.defaultGithubClientSecret
        ? {
            github: {
              clientId: config.defaultGithubClientId,
              clientSecret: config.defaultGithubClientSecret,
              ...(config.defaultGithubAppSlug
                ? { appSlug: config.defaultGithubAppSlug }
                : {}),
            },
          }
        : {}),
      githubEnterprise: {
        ...(config.defaultGithubEnterpriseHost
          ? { host: config.defaultGithubEnterpriseHost }
          : {}),
        ...(config.defaultGithubEnterpriseClientId
          ? { clientId: config.defaultGithubEnterpriseClientId }
          : {}),
        ...(config.defaultGithubEnterpriseClientSecret
          ? { clientSecret: config.defaultGithubEnterpriseClientSecret }
          : {}),
        ...(config.defaultGithubEnterpriseAppSlug
          ? { appSlug: config.defaultGithubEnterpriseAppSlug }
          : {}),
        hosts: config.defaultGithubEnterpriseHosts,
        retiredHosts: config.defaultGithubEnterpriseRetiredHosts,
      },
      ...(config.defaultSlackClientId && config.defaultSlackClientSecret
        ? {
            slack: {
              clientId: config.defaultSlackClientId,
              clientSecret: config.defaultSlackClientSecret,
            },
          }
        : {}),
    },
  });
  const damKeyFor = (ownerId: string) =>
    damKeyPortOf(apiKeysModule, ownerId, config.brand.name);
  const connectionsServiceFor = (ownerId: string) =>
    composeConnectionsForOwner({
      ownerId,
      db,
      mirroredChildren: childrenMirroringConnections(db),
      connectionChildren: childrenTakingConnections(db),
      parentOf: connectionsParentOf(db),
      templates: connectionsBoot.templates,
      oauthEngine: connectionsBoot.oauthEngine,
      githubAppEngine: connectionsBoot.githubAppEngine,
      s3CredentialProbe: connectionsBoot.s3CredentialProbe,
      providerKeyProbe: connectionsBoot.providerKeyProbe,
      secretStore,
      runtimeMutator: runtimeDelivery.runtimeMutator,
      agentsRepo,
      connectionRulesSync: createConnectionRulesSyncAdapter(db),
      oauthCallbackUrl: oauthCallbackUrl(config.uiBaseUrl),
      brandName: config.brand.name,
      curveBenderDeploymentKey: config.curveBenderDeployment?.apiKey ?? null,
      harnesses: harnessCatalog,
      providerModelCatalog: connectionsBoot.providerModelCatalog,
      damKey: damKeyFor(ownerId),
      mcpToolLister: connectionsBoot.mcpToolLister,
    });
  await periodicJobs.register("oauth-refresh", 60_000, () =>
    connectionsBoot.refreshLoop.tickOnce(),
  );
  await periodicJobs.register("api-key-revocation-sweep", 60_000, async () => {
    const swept = await apiKeysModule.sweepRevocations();
    if (swept > 0)
      getLogger().info(`api-key revocation sweep: ${swept} key(s) revoked`);
  });
  await periodicJobs.register(
    "github-child-connection-conversion",
    3_600_000,
    async () => {
      await convertGitHubChildConnections({
        db,
        serviceFor: connectionsServiceFor,
        log: (message) => getLogger().info(message),
      });
    },
  );
  await periodicJobs.register(
    "connection-account-label-backfill",
    3_600_000,
    () => connectionsBoot.accountLabelBackfill.tickOnce(),
  );

  const { service: termsService, isAcceptedPort: isTermsAccepted } =
    composeTermsModule({
      db,
      version: config.terms.version,
      text: config.terms.text,
      signUps: config.signUps,
    });

  const fakeSlackGateway =
    config.e2eEnabled && !config.slackAppToken
      ? createFakeSlackGateway()
      : undefined;
  const fakeSlackRotation = fakeSlackGateway
    ? createFakeSlackTokenRotation()
    : undefined;

  const { service: e2eService } = composeE2eModule({
    namespace: config.namespace,
    slack: fakeSlackGateway,
    linkSlackUser: (slackUserId, keycloakSub, teamId) =>
      upsertIdentityLink(db)("slack", slackUserId, keycloakSub, teamId),
    ...(fakeSlackGateway && fakeSlackRotation
      ? {
          slackInstalls: {
            record: (install) => slackInstalls.record(install),
            importHelmToken: (teamId, token) =>
              slackInstalls.importHelmToken(teamId, token),
            renewAll: () => slackInstalls.renewAll(),
            resolveBotToken: (teamId) => slackInstalls.resolveBotToken(teamId),
            forgetBotToken: (teamId) => slackInstalls.forgetBotToken(teamId),
            rotation: fakeSlackRotation,
          },
        }
      : {}),
  });

  const publicAgentPage = composePublicAgentPage({
    db,
    repo: agentsRepo,
    userDirectory,
    log: (m) => getLogger().warn(`[public-agent-profile] ${m}`),
  });
  const publicAgentProfileSub = publicAgentPage.startSaga();
  const agentKeysSub = agentKeys.startSaga();
  await periodicJobs.register("agent-keys-issue", 30 * 60_000, async () => {
    const issued = await agentKeys.issueAll();
    if (issued > 0)
      getLogger().info(
        { issued },
        "agent-keys: Agents checked for their Environments access",
      );
  });
  const attachFirstProviderSub = startAttachFirstProviderSaga(
    async (owner, connectionId) =>
      attachProviderToBareAgents(
        connectionsServiceFor(owner),
        harnessCatalog,
        await agentsRepo.list(owner),
        connectionId,
      ),
  );
  sweepManagedConnections(
    () => listManagedConnectionOwners(db),
    connectionsServiceFor,
  ).catch((err: unknown) =>
    getLogger().error(
      { reason: formatError(err) },
      "connections.managed_provider_sweep_failed",
    ),
  );
  const publicAgentPageService = publicAgentPage.service;
  await periodicJobs.register(
    "public-agent-profile-reconcile",
    60 * 60_000,
    async () => {
      const { deleted, failed } =
        await publicAgentPage.reconcileService.reconcile();
      if (deleted > 0 || failed > 0)
        getLogger().info(
          `[public-agent-profile] marked ${deleted} profile(s) deleted, ${failed} failed`,
        );
    },
  );
  const agentSkillsRepo = createAgentSkillsRepository(db);
  const kbShareAutoRefresh = startKbShareSync({
    db,
    namespace: config.namespace,
  });
  const usageMetrics = composeUsageMetricsModule({
    meter: metrics.getMeter("platform-apiserver"),
    stateCounts: createStateCountsRepository(db),
    harnessOf: (agentId) => {
      const agent = agentsRepo.peekCached(agentId);
      return agent
        ? { agent: "resolved", harness: agent.spec.harness }
        : { agent: "unresolved" };
    },
    knownHarnesses: new Set([
      ...Object.keys(config.harnesses.catalog),
      ...(await templatesRepo.list()).flatMap((t) => t.spec.harness ?? []),
    ]),
    now: () => Date.now(),
  });
  usageMetrics.start();
  const seedSources = parseSeedSources(config.skillSourcesSeed);

  const usage = composeUsageModule({
    db,
    subPseudonymizer,
    activityTrackingEnabled: config.activityTrackingEnabled,
    inspectorRole: config.keycloakInspectorRole ?? "",
    listK8sAgents: async () => {
      const agents = readsRows(config.agentStore)
        ? await agentStateCache.list()
        : await k8sClient.listCustomObjects(AGENTS_PLURAL);
      return agents
        .filter((a) => a.metadata?.name && a.metadata?.labels?.[LABEL_OWNER])
        .map((a) => {
          const annotations = a.metadata?.annotations ?? {};
          const kitRef = annotations[ANN_STARTER_KIT];
          return {
            id: a.metadata!.name!,
            owner: a.metadata!.labels![LABEL_OWNER]!,
            starterKit: kitRef ? (parseKitRef(kitRef)?.kitId ?? null) : null,
            onboardedAt: annotations[ANN_STARTER_KIT_ONBOARDED] ?? null,
          };
        });
    },
    listLiveAgents: () => agentStateCache.list(),
    agentSizing: {
      slot: {
        cpu: config.agentDefaultCpuLimit,
        memory: config.agentDefaultMemoryLimit,
      },
      defaultStorage: config.agentDefaultStorageSize,
      idleTimeoutMinutes: config.agentIdleTimeoutMinutes,
    },
  });
  usage.start();
  if (config.activityTrackingEnabled) {
    await periodicJobs.register(
      "activity-retention",
      7 * 24 * 60 * 60 * 1000,
      () => usage.retentionTick(),
    );
  }

  const audit = composeAuditModule();
  audit.start();

  const gettingStarted = composeGettingStartedModule({
    db,
    ownedAgentIds: async (owner) =>
      (await agentsRepo.list(owner)).map((a) => a.id),
  });
  gettingStarted.start();

  const sidebarOrder = composeSidebarOrderModule({ db });
  const sessionPins = composeSessionPinsModule({
    db,
    attentionItemsOf: composeAttentionItemsOf(db),
  });

  const caseStudies = composeCaseStudiesModule({
    db,
    inspectorRole: config.keycloakInspectorRole ?? "",
    retentionDays: config.caseStudiesRetentionDays,
    graceDays: config.caseStudiesTombstoneGraceDays,
  });
  const clickhouseClient = config.clickhouseUrl
    ? createClickHouseClient({
        url: config.clickhouseUrl,
        username: config.clickhouseUser,
        password: config.clickhousePassword,
        database: config.clickhouseDatabase,
        max_open_connections: 20,
      })
    : null;
  const telemetryReader = clickhouseClient
    ? createClickhouseTelemetryReader(clickhouseClient)
    : null;
  const { converter: defaultConverter, helloSaga: defaultConversionSaga } =
    composeDefaultConverter({
      db,
      namespace: config.namespace,
      catalog: harnessCatalog,
      resolveProfile,
      resolveProfileOn: composeProfileResolverOn(subPseudonymizer),
      boundary: runBoundary,
      getCapabilities: async (agentId) =>
        (await runtimeDelivery.agentsRuntimeRepo.get(agentId))
          ?.runtimeCapabilities ?? null,
      specHarness: async (agentId) =>
        (await agentsRepo.get(agentId))?.spec.harness,
      kitDefaultModel: async (agentId) =>
        (await agentsRepo.get(agentId))?.starterKitDefaultModel ?? null,
      modelsRanBy: async (agentId, hours) =>
        telemetryReader
          ? telemetryReader.modelsRanBy([agentId], { hours })
          : [],
      movedToNewImage: async (agentId) =>
        (await agentsRepo.get(agentId))?.imageUpdateFrom !== undefined,
      isRunning: (agentId) => agentsRepo.isReady(agentId),
      wake: (agentId) => agentsRepo.wakeIfHibernated(agentId),
      lastHelloAt: async (agentId) =>
        (
          await runtimeDelivery.agentsRuntimeRepo.get(agentId)
        )?.runtimeLastHelloAt?.getTime() ?? null,
      ownerOf: async (agentId) => (await agentsRepo.get(agentId))?.owner,
      runtimeMutator: runtimeDelivery.runtimeMutator,
      log: (msg) => getLogger().info(msg),
    });
  convertDefault = (agentId) => defaultConverter.convert(agentId);
  const sharedCurveBender = composeSharedCurveBender({
    db,
    enabled: sharedCurveBenderConfigured,
    catalog: harnessCatalog,
    resolveProfile,
    resolveProfileOn: composeProfileResolverOn(subPseudonymizer),
    getCapabilities: capabilitiesOf,
    specHarness: async (agentId) =>
      (await agentsRepo.get(agentId))?.spec.harness,
    ownerCatalog: ownerCatalogOf,
    /* UNIT_BOUNDARY_DESCRIPTION: the one call the UI's Try now makes, so a granted Agent holds the shared CurveBender as it holds any provider, and its owner's Connection is reconciled first in case it was never created. */
    grant: async (agentId) => {
      const owner = (await agentsRepo.get(agentId))?.owner;
      if (!owner) return false;
      const connections = connectionsServiceFor(owner);
      await connections.reconcileManagedConnections();
      const shared = (await connections.listConnections()).find(
        (c) => c.templateId === CURVE_BENDER_DEPLOYMENT_TEMPLATE_ID,
      );
      if (!shared) return false;
      await connections.updateAgentConnections(agentId, {
        grant: [shared.id],
        revoke: [],
      });
      return true;
    },
    boundary: runBoundary,
    runtimeMutator: runtimeDelivery.runtimeMutator,
    log: (msg) => getLogger().info(msg),
  });
  grantSharedCurveBender = sharedCurveBender.grant;
  defaultConversionSaga.add(sharedCurveBender.helloSaga);

  const kitUpdateNudge = createKitUpdateNudge({
    pending: async (agentId) =>
      (await agentsRepo.get(agentId))?.kitUpdatePending ?? null,
    marks: createKitUpdateMarks(agentsRepo),
    listSessions: createSessionListReader(config.namespace),
    lastReply: createTurnReplyReader(config.namespace),
    send: (agentId, payload) =>
      runtimeDelivery.sessionMessages.send(agentId, payload),
  });
  const sessionWatcher = composeSessionWatcher({
    db,
    namespace: config.namespace,
    listAgents: () => agentsRepo.list(),
    onTurnEnded: (agentId, sessionId) => {
      void kitUpdateNudge
        .turnEnded(agentId, sessionId)
        .catch((err: unknown) => {
          getLogger().warn(
            `[kit-update] no reminder for ${agentId}: ${formatError(err)}`,
          );
        });
    },
    onSessionsGone: (agentId, sessionIds) => {
      void sessionPins
        .deleteSessions(agentId, sessionIds)
        .catch((err: unknown) => {
          getLogger().warn(
            `[session-pins] pins of gone sessions on ${agentId} kept: ${formatError(err)}`,
          );
        });
    },
    log: (m) => getLogger().warn(`[attention] ${m}`),
  });

  const agentEditors = composeAgentEditors(db);
  const liveEventsModule = composeLiveEventsModule({
    bus: redisBus,
    editorsOf: agentEditors.editorsOf,
    log: (m) => getLogger().warn(`[live-events] ${m}`),
    k8s: k8sClient,
    onAgentChanged: (agentId) => {
      sessionWatcher.agentsChanged();
      const cached = agentStateCache.peekCached(agentId);
      if (cached) resourceAlerts.agentChanged(parseInfraAgent(cached));
    },
  });
  liveEventsModule.start();
  // UNIT_BOUNDARY_DESCRIPTION: after the switch the hints come from the row feed, through the cache's
  // UNIT_BOUNDARY_DESCRIPTION: observe hook, because the custom resources are frozen and the watch has nothing
  // UNIT_BOUNDARY_DESCRIPTION: to watch (and no `watch` verb). In CR mode the watch is the source.
  agentHint = readsRows(config.agentStore)
    ? (agentId, ownerSub) => liveEventsModule.agentChanged(agentId, ownerSub)
    : () => {};
  const agentWatchRole: LeaderRole = {
    name: "live-events-agent-watch",
    onAcquired: readsRows(config.agentStore)
      ? () => {}
      : () => liveEventsModule.startAgentWatch(),
    onLost: () => liveEventsModule.stopAgentWatch(),
  };

  const sessionWatcherRole: LeaderRole = {
    name: "attention-watcher",
    onAcquired: () => sessionWatcher.start(),
    onLost: () => sessionWatcher.stop(),
  };

  const loopGuardDrops = createSlackLoopGuardDropsRepository(db);
  const { agents: systemAgents } = composeAgentsModule({
    cleanupHooks: [],
    readSlackLoopGuardDrops: (ids) => loopGuardDrops.readMany(ids),
    install: agentsInstallSettings(config),
    api,
    resolveSlackWorkspace: (slackChannelId) =>
      resolveSlackWorkspace(slackChannelId),
    agentStateCache,
    agentStore: { authority: config.agentStore },
    namespace: config.namespace,
    agentIdleTimeoutMinutes: config.agentIdleTimeoutMinutes,
    agentDefaultLimits: {
      cpu: config.agentDefaultCpuLimit,
      memory: config.agentDefaultMemoryLimit,
    },
    owner: undefined,
    editorEmail: null,
    resolveUserEmail: (sub) => userDirectory.resolveBySub(sub),
    db,
    readTemplateSpec: async () => null,
    runtimeMutator: runtimeDelivery.runtimeMutator,
    contributionsProgress: contributionsProgressPort,
    onboardingChecklists,
  });

  const identityLinkService = createIdentityLinkService({
    findByExternalUser: findIdentityByExternalUser(db),
    findExternalUsers: findExternalUsersByIdentity(db),
    findExternalLinks: findExternalLinksByIdentity(db),
    upsert: upsertIdentityLink(db),
    delete: deleteIdentityLink(db),
  });

  const ownerRequestCards = createOwnerRequestCardsRepository(
    db,
    ownerRequestsAudience(ownerRequestsMode),
  );
  const ownerCardReach = createOwnerCardReach({
    enabledFor: ownerRequestsOnFor,
    signedInSlackLinksOf: async (ownerSub) =>
      (await identityLinkService.externalLinksOf("slack", ownerSub)).filter(
        (link) => link.source === "oauth",
      ),
    installs: listSlackInstalls(db),
  });

  const pendingSlackOAuthFlows = createRedisTtlStore<SlackOAuthPending>(
    sharedRedis,
    "oauth:slack",
    OAUTH_FLOW_TTL_MS,
  );
  const pendingSlackLinkConfirms = createRedisTtlStore<SlackLinkConfirm>(
    sharedRedis,
    "oauth:slack-link-confirm",
    OAUTH_FLOW_TTL_MS,
  );
  const pendingTelegramOAuthFlows = createRedisTtlStore<TelegramOAuthPending>(
    sharedRedis,
    "oauth:telegram",
    OAUTH_FLOW_TTL_MS,
  );
  const telegramBindFlows = config.telegramBotToken
    ? createFlowStore<TelegramPendingBind>({
        store: createRedisTtlStore(
          sharedRedis,
          "bind:telegram",
          OAUTH_FLOW_TTL_MS,
        ),
      })
    : undefined;
  const slackBindFlows = createFlowStore<SlackPendingBind>({
    store: createRedisTtlStore(sharedRedis, "bind:slack", OAUTH_FLOW_TTL_MS),
  });
  const slackOauthCallbackUrl = `${config.uiBaseUrl}/api/slack/oauth/callback`;
  const telegramOauthCallbackUrl = `${config.uiBaseUrl}/api/telegram/oauth/callback`;

  const pendingSlackInstalls = createRedisTtlStore<SlackInstallPending>(
    sharedRedis,
    "install:slack",
    SLACK_INSTALL_HANDOFF_TTL_MS,
  );
  const slackTokenRotation: SlackTokenRotation =
    fakeSlackRotation ??
    (config.slackClientId && config.slackClientSecret
      ? createSlackTokenRotation({
          clientId: config.slackClientId,
          clientSecret: config.slackClientSecret,
        })
      : noSlackTokenRotation);
  const listActiveSlackWorkspaces = async () =>
    (await listSlackInstalls(db)())
      .filter((i) => i.credentialState === "active")
      .map((i) => i.teamId);
  const slackInstalls = createSlackInstallService({
    find: findSlackInstall(db),
    list: listSlackInstalls(db),
    claimUnscopedBindings: claimUnscopedSlackBindings(db),
    upsert: upsertSlackInstall(db),
    setState: setSlackCredentialState(db),
    secrets: secretStore,
    installLock: createXactLock(db),
    rotation: slackTokenRotation,
    exchangeLongLivedTokens:
      config.slackTokenRotation || fakeSlackRotation !== undefined,
  });

  const chatSdkDatabaseUrl = config.databaseCaCertPath
    ? `${config.databaseUrl}${config.databaseUrl.includes("?") ? "&" : "?"}sslrootcert=${config.databaseCaCertPath}`
    : config.databaseUrl;
  const chatSdkState = config.telegramBotToken
    ? createPostgresState({ url: chatSdkDatabaseUrl, keyPrefix: "chat-sdk" })
    : undefined;

  const invocationDriverResolution = createDriverResolutionAdapter(db);
  const payerOf = async (agentId: string) =>
    (await invocationDriverResolution.resolveRoot(agentId)) ?? agentId;

  const assistantsRepo = createAssistantsRepository(db);
  const { sessionDirectory, retentionTick: sessionDirectoryRetentionTick } =
    composeSessionDirectory(
      db,
      createAssistantUsageMarker({ repo: assistantsRepo }),
    );
  const spend = composeSpendSystem({
    db,
    redis: sharedRedis,
    meter: metrics.getMeter("platform-apiserver"),
    priceOverrides: config.spendPriceOverrides,
    platformSearchDollars: config.webSearchPricePerSearch,
    owners: {
      ownerOf: async (agentId) =>
        (await agentsRepo.resolveIdentity(agentId))?.owner ?? null,
    },
    payers: { payerOf },
    questions: createSpendQuestionStore(db),
    connections: createGrantedConnectionTemplates(db),
    users: {
      subByEmail: (email) => userDirectory.resolveByEmail(email),
      emailsBySub: (subs) => userDirectory.resolveManyBySub([...subs]),
    },
    defaultCeilingMicros: config.spendDefaultUserCeilingMicros,
    brandName: config.brand.name,
    connectionNames: createConnectionNames(db),
    agentNames: {
      namesOf: async (ownerSub) =>
        new Map(
          (await agentsRepo.list(ownerSub)).map((agent) => [
            agent.id,
            agent.name,
          ]),
        ),
    },
    invocationTasks: createInvocationTasksAdapter(db),
    sessions: sessionDirectory,
    subAgents: createSpawnSessionsAdapter(db),
    pricedConnections: createPricedConnections({ db, secretStore }),
    fetchImpl: outboundFetch,
  });
  await periodicJobs.register("spend-provider-prices", 60 * 60_000, () =>
    spend.readAllPrices(),
  );
  void spend
    .readPricesIfEmpty()
    .catch((err: unknown) =>
      getLogger().error(
        { reason: formatError(err) },
        "spend.first_price_read_failed",
      ),
    );
  void spend
    .repriceDeployPriced()
    .catch((err: unknown) =>
      getLogger().error(
        { reason: formatError(err) },
        "spend.start_reprice_failed",
      ),
    );
  await periodicJobs.register("spend-unrecorded-calls", 5 * 60_000, () =>
    spend.ingest.settleUnrecordedCalls(),
  );
  await periodicJobs.register("spend-stamped-calls", 5 * 60_000, () =>
    spend.ingest.bookStampedCalls(),
  );
  await periodicJobs.register(
    "spend-call-rows-retention",
    24 * 60 * 60 * 1000,
    () => spend.callRowsRetentionTick(),
  );
  const providerStatus = composeProviderStatus({
    redis: sharedRedis,
    connectedTemplates: listConnectionTemplateIds(db),
  });
  const providerStatusSaga = providerStatus.startSaga();
  await periodicJobs.register("provider-status-evaluate", 60_000, () =>
    providerStatus.service.evaluate(new Date()),
  );

  const spendQuestions = composeSpendLimitQuestions(db);
  const spendHold: SpendHoldGate = async ({
    agentId,
    connectionId,
    tellOwner,
  }) => {
    const payer = await payerOf(agentId);
    const hold = await spend.check.holdFor({
      payer,
      ...(connectionId ? { connectionId } : {}),
      ...(tellOwner ? { tellOwner } : {}),
    });
    if (hold === null) return null;
    await spendQuestions.ask({
      agentId: payer,
      ownerSub: hold.ownerSub,
      questions: hold.questions,
    });
    return hold.reason;
  };
  const channelSpendHold: ChannelSpendHold = async (agentId, tellOwner) => {
    const provider = (
      await firePair(agentId, "channel", {}).catch((err: unknown) => {
        if (isNoDefaultModelError(err)) return undefined;
        throw err;
      })
    )?.provider;
    return spendHold({
      agentId,
      ...(provider ? { connectionId: provider } : {}),
      ...(tellOwner ? { tellOwner } : {}),
    });
  };

  const channelRegistry: ChannelRegistry = {
    resolveSlackBindings: async (slackChannelId) => {
      const rows = await findSlackBindingsByChannelId(db)(slackChannelId);
      return rows
        .filter((row) => !row.postOnly)
        .map((row) => ({
          instanceName: row.agentId,
          owner: row.owner,
          teamId: row.teamId,
          ambient: row.ambient,
          history: row.history,
          isDefault: row.isDefault,
        }));
    },
    resolveSlackPostOnly: async (slackChannelId) => {
      const rows = await findSlackBindingsByChannelId(db)(slackChannelId);
      return rows
        .filter((row) => row.postOnly)
        .map((row) => ({
          instanceName: row.agentId,
          owner: row.owner,
          teamId: row.teamId,
        }));
    },
    resolveSlackChannelsByInstance: findSlackChannelsByAgent(db),
  };

  const helmAppToken = config.slackAppToken;
  const slackAppTokens = helmAppToken
    ? slackAppTokenSource({
        helmToken: helmAppToken,
        rotation: config.slackAppTokenRotation,
        createRotating: () =>
          createSlackAppTokenService({
            helmToken: helmAppToken,
            helmRefreshToken: config.slackAppRefreshToken,
            secrets: secretStore,
            lock: createXactLock(db),
            rotation: slackTokenRotation,
            spentRefreshTokens: createRedisSpentRefreshTokens(sharedRedis),
          }),
      })
    : null;

  const slackGatewayFactory = slackAppTokens
    ? () =>
        createBoltSlackGateway({
          resolveBotToken: slackInstalls.resolveBotToken,
          importHelmToken: slackInstalls.importHelmToken,
          renewTokens: slackInstalls.renewAll,
          forgetBotToken: slackInstalls.forgetBotToken,
          helmBotToken: config.slackBotToken,
          appToken: slackAppTokens.source,
          commandName: `/${config.brand.short}`,
          onCredentialRejected: slackInstalls.markRejected,
          companionAppIds: new Set(config.slackCompanionAppIds),
        })
    : fakeSlackGateway
      ? () => fakeSlackGateway
      : undefined;

  const channelFirePair = composeConvertingFirePair(defaultConverter, firePair);
  const channelPair = createChannelProfiles(
    db,
    resolveProfile,
    runBoundary,
  ).pair;
  const grantedTemplates = createGrantedConnectionTemplates(db);
  const channelProviderOutage = createChannelProviderOutage({
    channelPair,
    defaultPair: (agentId) =>
      channelFirePair(agentId, "channel").catch((err: unknown) => {
        if (isNoDefaultModelError(err)) return null;
        throw err;
      }),
    templateOf: grantedTemplates.templateOf,
    status: () => providerStatus.service.view(),
  });
  const makeAcpClient: AcpClientFactory = (instanceName) =>
    createAcpClient({
      namespace: config.namespace,
      instanceName,
      stallProbeMs: config.acpTurnStallProbeSeconds * 1000,
      firePair: (agentId) => channelFirePair(agentId, "channel"),
      runBoundary,
    });

  const agentApiClient = createAgentApiClient(config.namespace);
  const artifactPrompts = composeArtifactPromptDelivery({
    makeAcpClient,
    ensureReady: (agentId) => agentsRepo.ensureReady(agentId),
    spendHold: channelSpendHold,
    attendance: turnAttendance,
    db,
    resolveProfile,
    boundary: runBoundary,
  });
  const shareBridge = composeShareBridge({
    ensureReady: (agentId) => agentsRepo.ensureReady(agentId),
    agentApi: agentApiClient,
    prompts: artifactPrompts,
  });
  const kbShareServing = composeKbShareServing({
    db,
    store: artifacts,
    getAgent: (id) => agentStateCache.get(id),
    grepDeadlineMs: config.kbShareGrepDeadlineMs,
  });
  const brandIcon = createBrandIconRoutes();
  const agentFavicon = createAgentFavicon({
    getAgent: (id, owner) => agentsRepo.get(id, owner),
  });
  const shareHostGate = createByLinkHostGate(
    shareSignIns.map((signIn) => ({
      share: {
        baseUrl: signIn.set.shareBaseUrl,
        app: createShareHostApp({
          auth: createShareAuthRoutes({
            auth: signIn.auth,
            brandName: config.brand.name,
            sessionCookie: signIn.cookie,
          }),
          brandIcon,
          viewer: createShareViewerApp({
            viewer: shareViewer,
            auth: signIn.auth,
            sessionCookie: signIn.cookie,
            renderTokens: shareRenderTokens,
            relayTokens: shareRelayTokens,
            brandName: config.brand.name,
            uiBaseUrl: signIn.set.uiBaseUrl,
            contentBaseUrl: signIn.set.contentBaseUrl,
            shareBaseUrl: signIn.set.shareBaseUrl,
            bridge: shareBridge,
            agentFavicon,
          }),
          environments:
            signIn === publicShareSignIn ? environmentFrontDoor : null,
          kbMcp: kbShareServing,
        }),
      },
      content: {
        baseUrl: signIn.set.contentBaseUrl,
        app: createContentApp({
          viewer: shareViewer,
          renderTokens: shareRenderTokens,
          shareBaseUrl: signIn.set.shareBaseUrl,
        }),
      },
    })),
  );

  const webSearchProvider = composeWebSearchProvider(config.webSearchApiKey);

  const artifactLibraryFor: ArtifactLibraryFor = (owner, surface, opts) =>
    composeArtifactLibraryForOwner({
      db,
      artifacts,
      owner,
      surface,
      shareBaseUrl: config.shareBaseUrl,
      agentExists: opts?.agentExists,
      scope: opts?.scope,
      ensureReady: (agentId) => agentsRepo.ensureReady(agentId),
      agentApi: agentApiClient,
      prompts: artifactPrompts,
      validateChoice: opts?.validateChoice,
    }).artifactLibrary;

  const linkChannelArtifacts: LinkOutboundArtifacts = ({
    agentId,
    owner,
    surface,
    ownerDirectMessage,
    text,
  }) =>
    withChannelArtifactLinks(text, {
      surface,
      appArtifactUrl: (id) => `${config.uiBaseUrl}/artifacts/${id}`,
      lookup: (id) =>
        owner === null
          ? Promise.resolve(null)
          : artifactLibraryFor(owner, "mcp", {
              scope: { kind: "agent", agentId },
            }).get(id),
      ownerDirectMessage: async () => ownerDirectMessage,
    });

  const slackOwnedThreads = createSlackOwnedThreadsRepository(db);

  /* UNIT_BOUNDARY_DESCRIPTION: The DM Bridge's own record, and the worker's view
   * of it: a revoked pairing closes turns and delivery into that DM for that
   * Agent whatever a binding or a link still says, and an in-chat unbind
   * releases what the record settled — the threads its Sessions owned there and,
   * when nothing else is bound, that person's email pairing. A proven link and
   * every unrelated binding stay, which is why nothing here deletes by
   * conversation alone. */
  const slackDmBridges = createSlackDmBridgesRepository(db);
  const slackDmRevoker = createSlackDmRevoker({ bridges: slackDmBridges });
  const dmBridges: SlackDmBridgePort = {
    blocks: (agentId, teamId, dmChannelId) =>
      slackDmBridges.blocked(agentId, teamId, dmChannelId),
    releaseInChat: (args) => slackDmRevoker.releaseInChat(args),
    pendingInChat: (args) => slackDmRevoker.pendingInChat(args),
    closedFor: (agentId, slackChannelId) =>
      slackDmBridges.closedFor(agentId, slackChannelId),
  };

  /* UNIT_BOUNDARY_DESCRIPTION: whether one person may change something of
   * theirs from their Slack DM. The install's mode decides, except in `user`,
   * where their own switch does; off is the answer while the mode is `off`,
   * whatever they stored, and the same answer gates the hello, the prompt
   * sentence, the tool, the card and the click. */
  const slackDmActionsMode = config.featureModes["slack-dm-actions"];
  const slackDmActionsOnFor = async (ownerSub: string): Promise<boolean> => {
    if (slackDmActionsMode !== "user") return slackDmActionsMode === "on";
    const stored = await featuresRepo.listEnabled(ownerSub);
    return stored["slack-dm-actions"] === true;
  };
  const assistantOfOwner = async (sub: string): Promise<string | null> => {
    const row = await assistantsRepo.find(sub);
    if (row?.state !== "ready") return null;
    return (await agentsRepo.get(row.agentId, sub)) ? row.agentId : null;
  };
  const slackDmProposals = createSlackDmProposalsRepository(db);

  /* UNIT_BOUNDARY_DESCRIPTION: the owner's create defaults resolved read-only
   * into the plan the card promises — the profile it came from, the harness, its
   * model and settings, and the provider Connection — resolved without creating
   * anything, so a preview writes nothing. The create applies this plan as it
   * stands, and the click compares its fingerprint. */
  const slackDmChosenDefault = (ownerSub: string) =>
    newAgentDefault({
      repo: createProfilesRepository(db, subPseudonymizer),
      owner: ownerSub,
      catalog: harnessCatalog,
      sharedCurveBender: config.curveBenderDeployment !== null,
    });
  const slackDmPlanOf = async (
    ownerSub: string,
  ): Promise<DmCreatePlan | null> => {
    const chosen = await slackDmChosenDefault(ownerSub).catch(() => null);
    return chosen ? dmCreatePlanOf(chosen) : null;
    /* UNIT_BOUNDARY_DESCRIPTION: a plan the change cannot promise — a profile
     * naming a sub-agent of its own — is no plan, so the proposal is refused. */
  };

  const slackDmActionsPorts: Omit<SlackDmActionsPorts, "gateway"> | null =
    slackDmActionsMode === "off"
      ? null
      : {
          proposals: slackDmProposals,
          isOn: slackDmActionsOnFor,
          assistantOf: assistantOfOwner,
          /* UNIT_BOUNDARY_DESCRIPTION: the Bridge's own fresh proof of who controls
           * the account, read at proposal and again at the click. */
          ownsSlackAccount: (ownerSub, teamId, slackUserId) =>
            slackDm.ownsSlackAccount(ownerSub, { teamId, slackUserId }),
          /* UNIT_BOUNDARY_DESCRIPTION: the one link row of exactly this person in
           * exactly this workspace, with the incarnation its writers counted: an
           * unlink, a relink or a reassignment to another account, and a return to
           * the same owner, each move that counter, so an older card cannot
           * commit. */
          linkOf: async (ownerSub, teamId, slackUserId) => {
            const rows = await db
              .select({
                keycloakSub: identityLinks.keycloakSub,
                teamId: identityLinks.teamId,
              })
              .from(identityLinks)
              .where(
                and(
                  eq(identityLinks.provider, "slack"),
                  eq(identityLinks.externalUserId, slackUserId),
                ),
              )
              .limit(1);
            const row = rows[0];
            if (!row || row.keycloakSub !== ownerSub || row.teamId !== teamId)
              return null;
            return {
              generation: await readIdentityLinkGeneration(
                db,
                "slack",
                slackUserId,
              ),
            };
          },
          /* UNIT_BOUNDARY_DESCRIPTION: the assistant's live binding to this DM as
           * a generation of its exact owner, workspace, conversation, the row's
           * creation time and the Bridge's own state and reconnect count, so a
           * rebind or a reconnect leaves an older card unable to commit. */
          bindingOf: async (agentId, teamId, imId) => {
            const rows = await findSlackBindingsByChannelId(db)(imId);
            const row = rows.find(
              (binding) =>
                binding.agentId === agentId &&
                binding.teamId === teamId &&
                !binding.postOnly,
            );
            if (!row) return null;
            const bridge = await slackDmBridges.find(agentId, teamId, imId);
            return {
              generation: slackBindingGeneration({
                agentId,
                owner: row.owner,
                teamId,
                imId,
                createdAt: row.createdAt,
                bridge: bridge
                  ? { state: bridge.state, generation: bridge.generation }
                  : null,
              }),
            };
          },
          bridgeClosed: (agentId, teamId, imId) =>
            slackDmBridges.blocked(agentId, teamId, imId).catch(() => true),
          termsAccepted: isTermsAccepted,
          planOf: slackDmPlanOf,
          workspaceName: async (teamId) =>
            (await listSlackInstalls(db)()).find(
              (install) => install.teamId === teamId,
            )?.teamName ?? null,
          connectionsUrl: `${config.uiBaseUrl}/connections`,
          agentPageUrl: (agentId) =>
            agentPageUrl(config.uiBaseUrl, agentId, "channels"),
          /* UNIT_BOUNDARY_DESCRIPTION: the reserved Agent created with exactly the
           * stored plan, its persisted configuration checked before anything is
           * shared. An Agent that already exists is not reused: a re-click after
           * a failure stops and hands the owner to the web app, because only
           * there can they see what that Agent was granted in the meantime. */
          createAgent: async ({ ownerSub, agentId, name, purpose, plan }) => {
            const existing = await agentsRepo.get(agentId, ownerSub);
            if (existing) return { ok: false as const, reason: "exists" };
            try {
              const service = harnessAgentsServiceFor(ownerSub, undefined, {
                suppliedIdCreateOnly: true,
                newAgentDefault: async () => {
                  const chosen = await slackDmChosenDefault(ownerSub);
                  return chosen
                    ? {
                        name: chosen.profile?.name ?? null,
                        model: chosen.pair.model,
                        harness: chosen.pair.harness,
                        connectionId: chosen.connectionId,
                        bind: async () => null,
                      }
                    : null;
                },
                startPair: composeStartPair({
                  db,
                  subPseudonymizer,
                  owner: ownerSub,
                  ownerCatalog: () =>
                    connectionsServiceFor(ownerSub).modelCatalog(),
                }),
              });
              await service.create({
                id: agentId,
                name,
                description: purpose,
                harness: plan.harness as AgentCreateInput["harness"],
                model: plan.model,
                ...(plan.settings ? { settings: plan.settings } : {}),
                ...(plan.providerConnectionId
                  ? { providerConnectionId: plan.providerConnectionId }
                  : {}),
                noDefaultProvider: true,
              });
            } catch {
              /* UNIT_BOUNDARY_DESCRIPTION: the create may have written the Agent
               * before it failed, so this reports an outcome it cannot vouch for
               * instead of claiming nothing was made. */
              getLogger().warn({ agentId }, "slack.dm_action.create_failed");
              return { ok: false as const, reason: "uncertain" };
            }
            /* UNIT_BOUNDARY_DESCRIPTION: what the create persisted, read back
             * from the rows that hold it — the saved chat default with its
             * provider and settings, and the granted Connections — because a
             * create that could not save its pair logs that and carries on. The
             * runtime is never asked. */
            const [stored, saved] = await Promise.all([
              agentsRepo.get(agentId, ownerSub).catch(() => null),
              sessionPairRepo
                .readSaved(agentId)
                .then((view) => view.chat)
                .catch(() => null),
            ]);
            if (!stored) return { ok: false as const, reason: "uncertain" };
            return persistedMatchesPlan({
              plan,
              savedPair: saved,
              grantedConnectionIds: stored.spec.grantedConnectionIds ?? [],
            })
              ? { ok: true as const }
              : { ok: false as const, reason: "mismatch" };
          },
          /* UNIT_BOUNDARY_DESCRIPTION: the one transaction that writes the
           * binding and marks the proposal applied. It re-checks, on that same
           * connection and after the lock every writer of this person's identity
           * takes, the proposal row, the identity link's generation and the
           * assistant's IM binding: an unlink, a reassignment, a rebind or a
           * takeover by another click aborts it and nothing is written. The
           * destination is the reserved Agent, never the assistant. */
          commitApplied: async ({
            ownerSub,
            assistantAgentId,
            destinationAgentId,
            teamId,
            channelId,
            proposalId,
            claimToken,
            bindingGeneration,
            linkGeneration,
            plan,
            slackUserId,
            imId,
          }: Parameters<SlackDmActionsPorts["commitApplied"]>[0]) => {
            const ref = {
              ownerSub,
              assistantAgentId,
              destinationAgentId,
              teamId,
              channelId,
              imId,
              slackUserId,
              bindingGeneration,
              linkGeneration,
              plan,
            };
            return slackDmProposals
              .commitApplied({
                id: proposalId,
                token: claimToken,
                verify: (tx) => verifySlackDmCommit(tx, ref),
                write: (tx) => writeSlackDmCommit(tx, ref),
              })
              .then((outcome) => {
                if (outcome.ok)
                  /* UNIT_BOUNDARY_DESCRIPTION: the ordinary connect event, so the
                   * projections and live hints a web connect updates follow this
                   * one too. It is published only after the transaction committed,
                   * so nothing downstream can see a bind that rolled back. */
                  emit({
                    type: EventType.SlackConnected,
                    agentId: destinationAgentId,
                    slackChannelId: channelId,
                    ownerSub,
                  });
                return outcome.ok
                  ? { ok: true as const }
                  : { ok: false as const, reason: outcome.reason };
              });
          },
          announceJoin: async ({
            teamId,
            channelId,
            slackUserId,
            agentId,
            agentName,
          }) => {
            /* UNIT_BOUNDARY_DESCRIPTION: the notice names the Agent by the name
             * the person approved, not a display name that may have moved since,
             * and it goes out as a platform notice: the name and the usage line
             * are `plain_text`, the owner's mention is the only markup, and the
             * fallback names nobody, so nothing from the DM becomes Slack markup
             * in a channel other people read. */
            const bindings = await findSlackBindingsByChannelId(db)(channelId);
            const named = bindings.find(
              (binding) => binding.isDefault && binding.teamId === teamId,
            );
            const isDefault = named?.agentId === agentId;
            const defaultAgentName = named
              ? isDefault
                ? agentName
                : await agentsRepo
                    .get(named.agentId)
                    .then((agent) => agent?.name ?? null)
                    .catch(() => null)
              : null;
            const notice = channelJoinNotice({
              agentName,
              ownerSlackUserId: slackUserId,
              isDefault,
              defaultAgentName,
              brand: { name: config.brand.name, short: config.brand.short },
            });
            const posted = await channelManager
              .slackNotice({
                teamId,
                channelId,
                fallback: notice.fallback,
                blocks: notice.blocks,
              })
              .catch(() => ({ ok: false as const, reason: "post-failed" }));
            if (!posted.ok) {
              getLogger().warn(
                { teamId, slackChannelId: channelId },
                "slack.dm_action.join_notice_failed",
              );
              return { ok: false as const, reason: "post-failed" };
            }
            getLogger().info(
              { teamId, slackChannelId: channelId },
              "slack.dm_action.join_notice_posted",
            );
            return { ok: true as const };
          },
        };

  let ownerRequestPorts: OwnerRequestPorts | null = null;
  let heldPrompts: HeldPrompts | null = null;
  let ownerQuestionPorts: OwnerQuestionPorts | null = null;
  const slackOwnerQuestionPorts: OwnerQuestionPortsForSlack = {
    view: async (runId) =>
      ownerQuestionPorts ? ownerQuestionPorts.view(runId) : null,
    open: async (limit) =>
      ownerQuestionPorts ? ownerQuestionPorts.open(limit) : [],
    waitingFor: async (ownerSub) =>
      ownerQuestionPorts ? ownerQuestionPorts.waitingFor(ownerSub) : [],
    answer: async (input) =>
      ownerQuestionPorts ? ownerQuestionPorts.answer(input) : "not-actionable",
  };
  const slackOwnerRequestPorts: OwnerRequestPortsForSlack = {
    view: async (id) => (ownerRequestPorts ? ownerRequestPorts.view(id) : null),
    refuseUnreachable: async (id) =>
      ownerRequestPorts ? ownerRequestPorts.refuseUnreachable(id) : false,
    anyoneWaits: async (id) =>
      ownerRequestPorts ? ownerRequestPorts.anyoneWaits(id) : false,
    waiting: async (input) =>
      ownerRequestPorts ? ownerRequestPorts.waiting(input) : [],
    waitingFor: async (ownerSub) =>
      ownerRequestPorts ? ownerRequestPorts.waitingFor(ownerSub) : [],
    releaseTurnWaits: (agentId, release) =>
      ownerRequestPorts
        ? ownerRequestPorts.releaseTurnWaits(agentId, release)
        : redisBus.publish(
            turnReleaseChannelOf(agentId),
            JSON.stringify(release),
          ),
    decide: async ({ requestId, answer, ownerSub, slackUserId, teamId }) => {
      const { service } = composeApprovalsService({
        db,
        ownerSub,
        actor: ownerSub,
        actorEmail: null,
        agentBinding: "*",
        via: { surface: "slack", slackUserId, teamId },
        isAgentOwnedBy: (agentId, sub) => agentsRepo.isOwnedBy(agentId, sub),
        egressRuleWriter: createEgressRuleWriterAdapter(
          db,
          createL7HostsPortFor({
            authority: config.agentStore,
            k8s: k8sClient,
            db,
          }),
        ),
        webSearchRuleWriter: createWebSearchRuleWriter(db),
        wrapperFrameSender,
        childEgressAnswered: recordEgressAnswerAdapter(db),
      });
      try {
        const outcome = await match(answer)
          .with("approve-once", () => service.approveOnce(requestId))
          .with("deny-once", () => service.dismiss(requestId))
          .with("approve-path", () => service.approvePermanent(requestId))
          .with("approve-host", () => service.approveHost(requestId))
          .with("deny-forever", () => service.denyForever(requestId))
          .exhaustive();
        return outcome.outcome === "not_actionable"
          ? "not-actionable"
          : "applied";
      } catch (err) {
        if (
          err instanceof Error &&
          "code" in err &&
          (err as { code?: unknown }).code === "CONFLICT"
        )
          return "conflict";
        throw err;
      }
    },
    cards: ownerRequestCards,
  };

  const slackWorker = slackGatewayFactory
    ? createSlackWorker({
        ownerRequests: slackOwnerRequestPorts,
        ownerRequestHoldMs: config.approvalHoldSeconds * 1000,
        ownerActive: (ownerSub) => ownerActivity.isActive(ownerSub),
        ownerQuestions: slackOwnerQuestionPorts,
        makeAcpClient,
        channelPair,
        createGateway: slackGatewayFactory,
        agents: () => systemAgents,
        identityLinks: identityLinkService,
        oauthConfig: {
          keycloakExternalUrl: config.keycloakExternalUrl,
          keycloakUrl: config.keycloakUrl,
          keycloakRealm: config.keycloakRealm,
          keycloakClientId: config.keycloakClientId,
          callbackUrl: slackOauthCallbackUrl,
        },
        pendingOAuthFlows: pendingSlackOAuthFlows,
        getInstanceOwner: (agentId) => agentsRepo.getOwner(agentId),
        ownerRequestReach: async (agentId, teamId) => {
          const owner = await agentsRepo.getOwner(agentId);
          return owner ? ownerCardReach.reachOf(owner, teamId) : "off";
        },
        holdOwnerPrompt: (request) =>
          heldPrompts ? heldPrompts.hold(request) : Promise.resolve(null),
        ownerRequestsOptIn: {
          mode: ownerRequestsMode,
          isOn: ownerRequestsOnFor,
          set: async (ownerSub, on) => {
            await composeFeaturesForOwner({
              db,
              owner: ownerSub,
              surface: "slack",
              modes: config.featureModes,
            }).features.setFlag("slack-owner-requests", on);
          },
        },
        ownerDisplayName: (sub) => userDirectory.resolveDisplayNameBySub(sub),
        templateDescription: async (id) =>
          (await templatesRepo.readSpec(id))?.spec.description ?? null,
        channelRegistry,
        unbindSlackChannel: async (agentId, slackChannelId) => {
          const bound = await findSlackBindingsByChannelId(db)(slackChannelId);
          await deleteSlackChannelBinding(db)(agentId, slackChannelId);
          for (const row of bound)
            if (row.agentId === agentId)
              await slackOwnedThreads
                .forgetChat(agentId, slackChannelId, row.teamId)
                .catch(() => 0);
        },
        dmBridges,
        pendingDmMessages: createRedisTtlStore(
          sharedRedis,
          "slack:pending-dm",
          PENDING_DM_TTL_MS,
        ),
        dmPairing: (input) => slackDm.pairOnInbound(input),
        ...(slackDmActionsPorts ? { dmActions: slackDmActionsPorts } : {}),
        setSlackChannelAmbient: setSlackChannelAmbient(db),
        setSlackChannelHistory: setSlackChannelHistory(db),
        agentsFor: (owner) => harnessAgentsServiceFor(owner),
        ignoredApps: createSlackIgnoredAppsRepository(db),
        ownedThreads: slackOwnedThreads,
        untaggedReplyNotes: createSlackUntaggedReplyNotesRepository(
          db,
          subPseudonymizer,
        ),
        loopGuardDrops,
        setSlackDefault: setSlackChannelDefault(db),
        brand: { name: config.brand.name, short: config.brand.short },
        isTermsAccepted,
        spendHold: channelSpendHold,
        providerOutage: channelProviderOutage,
        linkArtifacts: linkChannelArtifacts,
        uiBaseUrl: config.uiBaseUrl,
        attendance: turnAttendance,
        workspaceFiles: (agentId) =>
          createAgentWorkspaceFiles(agentId, config.namespace),
        listWorkspaces: listActiveSlackWorkspaces,
        settleMs: DEFAULT_SETTLE_MS,
        readPodRestarts: async (agentId) => {
          const agent = await agentsRepo.get(agentId);
          return agent
            ? { restarts: agent.podRestarts, reason: agent.podRestartReason }
            : null;
        },
      })
    : undefined;
  if (slackWorker)
    slackAgentChanged = (agentId) => slackWorker.agentChanged(agentId);

  const resolveSlackWorkspace = createSlackWorkspaceProbe({
    listInstalledWorkspaces: async () => [
      ...(fakeSlackGateway ? [FAKE_WORKSPACE] : []),
      ...(await listActiveSlackWorkspaces()),
    ],
    conversationStanding: async (slackChannelId, teamId) =>
      channelManager.slackConversationStanding(slackChannelId, teamId),
  });

  const telegramWorker =
    config.telegramBotToken && chatSdkState
      ? createTelegramWorker({
          botToken: config.telegramBotToken,
          channelPair,
          configuredBotUsername: config.telegramBotUsername,
          makeAcpClient,
          state: chatSdkState,
          agents: () => systemAgents,
          conversations: {
            findAgentByConversation: findAgentByConversation(db),
            bind: bindConversation(db),
            listByAgent: listConversationsByAgent(db),
            listAuthorizedBy: listConversationsAuthorizedBy(db),
            unbind: unbindConversation(db),
            setAmbient: setConversationAmbient(db),
          },
          oauthConfig: {
            keycloakExternalUrl: config.keycloakExternalUrl,
            keycloakUrl: config.keycloakUrl,
            keycloakRealm: config.keycloakRealm,
            keycloakClientId: config.keycloakClientId,
            callbackUrl: telegramOauthCallbackUrl,
          },
          pendingOAuthFlows: pendingTelegramOAuthFlows,
          isTermsAccepted,
          ownerOf: (agentId) => agentsRepo.getOwner(agentId),
          ownerDisplayName: (sub) => userDirectory.resolveDisplayNameBySub(sub),
          spendHold: channelSpendHold,
          providerOutage: channelProviderOutage,
          linkArtifacts: linkChannelArtifacts,
          uiBaseUrl: config.uiBaseUrl,
          brandName: config.brand.name,
          logLevel: config.logLevel,
          attendance: turnAttendance,
          settleMs: DEFAULT_SETTLE_MS,
        })
      : undefined;

  const channelRpc = createBusRpc<ChannelRpcRequest, unknown>({
    bus: redisBus,
    service: "channels",
    requestSchema: channelRpcRequestSchema,
    claim: async (id) =>
      (await sharedRedis.set(
        `rpc:claim:channels:${id}`,
        "1",
        "EX",
        60,
        "NX",
      )) === "OK",
  });

  const channelManager = createChannelManager({
    slackWorker,
    telegramWorker,
    rpc: channelRpc,
    blobs: createRedisBlobHandoff(sharedRedis),
    isLeader: () => leaderLease.isRunning("channels"),
  });

  /* UNIT_BOUNDARY_DESCRIPTION: The Slack DM Bridge: it pairs a person's own
   * Slack account and binds one of their Agents to their 1:1 DM with the bot,
   * when they ask in the web app or when they write to the bot first. Every
   * Slack call goes through the channel manager, so whichever replica serves
   * the request, the leader's socket makes it, and everything it settles is
   * written through one repository whose record outlives what it created. */
  const slackDm = createSlackDmBridgeService({
    trustedWorkspaces: config.slackEmailPairingWorkspaces,
    slackConfigured:
      channelManager.availableChannels()[ChannelType.Slack] === true,
    activeWorkspaces: async () =>
      (await listSlackInstalls(db)())
        .filter((install) => install.credentialState === "active")
        .map((install) => ({
          teamId: install.teamId,
          enterpriseId: install.enterpriseId,
        })),
    grantedScopes: (teamId) => channelManager.slackGrantedScopes(teamId),
    verifiedEmailOf: (sub) => userDirectory.resolveVerifiedEmailBySub(sub),
    linksOf: (sub) => findExternalLinksByIdentity(db)("slack", sub),
    lookupUserByEmail: (email, teamId) =>
      channelManager.slackEmailUserByEmail(email, teamId),
    openDirectMessage: async (slackUserId, teamId) => {
      const opened = await channelManager.slackOpenDirectMessage(
        slackUserId,
        teamId,
      );
      if (opened.kind !== "found" || !opened.channelId)
        throw new Error("Slack returned no conversation id");
      return opened.channelId;
    },
    conversationInfo: (channelId, teamId) =>
      channelManager.slackConversationInfo(channelId, teamId),
    agentOf: async (agentId, sub) => {
      const agent = await agentsRepo.get(agentId, sub);
      return agent ? { id: agent.id, name: agent.name } : null;
    },
    linkedOwnerOf: (slackUserId) =>
      identityLinkService.resolve("slack", slackUserId),
    ownerByEmail: (email) => userDirectory.resolveByEmail(email),
    assistantOf: assistantOfOwner,
    bridges: slackDmBridges,
    announceEmailLink: (slackUserId, sub) =>
      identityLinkService.announceLink("slack", slackUserId, sub),
    postHello: (agentId, slackChannelId, text) =>
      greetingOutcome(() =>
        channelManager.postMessage(agentId, ChannelType.Slack, text, {
          conversationId: slackChannelId,
        }),
      ),
    brandShort: config.brand.short,
    dmActionsOn: slackDmActionsOnFor,
  });

  /* UNIT_BOUNDARY_DESCRIPTION: an offer past its own time ends and a claim whose
   * lease ran out becomes a report-only outcome in SQL alone, whoever is wired and
   * whether or not Slack is reachable, so the private text written earlier always
   * leaves on schedule; the card is redrawn only through a worker that exists and
   * only for an owner whose switch still allows it. */
  await periodicJobs.register("slack-dm-actions-retention", 60_000, () =>
    slackDmProposals
      .endStale()
      .catch(() => ({ expired: [], stranded: [] }))
      .then((ended) =>
        slackDmActionsPorts && (ended.expired.length || ended.stranded.length)
          ? channelManager.slackDmSweep(ended).catch(() => undefined)
          : undefined,
      )
      .then(() =>
        slackDmProposals.purge(
          new Date(Date.now() - 24 * 60 * 60 * 1000),
          new Date(Date.now() - 60 * 60 * 1000),
        ),
      )
      .then(() => undefined)
      .catch(() => undefined),
  );

  const resourceAlerts = composeResourceAlerts({
    db,
    notify: (ownerSub, text) =>
      channelManager.notifyPerson(ownerSub, { slack: text }),
    listStorageOwners: () => listRunnerUsageOwners(k8sClient),
    readStorage: async (ownerSub) =>
      (await readRunnerUsage(k8sClient, ownerSub))?.storage ?? null,
    listOwnerAgents: async (ownerSub) =>
      (await agentStateCache.list(ownerSub)).map(parseInfraAgent),
    uiBaseUrl: config.uiBaseUrl,
    log: (m) => getLogger().warn(`[resource-alerts] ${m}`),
  });
  await periodicJobs.register("resource-alerts", 5 * 60_000, () =>
    resourceAlerts.evaluateStorage(),
  );

  const leaderLease = createLeaderLease({
    leases: leaseApi,
    namespace: config.namespace,
    name: `${config.releaseName}-apiserver`,
    roles: [
      {
        name: "channels",
        onAcquired: async () => {
          const channelsByInstance = await listChannelsByOwner(db, "")();
          await channelManager.bootstrap(channelsByInstance);
        },
        onLost: () => channelManager.standDown(),
      },
      agentWatchRole,
      sessionWatcherRole,
      usageMetrics.stateGaugesRole,
    ],
    log: (m) => getLogger().info(`[leader] ${m}`),
  });

  const trustedHosts = loadTrustedHosts(config.trustedHostsPath);
  const presetSeeder = createPresetSeederAdapter(db, trustedHosts);
  let egressIdentity: ReturnType<typeof createEgressIdentityResolver> | null =
    null;
  const subAgentTitles = createInvocationTasksAdapter(db);
  const childEgressSeeder = createChildEgressSeederAdapter(
    db,
    createL7HostsPortFor({ authority: config.agentStore, k8s: k8sClient, db }),
    async (agentId) =>
      (await egressIdentity?.resolve(agentId))?.agentId ?? null,
    (driverId) => childEgressGrants(db).isGrantedFor(driverId),
    composeChildEgressRequests({
      db,
      ownerOf: resolveAgentOwner,
      nameOf: async (agentId) => {
        const owner = await resolveAgentOwner(agentId);
        const task = owner
          ? (await subAgentTitles.tasksOf(owner, [agentId])).get(agentId)
          : undefined;
        return task?.name || (await resolveAgentName(agentId));
      },
      isEnvironment: async (agentId) =>
        Boolean(
          (await agentsRepo.get(agentId).catch(() => null))?.spec.environmentOf,
        ),
    }),
  );
  await markTrustedRowsTakenOverAdapter(db, trustedHosts)
    .then((marked) => {
      if (marked > 0)
        getLogger().info(
          { marked },
          "egress-rules: marked preset rows taken over by connections",
        );
    })
    .catch((err) => {
      getLogger().warn(
        `egress-rules: marking preset rows taken over by connections failed: ${formatError(err)}`,
      );
    });

  const wrapperFrameSender = createWrapperFrameSender({
    resolveWrapperUrl: (agentId) =>
      `ws://${agentServiceAddress(agentId, config.namespace)}/api/acp`,
  });

  const objectStoreAgentUrl = config.objectStorageAgentEndpoint
    ? new URL(config.objectStorageAgentEndpoint)
    : null;
  const {
    relay: approvalsRelay,
    gate: extAuthzGate,
    sweeper: deliverySweeper,
    wakeSaga: approvalsWakeSaga,
    ownerRequests: approvalsOwnerRequests,
    heldPrompts: approvalsHeldPrompts,
    platformSearchHold,
  } = composeApprovalsSystem({
    db,
    bus: redisBus,
    identityResolver: (egressIdentity = createEgressIdentityResolver({
      resolveRoot: (agentId) => invocationDriverResolution.resolveRoot(agentId),
      identityOf: (agentId) => agentsRepo.resolveIdentity(agentId),
      environmentName: environmentNameLookup(db),
      nearestOwnEgress: nearestOwnEgress(db),
    })),
    ruleMatcher: createEgressRuleMatchAdapter(db),
    waitingRuleSpeaksFor: ruleSpeaksFor,
    promotionRulesOf: createPromotionRulesReader(db),
    spawnDeadlineOf: async (agentId) =>
      (await createInvocationsRepository(db).get(agentId))?.expiresAt ?? null,
    sessionCategoryOf: async (agentId, sessionId) =>
      (await sessionDirectory.categorize([agentId], [sessionId])).get(
        sessionId,
      ) ?? null,
    providerScopes: createProviderEgressScopes(db),
    toolAccessConnections: createToolAccessConnections(
      db,
      connectionsBoot.templates,
    ),
    toolCallLabels: createToolCallLabels({ db, secretStore }),
    attendance: turnAttendance,
    cardReach: ownerCardReach,
    redis: sharedRedis,
    spend: spend.check,
    webSearch: {
      ...createWebSearchGatePorts(
        db,
        async (agentId) =>
          (await agentsRepo.get(agentId))?.spec.webSearchControl === true,
      ),
      sessions: {
        isScheduled: async (agentId, sessionId) =>
          (await sessionDirectory.categorize([agentId], [sessionId])).get(
            sessionId,
          ) === "scheduled",
      },
      platformSearch: config.webSearchApiKey !== null,
    },
    wrapperFrameSender,
    holdSeconds: config.approvalHoldSeconds,
    allowOnceOutlivesClient: ownerRequestsOnFor,
    platformAllowedAuthorities: objectStoreAgentUrl
      ? [
          `${objectStoreAgentUrl.hostname}:${objectStoreAgentUrl.port || (objectStoreAgentUrl.protocol === "https:" ? 443 : 80)}`,
        ]
      : [],
  });
  ownerRequestPorts = approvalsOwnerRequests;
  heldPrompts = approvalsHeldPrompts;
  const ownerRequestCardsSaga = startOwnerRequestCardsSaga({
    place: (approvalId) => channelManager.placeOwnerRequest(approvalId),
    waitChanged: (approvalId) =>
      channelManager.ownerRequestWaitChanged(approvalId),
    settle: (approvalId) => channelManager.settleOwnerRequest(approvalId),
    placeQuestion: (runId) => channelManager.placeOwnerQuestion(runId),
    settleQuestion: (runId) => channelManager.settleOwnerQuestion(runId),
  });
  if (ownerRequestsAvailable)
    await periodicJobs.register("owner-request-sweep", 30_000, () =>
      channelManager.ownerRequestSweep(),
    );
  else await periodicJobs.retire("owner-request-sweep");
  if (slackAppTokens) {
    const renewAppToken = slackAppTokens.renew;
    await periodicJobs.register("slack-token-renew", 10 * 60_000, () =>
      Promise.all([slackInstalls.renewAll(), renewAppToken?.()]),
    );
  }
  await periodicJobs.register("approvals-delivery-sweep", 30_000, () =>
    deliverySweeper.tick(),
  );

  const registrySecretPort = createAgentRegistrySecretPort(k8sClient);

  const scheduleModelFor = composeScheduleModelForFire({
    db,
    getCapabilities: async (agentId) =>
      (await runtimeDelivery.agentsRuntimeRepo.get(agentId))
        ?.runtimeCapabilities ?? null,
  });
  const schedulesBoot = composeSchedulesAtBoot({
    db,
    resolveProfile,
    firePair,
    agentOnceLimits: {
      maxOpen: config.onceScheduleAgentMaxOpen,
      maxPerHour: config.onceScheduleAgentMaxPerHour,
    },
    validateSessionChoices: composeSessionChoicesValidator({
      db,
      catalog: harnessCatalog,
      resolveProfile,
      getCapabilities: capabilitiesOf,
      ownerCatalog: ownerCatalogOf,
      firePair,
    }),
    boundary: runBoundary,
    bullConnection,
    runtimeMutator: runtimeDelivery.runtimeMutator,
    triggerDelivery: async (eventId) =>
      (await runtimeDelivery.outboxRepo.triggerDispatched(eventId))
        ? "dispatched"
        : "not-dispatched",
    wakeAgent: (agentId) => agentsRepo.wakeIfHibernated(agentId),
    ensureDefault: (agentId) => defaultConverter.ensureForFire(agentId),
    scheduleModelFor,
    restoreActivity: (agentId, stamp) =>
      agentsRepo.restoreActivityIfUnchanged(agentId, stamp),
    redis: sharedRedis,
    onboardingPending: async (agentId) => {
      const agent = await agentsRepo.get(agentId);
      return (
        agent?.starterKit !== undefined &&
        agent.starterKitOnboarded === undefined
      );
    },
    spendHold,
    agentDisabled: async (agentId) =>
      (await agentsRepo.get(agentId))?.disabled === true,
  });

  const outageAlerts = composeOutageAlerts({
    db,
    redis: sharedRedis,
    notify: (ownerSub, notice) => channelManager.notifyPerson(ownerSub, notice),
    describeAgent: async (agentId) => {
      const agent = await agentsRepo.get(agentId);
      return agent?.owner
        ? { ownerSub: agent.owner, name: agent.name, disabled: agent.disabled }
        : null;
    },
    sessionCategories: (agentIds, sessionIds) =>
      sessionDirectory.categorize(agentIds, sessionIds),
    uiBaseUrl: config.uiBaseUrl,
    delayMs: config.outageAlertDelayMinutes * 60_000,
  });
  const outageAlertsSaga = outageAlerts.startSaga();
  const spendAlertsConnectionNames = createConnectionNames(db);
  const spendAlertsSaga = startSpendAlerts({
    redis: sharedRedis,
    notify: (ownerSub, notice) => channelManager.notifyPerson(ownerSub, notice),
    agentName: async (agentId) => {
      const agent = await agentsRepo.get(agentId);
      return agent && !agent.disabled ? agent.name : null;
    },
    connectionNames: (ownerSub) => spendAlertsConnectionNames.namesOf(ownerSub),
    sessionCategories: (agentIds, sessionIds) =>
      sessionDirectory.categorize(agentIds, sessionIds),
    uiBaseUrl: config.uiBaseUrl,
  });
  runtimeDelivery.registerEventOutcomeHandler(
    "trigger",
    async (event, input) => {
      const { scheduleId, precheck, once } =
        event.payload as Partial<TriggerEventPayload>;
      if (!scheduleId) return;
      if (once) {
        if (input.outcome === "failed")
          await schedulesBoot.runner.recordOnceFailure(
            scheduleId,
            input.detail ?? "the one-time task could not start",
          );
        return;
      }
      if (!precheck && input.stage !== "run") return;
      await schedulesBoot.runner.reportFire({
        scheduleId,
        eventId: input.eventId,
        ranPrecheck: precheck ?? null,
        outcome: input.outcome,
        ...(input.stage ? { stage: input.stage } : {}),
        ...(input.detail ? { detail: input.detail } : {}),
      });
    },
  );
  runtimeDelivery.registerEventLifecycleListener(
    "trigger",
    async (event, transition) => {
      const { scheduleId } = event.payload as Partial<TriggerEventPayload>;
      if (!scheduleId) return;
      await schedulesBoot.runner.recordDelivery(scheduleId, transition);
    },
  );

  const environments = composeEnvironments({
    db,
    agentsFor: (owner) => harnessAgentsServiceFor(owner),
    listAgents: async () =>
      (await agentsRepo.list()).flatMap((a) =>
        a.owner
          ? [
              {
                id: a.id,
                owner: a.owner,
                environmentOf: a.spec.environmentOf,
                createdAt: new Date(a.createdAt ?? 0),
              },
            ]
          : [],
      ),
    runtimeMutator: runtimeDelivery.runtimeMutator,
    editorsOf: composeAgentEditors(db).editorsOf,
    describeAgent: async (agentId) => {
      const agent = await agentsRepo.get(agentId).catch(() => null);
      if (!agent?.owner) return null;
      return {
        name: agent.name,
        ownerName: await userDirectory
          .resolveDisplayNameBySub(agent.owner)
          .catch(() => null),
        environment: Boolean(agent.spec.environmentOf),
      };
    },
    config: {
      urlTemplate: config.environmentsUrl,
      maxPerAgent: config.environmentsMaxPerAgent,
      expiryMaxDays: config.environmentExpiryMaxDays,
      idleTimeoutDefaultMin: config.environmentIdleTimeoutMinutes,
      idleTimeoutMaxMin: config.environmentIdleTimeoutMaxMinutes,
    },
  });

  const scriptOutputs = composeScriptOutputs({
    db,
    agentsFor: (owner) => harnessAgentsServiceFor(owner),
    frames: delegationFrames,
    store: artifacts,
    runtimeMutator: runtimeDelivery.runtimeMutator,
  });

  const agentCleanupSources: AgentCleanupSource[] = [
    environments.cleanupSource,
    agentKeys.cleanupSource,
    {
      name: "egress-rules",
      listAgentIds: () => listEgressRuleAgentIds(db),
      cleanup: createEgressRulesCleanupHook(db),
    },
    tableAgentCleanup(
      db,
      "web-search-rules",
      webSearchRules,
      webSearchRules.agentId,
    ),
    {
      name: "pending-approvals",
      listAgentIds: () => listPendingApprovalAgentIds(db),
      cleanup: createApprovalsCleanupHook(db),
    },
    {
      name: "owner-request-cards",
      listAgentIds: () => ownerRequestCards.listAgentIds(),
      cleanup: async (agentId: string) => {
        await channelManager
          .ownerRequestAgentDeleted(agentId)
          .catch((err: unknown) =>
            getLogger().warn(
              { agentId, error: formatError(err) },
              "owner_request.agent_deleted_failed",
            ),
          );
        await ownerRequestCards.deleteForAgent(agentId);
      },
    },
    tableAgentCleanup(db, "spend-limits", spendLimits, spendLimits.agentId, {
      skipEmpty: true,
    }),
    {
      name: "registry-pull-secrets",
      listAgentIds: () => registrySecretPort.listAgentIds(),
      cleanup: (agentId: string) => registrySecretPort.delete(agentId),
    },
    {
      name: "connection-grants",
      listAgentIds: () => listConnectionGrantAgentIds(db),
      cleanup: async (agentId) => {
        const parents = await listGitHubParentsGrantedTo(db)(agentId);
        await createConnectionGrantsCleanupHook(db)(agentId);
        const byOwner = new Map<string, string[]>();
        for (const { owner, connectionId } of parents)
          byOwner.set(owner, [...(byOwner.get(owner) ?? []), connectionId]);
        for (const [owner, ids] of byOwner)
          await connectionsServiceFor(owner).forgetAgentDerived(agentId, ids);
      },
    },
    {
      name: "connection-derived-credentials",
      listAgentIds: listAgentIdsWithDerivedCredentials(db),
      cleanup: async (agentId) => {
        const held = await listConnectionsDerivedForAgent(db)(agentId);
        const byOwner = new Map<string, string[]>();
        for (const { owner, connectionId } of held)
          byOwner.set(owner, [...(byOwner.get(owner) ?? []), connectionId]);
        for (const [owner, ids] of byOwner)
          await connectionsServiceFor(owner).forgetAgentDerived(agentId, ids);
      },
    },
    {
      name: "satellite-grants",
      listAgentIds: () => satellitesBoot.listAgentIds(),
      cleanup: satellitesBoot.onAgentDeleted,
    },
    tableAgentCleanup(
      db,
      "slack-owned-threads",
      slackOwnedThreadsTable,
      slackOwnedThreadsTable.agentId,
    ),
    tableAgentCleanup(
      db,
      "chat-form-preferences",
      agentChatFormPreferences,
      agentChatFormPreferences.agentId,
    ),
    tableAgentCleanup(
      db,
      "agent-inheritance",
      agentInheritance,
      agentInheritance.agentId,
    ),
    tableAgentCleanup(
      db,
      "child-egress-grants",
      agentChildEgressGrants,
      agentChildEgressGrants.agentId,
    ),
    tableAgentCleanup(
      db,
      "cost-reviews",
      agentCostReviews,
      agentCostReviews.agentId,
    ),
    tableAgentCleanup(
      db,
      "assistant-schedules",
      assistantSchedules,
      assistantSchedules.agentId,
    ),
    tableAgentCleanup(
      db,
      "sidebar-order",
      sidebarAgentOrder,
      sidebarAgentOrder.agentId,
    ),
    tableAgentCleanup(
      db,
      "session-pins",
      sessionPinsTable,
      sessionPinsTable.agentId,
    ),
    {
      name: "agent-editors",
      listAgentIds: agentEditors.listAgentIds,
      cleanup: agentEditors.cleanup,
    },
    tableAgentCleanup(db, "agent-env", agentEnv, agentEnv.agentId),
    {
      name: "schedules",
      listAgentIds: () => schedulesBoot.repo.listAgentIds(),
      cleanup: createSchedulesCleanupHook(schedulesBoot),
    },
    {
      name: "runtime-delivery",
      listAgentIds: () => runtimeDelivery.outboxRepo.listAgentIds(),
      cleanup: (agentId: string) =>
        runtimeDelivery.outboxRepo.deleteForAgent(agentId),
    },
    {
      name: "invocations",
      listAgentIds: () => listInvocationAgentIds(db),
      cleanup: createInvocationsCleanupHook({
        db,
        agentsFor: (owner) => harnessAgentsServiceFor(owner),
        frames: delegationFrames,
        outputs: scriptOutputs,
        runtimeMutator: runtimeDelivery.runtimeMutator,
      }),
    },
    {
      name: "api-keys",
      listAgentIds: () => listApiKeyAgentIds(db),
      cleanup: createApiKeysCleanupHook(db),
    },
    {
      name: "attention",
      listAgentIds: () => listAttentionAgentIds(db),
      cleanup: createAttentionCleanupHook(db),
    },
    tableAgentCleanup(db, "channels", channels, channels.agentId),
    tableAgentCleanup(
      db,
      "telegram-conversations",
      telegramConversations,
      telegramConversations.agentId,
    ),
    {
      name: "agent-skills",
      listAgentIds: () => agentSkillsRepo.listAgentIds(),
      cleanup: (agentId: string) => agentSkillsRepo.deleteByAgent(agentId),
    },
    {
      name: "kb-shares",
      listAgentIds: () => listKbShareAgentIds(db),
      cleanup: createKbShareAgentCleanup({ db, store: artifacts }),
    },
    {
      name: "usage-agents",
      listAgentIds: () => listUsageAgentIds(db),
      cleanup: createUsageAgentsCleanupHook(db),
    },
    {
      name: "public-profiles",
      listAgentIds: publicAgentPage.listLiveAgentIds,
      cleanup: publicAgentPage.retireProfile,
    },
  ];
  const agentCleanupHooks = agentCleanupSources.map((s) => s.cleanup);

  const orphanOwnerLookups = [
    findChannelOwnerByAgent(db),
    (agentId: string) => schedulesBoot.repo.findOwnerByAgent(agentId),
    findKbShareOwnerByAgent(db),
  ];
  const agentArtifactsSweeper = createAgentArtifactsSweeper({
    listAgentIds: async () =>
      readsRows(config.agentStore)
        ? (await db.select({ id: controlAgents.id }).from(controlAgents)).map(
            (row) => row.id,
          )
        : (await k8sClient.listCustomObjects(AGENTS_PLURAL))
            .map((a) => a.metadata?.name)
            .filter((n): n is string => Boolean(n)),
    hasAgent: async (agentId) =>
      readsRows(config.agentStore)
        ? (await readOneAgent(db, agentId)) !== null
        : (await k8sClient.getCustomObject(AGENTS_PLURAL, agentId)) !== null,
    sources: agentCleanupSources,
    resolveOwner: async (agentId) => {
      for (const lookup of orphanOwnerLookups) {
        const owner = await lookup(agentId);
        if (owner) return owner;
      }
      return null;
    },
    batchSize: 200,
  });

  await periodicJobs.register("agent-artifacts-sweep", 30 * 60_000, () =>
    agentArtifactsSweeper.tick(),
  );

  const artifactExpirySweeper = composeArtifactExpirySweeper({
    db,
    artifacts: artifactsModule.service,
    batchSize: 200,
  });
  await periodicJobs.register("artifact-expiry-sweep", 60 * 60_000, () =>
    artifactExpirySweeper.tick(),
  );

  const prStateResolver = composePrStateResolver({
    db,
    agents: agentsRepo,
    namespace: config.namespace,
    log: (msg) => process.stderr.write(`[pr-state-resolver] ${msg}\n`),
  });
  await periodicJobs.register("skill-pr-state-resolve", 10 * 60_000, () =>
    prStateResolver.tick(),
  );
  await periodicJobs.register(
    "case-study-retention-sweep",
    24 * 60 * 60_000,
    () => caseStudies.sweeper.tick(),
  );
  periodicJobs.start();

  schedulesBoot.runner.restoreAll().catch((err) => {
    process.stderr.write(
      `[schedules] restoreAll failed: ${(err as Error).message}\n`,
    );
  });
  await periodicJobs.register("platform-default-grants", 60 * 60_000, () =>
    grantPlatformDefaults(() => agentsRepo.list(), connectionsServiceFor).then(
      () => undefined,
    ),
  );
  await periodicJobs.register("schedules-reconcile", 5 * 60_000, () =>
    schedulesBoot.runner.restoreAll(),
  );
  await periodicJobs.register(
    "schedules-once-retention",
    24 * 60 * 60 * 1000,
    () => schedulesBoot.retentionTick(),
  );

  const wakeAgentFor = async (agentId: string) => {
    await agentsRepo.wakeIfHibernated(agentId);
  };
  /* UNIT_BOUNDARY_DESCRIPTION: the owner's agents as the platform drives them.
   * The extras are for the one caller that has to create an Agent on a plan
   * resolved elsewhere — the Slack DM broker — so every other caller's create
   * behaves exactly as it did before that feature existed. */
  const harnessAgentsServiceFor = (
    owner: string,
    as?: { actor: string; actorKind: "user" | "system" },
    extras?: Pick<
      Parameters<typeof composeAgentsModule>[0],
      "newAgentDefault" | "startPair" | "suppliedIdCreateOnly"
    >,
  ) =>
    composeAgentsModule({
      ...as,
      ...extras,
      api,
      readSlackLoopGuardDrops: (ids) => loopGuardDrops.readMany(ids),
      storageGate: composeStorageGate({ k8s: k8sClient, owner }),
      resolveSlackWorkspace,
      agentStateCache,
      agentStore: { authority: config.agentStore },
      namespace: config.namespace,
      agentIdleTimeoutMinutes: config.agentIdleTimeoutMinutes,
      install: agentsInstallSettings(config),
      agentDefaultLimits: {
        cpu: config.agentDefaultCpuLimit,
        memory: config.agentDefaultMemoryLimit,
      },
      owner,
      editorEmail: null,
      resolveUserEmail: (sub) => userDirectory.resolveBySub(sub),
      db,
      readTemplateSpec: templatesRepo.readSpec,
      presetSeeder,
      childEgress: childEgressSeeder,
      cleanupHooks: agentCleanupHooks,
      runtimeMutator: runtimeDelivery.runtimeMutator,
      contributionsProgress: contributionsProgressPort,
      onboardingChecklists,
      grantProvisioner: connectionGrantProvisioner(
        connectionsServiceFor(owner),
        harnessCatalog,
      ),
    }).agents;

  const readAgentCapabilities = (agentId: string) =>
    runtimeDelivery.agentsRuntimeRepo
      .get(agentId)
      .then((r) => r?.runtimeCapabilities ?? null);
  const readHarnessConfigSupport = async (agentId: string) =>
    harnessConfigSupportOf(await readAgentCapabilities(agentId));

  const invocationLivenessSweep = composeInvocationLivenessSweep({
    db,
    runtimeMutator: runtimeDelivery.runtimeMutator,
    agentsFor: harnessAgentsServiceFor,
    readHarnessConfigSupport,
    runsScripts: async (agentId) => {
      const capabilities = await readAgentCapabilities(agentId);
      return capabilities == null ? null : runtimeRunsScripts(capabilities);
    },
    outputs: scriptOutputs,
    readTargetRestart: async (agentId) => {
      const agent = await agentsRepo.get(agentId);
      return agent
        ? {
            podRestarts: agent.podRestarts,
            podRestartReason: agent.podRestartReason,
          }
        : null;
    },
    readStartWait: startWaitReason,
    hasAgent: async (agentId) => (await agentsRepo.get(agentId)) !== null,
    batchSize: 200,
    frames: delegationFrames,
    openCalls: spend.openCalls,
  });
  const invocationPinReconciler = composeInvocationPinReconciler({
    db,
    listPinnedAgentIds: () =>
      agentsRepo.listAgentIdsWithAnnotation(INVOCATIONS_ACTIVE_KEY, "true"),
    readPin: (agentId) => agentsRepo.readInvocationPin(agentId),
    release: (agentId, version) =>
      agentsRepo.releaseInvocationPin(agentId, version),
  });
  await periodicJobs.register("invocation-pin-reconcile", 60_000, () =>
    invocationPinReconciler.tick(),
  );

  const invocationSetupFailure = createInvocationSetupFailure({
    db,
    agentsFor: harnessAgentsServiceFor,
    frames: delegationFrames,
    runtimeMutator: runtimeDelivery.runtimeMutator,
  });
  const invocationCancelOutcome = createInvocationCancelOutcome(db);
  for (const kind of workspaceMutationEventKinds)
    runtimeDelivery.registerEventOutcomeHandler(kind, async (event, input) => {
      if (input.outcome === "ok") return;
      await invocationSetupFailure(
        event.agentId,
        kind === "workspace-seed" ? "seed" : "install",
        input.detail ?? input.outcome,
      );
    });
  runtimeDelivery.registerEventOutcomeHandler(
    "kit-seed",
    createKitSeedOutcome({ stampSeed: createSeedStamp(agentsRepo) }),
  );
  runtimeDelivery.registerEventOutcomeHandler(
    "harness-config",
    async (event, input) => {
      if (input.outcome === "ok") return;
      await invocationSetupFailure(
        event.agentId,
        HARNESS_CONFIG_STEP,
        input.detail ?? input.outcome,
      );
    },
  );
  runtimeDelivery.registerEventOutcomeHandler(
    "trigger",
    async (event, input) => {
      const { invocation } = event.payload as Partial<TriggerEventPayload>;
      if (input.outcome !== "failed" || !invocation) return;
      await invocationSetupFailure(
        event.agentId,
        "run",
        input.detail ?? input.outcome,
        event.id,
        input.sessionId,
      );
    },
  );
  runtimeDelivery.registerEventOutcomeHandler(
    "invocation-cancel",
    async (event, input) => {
      const { run } = event.payload as Partial<InvocationCancelEventPayload>;
      if (!run) return;
      await invocationCancelOutcome(
        run,
        input.outcome === "ok",
        input.sessionId,
      );
    },
  );
  await periodicJobs.register("invocation-liveness-sweep", 60_000, () =>
    invocationLivenessSweep.tick(),
  );
  const subAgentOutcomes = composeSubAgentOutcomeDelivery({
    db,
    pairFields: outcomePairFields,
    bump: (agentId, events) =>
      runtimeDelivery.runtimeMutator.bump(agentId, events),
    enqueue: (agentId) =>
      runtimeDelivery.runtimeMutator.enqueueAfterCommit(agentId),
    wakeUnlessStopped: (agentId) => agentsRepo.wakeUnlessStopped(agentId),
    log: (msg) => {
      process.stderr.write(`${msg}\n`);
    },
  });
  await periodicJobs.register("sub-agent-outcome-delivery", 10_000, () =>
    subAgentOutcomes.deliver(),
  );
  await periodicJobs.register("sub-agent-outcome-wake-retry", 3_600_000, () =>
    subAgentOutcomes.retry(),
  );
  ownerQuestionPorts = composeOwnerQuestionPorts({
    db,
    agentsFor: harnessAgentsServiceFor,
    frames: delegationFrames,
    runtimeMutator: runtimeDelivery.runtimeMutator,
    wakeAgent: wakeAgentFor,
  });
  const questionDeadlines = composeQuestionDeadlines({
    db,
    runtimeMutator: runtimeDelivery.runtimeMutator,
    wakeAgent: wakeAgentFor,
    batchSize: 100,
  });
  await periodicJobs.register("sub-agent-question-deadlines", 30_000, () =>
    questionDeadlines(),
  );

  const agentSweep = createAgentSweep({
    listAgents: () => liveAgentsRepo.list(),
    getAgent: (id) => liveAgentsRepo.getLive(id, undefined),
    agentsFor: harnessAgentsServiceFor,
    idleTimeoutMs: config.agentIdleTimeoutMs,
  });
  await periodicJobs.register("agent-sweep", 60_000, () => agentSweep.tick());
  await periodicJobs.register("environment-expiry", 5 * 60_000, () =>
    environments.sweepExpired(),
  );

  const imageUpdate = createImageUpdate({
    listAgents: () => agentsRepo.list(),
    getAgent: (id) => liveAgentsRepo.getLive(id, undefined),
    readTemplateSpec: templatesRepo.readSpec,
    writeSpec: (id, write) =>
      liveAgentsRepo.writeAgentSpec(id, undefined, write),
    agentServiceIsIdle: (id) => agentServiceIsIdle(id, config.namespace),
    idleTimeoutMinutes: config.agentIdleTimeoutMinutes,
    log: (message) => process.stderr.write(`${message}\n`),
  });
  await periodicJobs.register("image-update", 60_000, () => imageUpdate.tick());

  const idleOverrideSweep = createIdleOverrideSweep({
    listAgents: () => agentsRepo.list(),
    invocationIds: async (ids) =>
      new Set(
        (
          await db
            .select({ id: invocations.id })
            .from(invocations)
            .where(inArray(invocations.id, ids))
        ).map((row) => row.id),
      ),
    clear: (id) =>
      agentsRepo.updateSpec(id, undefined, { hibernationTimeout: null }),
  });
  await periodicJobs.register("idle-override-sweep", 60 * 60_000, async () => {
    const cleared = await idleOverrideSweep();
    if (cleared > 0)
      getLogger().info({ cleared }, "agents.idle_overrides_cleared");
  });

  await periodicJobs.register(
    "session-directory-retention",
    7 * 24 * 60 * 60 * 1000,
    () => sessionDirectoryRetentionTick(),
  );

  const { retentionTick: attentionRetentionTick } = composeAttentionRetention({
    db,
    keptSessions: () => sessionPins.pinnedSessionKeys(),
  });
  await periodicJobs.register("attention-retention", 24 * 60 * 60 * 1000, () =>
    attentionRetentionTick(),
  );

  const listRegisteredAgentIds = listAgentIdsByOwner(db, subPseudonymizer);
  const apiServerDeps: ApiServerDeps = {
    agentStateCache,
    config,
    meshSelfcheck,
    api,
    db,
    assistantFirstResultLock: createXactTxLock(db),
    outboxRepo: runtimeDelivery.outboxRepo,
    channelManager,
    identityLinkService,
    slackDm,
    pendingSlackOAuthFlows,
    pendingSlackLinkConfirms,
    pendingTelegramOAuthFlows,
    pendingSlackInstalls,
    slackInstalls,
    resolveSlackWorkspace,
    telegramBindFlows,
    slackBindFlows,
    seedSources,
    redisBus,
    spendForOwner: spend.forOwner,
    spendCeilingsForOperator: spend.ceilingsForOperator,
    spendHold,
    loginTestimonials,
    userBudgetsForOperator: composeUserBudgetsAdmin({
      k8s: k8sClient,
      agentStore: { authority: config.agentStore, db },
      users: {
        subByEmail: (email) => userDirectory.resolveByEmail(email),
        emailsBySub: (subs) => userDirectory.resolveManyBySub([...subs]),
        subsMatching: (text, max) => userDirectory.searchSubs(text, max),
      },
      defaults: {
        cpu: config.defaultUserCpuBudget,
        memory: config.defaultUserMemoryBudget,
        storage: config.vmPoolStorage,
      },
    }),
    providerStatus: providerStatus.service,
    outageAlerts: outageAlerts.notices,
    approvalsRelay,
    wrapperFrameSender,
    presetSeeder,
    childEgressSeeder,
    platformAccess: agentKeys.access,
    trustedHosts,
    agentCleanupHooks,
    environmentsFor: environments.environmentsFor,
    secretStore,
    runtimeMutator: runtimeDelivery.runtimeMutator,
    contributionsProgress: contributionsProgressPort,
    onboardingChecklists,
    getAgentCapabilities: readAgentCapabilities,
    schedulesBoot,
    mountTelemetryRoutes: (app) =>
      app.route(
        "/",
        createTelemetryRoutes({
          reader: telemetryReader,
          listLiveAgentIds: (ownerSub) =>
            liveAgentsRepo.list(ownerSub).then((list) => list.map((a) => a.id)),
          listRegisteredAgentIds,
        }),
      ),
    mountUsageRoutes: usage.mount,
    mountCaseStudiesRoutes: caseStudies.mount,
    listRegisteredAgentIds,
    subPseudonymizer,
    telemetryReader,
    terms: termsService,
    isTermsAccepted,
    e2e: e2eService,
    artifacts,
    delegationFrames,
    liveEvents: liveEventsModule.liveEvents,
    userDirectory,
    k8sClient,
    agentsRepo,
    connectionsBoot,
    templatesRepo,
    harnessCatalog,
    starterKitsRepo: resolvedCatalog,
    kitUpstream,
    linkedKits,
    firePair,
    runBoundary,
    apiKeysModule,
    satellitesBoot,
    auth,
    jwksWarmup,
    surfaceAttribution,
    addresses,
    shareHostGate,
    environmentGate,
    publicAgentPageService,
    gettingStarted,
    sidebarOrder,
    ownerActivity,
    sessionPins,
    sessionPresence,
    wakeAgent: wakeAgentFor,
    artifactLibraryFor,
  };
  const onboardingChecklistFor = (owner: string) =>
    createOnboardingChecklist({
      agents: harnessAgentsServiceFor(owner),
      repo: onboardingChecklists,
      ownerSub: owner,
    });
  const harnessDeps = {
    toolApprovalsFor: (owner: string) =>
      composeToolApprovalReports(approvalsRelay, owner),
    agentSecretRequestsFor: (owner: string, agentId: string) =>
      composeAgentSecretRequests({
        ownerId: owner,
        agentId,
        db,
        uiBaseUrl: config.uiBaseUrl,
        stores: connectionsBoot.secretRequestStores,
        templates: connectionsBoot.templates,
      }),
    egressProposalsFor: (owner: string, agentId: string) =>
      composeEgressProposals({
        db,
        ruleMatcher: createEgressRuleMatchAdapter(db),
        agentId,
        ownerSub: owner,
      }),
    outsidePostRequestsFor: (owner: string, agentId: string) =>
      composeOutsidePostRequests({ db, agentId, ownerSub: owner }),
    dmProposeFor: async (owner: string, agentId: string) => {
      if (!(await slackDmActionsOnFor(owner))) return null;
      if ((await assistantOfOwner(owner)) !== agentId) return null;
      return {
        propose: (input: {
          agentId: string;
          capability: string;
          name: string;
          purpose: string;
          channelId: string;
        }) => channelManager.slackDmPropose(input),
      };
    },
    ...(webSearchProvider
      ? {
          webSearchFor: async (agentId: string) => {
            const agent = await agentsRepo.get(agentId);
            if (agent?.spec.webSearchControl !== true) return null;
            return createAgentWebSearch({
              provider: webSearchProvider,
              recordSearch: ({ sessionId }) => {
                void payerOf(agentId)
                  .then((payer) =>
                    spend.ingest.recordPlatformSearch({
                      searchId: randomUUID(),
                      agentId,
                      payer,
                      sessionId,
                      at: new Date(),
                    }),
                  )
                  .catch((err: unknown) => {
                    getLogger().warn(
                      { agentId, reason: formatError(err) },
                      "web_search.spend_failed",
                    );
                  });
              },
              gate: {
                decide: async (request) => {
                  const identity = await egressIdentity.resolve(agentId);
                  return identity
                    ? platformSearchHold.decide({
                        agentId,
                        identity,
                        ...request,
                      })
                    : { kind: "refuse", text: UNKNOWN_SEARCHING_AGENT };
                },
              },
            });
          },
        }
      : {}),
    satellitesBoot,
    secretStore,
    spendHold,
    openCalls: spend.openCalls,
    spendStatusFor: async (agentId: string, owner: string) =>
      spend
        .forOwner({
          ownerSub: owner,
          agentBinding: "*",
          isAgentOwnedBy: (id, ownerSub) => agentsRepo.isOwnedBy(id, ownerSub),
        })
        .status({ agentId: await payerOf(agentId) }),
    agentStateCache,
    config,
    api,
    db,
    channelManager,
    seedSources,
    runtimeHello: runtimeDelivery.hello,
    sessionDirectory,
    schedulesBoot,
    runtimeMutator: runtimeDelivery.runtimeMutator,
    runtimeProgress: contributionsProgressPort,
    artifacts,
    delegationFrames,
    k8sClient,
    agentsRepo,
    templatesRepo,
    harnessCatalog,
    firePair,
    artifactLibraryFor,
    agentsServiceFor: harnessAgentsServiceFor,
    environmentsFor: environments.environmentsFor,
    servesEnvironments: environmentsDomainOf(config.environmentsUrl) !== null,
    connectionsServiceFor,
    caseStudySubmissions: caseStudies.submissions,
    caseStudyInspection: caseStudies.inspection,
    carriesInspectorRole: carriesInspectorRole(db, subPseudonymizer),
    agentTelemetry: createAgentTelemetry({
      reader: telemetryReader,
      spend: spend.agentSpend,
    }),
    spendCalls: spend.agentSpend,
    wakeAgent: wakeAgentFor,
    readHarnessConfigSupport,
    scriptOutputs,
    childEgressSeeder,
    sessionMessages: runtimeDelivery.sessionMessages,
    markOnboardingComplete: (agentId: string, owner: string) =>
      createOnboardingMarker({
        agents: harnessAgentsServiceFor(owner),
        markAgentOnboarded: (id, at) =>
          agentsRepo.patchAnnotation(id, ANN_STARTER_KIT_ONBOARDED, at),
      })(agentId, owner),
    kitUpdateReporter: createKitUpdateReporter({
      agentsFor: harnessAgentsServiceFor,
      marks: createKitUpdateMarks(agentsRepo),
    }),
    onboardingChecklist: {
      set: (
        agentId: string,
        owner: string,
        steps: readonly { id: string; label: string }[],
      ) => onboardingChecklistFor(owner).set(agentId, steps),
      complete: (agentId: string, owner: string, id: string) =>
        onboardingChecklistFor(owner).complete(agentId, id),
    },
  };
  const extAuthzDeps = {
    port: config.extAuthzPort,
    holdSeconds: config.approvalHoldSeconds,
    gate: extAuthzGate,
    spend: spend.ingest,
    releaseName: config.releaseName,
  };

  void telegramWorker?.resolveIdentity();
  void leaderLease.start();

  const cleanup = async (): Promise<void> => {
    publicAgentProfileSub.unsubscribe();
    agentKeysSub.unsubscribe();
    attachFirstProviderSub.unsubscribe();
    usageMetrics.stop();
    kbShareAutoRefresh.unsubscribe();
    approvalsWakeSaga.unsubscribe();
    ownerRequestCardsSaga.unsubscribe();
    spend.extendSaga.unsubscribe();
    spend.lastKnownNameSaga.unsubscribe();
    spend.connectionLimitsSaga.unsubscribe();
    spend.readPricesSaga.unsubscribe();
    spend.priceBookReload.unsubscribe();
    providerStatusSaga.unsubscribe();
    outageAlertsSaga.unsubscribe();
    spendAlertsSaga.unsubscribe();
    defaultConversionSaga.unsubscribe();
    usage.stop();
    audit.stop();
    gettingStarted.stop();
    await agentStateCache.stop();
    await leaderLease.stop();
    liveEventsModule.stop();
    resourceAlerts.stop();
    await periodicJobs.close();
    channelRpc.close();
    await channelManager.stopAll();
    await runtimeDelivery.worker.close();
    await runtimeDelivery.queue.close();
    await schedulesBoot.close();
    await redisBus.close();
    turnAttendance.close();
    await clickhouseClient?.close().catch(() => {});
    await chatSdkState?.disconnect().catch(() => {});
    await sharedRedis.quit().catch(() => {});
    await sql.end();
  };

  return { apiServerDeps, harnessDeps, extAuthzDeps, cleanup };
}

function loadTrustedHosts(path: string): readonly string[] {
  if (!path) return [];
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (err) {
    process.stderr.write(
      `trusted-hosts: ${path}: ${err instanceof Error ? err.message : err}\n`,
    );
    return [];
  }
  return raw
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
}
