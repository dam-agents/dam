import type {
  ApiContext,
  Authenticated,
  Permission,
  RequestAccess,
} from "api-server-api";
import {
  refuseUndecidable,
  type ActingPrincipal,
} from "../../../core/escalation.js";
import {
  accountOfUser,
  accountWideAgents,
  authorize,
  ChannelType,
  signedInEmailOf,
  featureOnForUser,
  ownerOfAccount,
  type FeatureId,
  hiddenHarnessesFor,
} from "api-server-api";
import {
  storedParentOf,
  webSearchControlOf,
  composeAgentResources,
  composeSubAgentsOf,
  composeAgentsModule,
  connectionGrantProvisioner,
} from "../../../modules/agents/index.js";
import {
  artifactScopeOf,
  createArtifactOwnerLookup,
} from "../../../modules/artifact-library/index.js";
import { composeAssistantsForOwner } from "../../../modules/assistants/index.js";
import { assistantProvisioningGuard } from "../../../modules/assistants/services/provisioning-guard-instance.js";
import { createEgressRulesRepository } from "../../../modules/egress-rules/infrastructure/egress-rules-repository.js";
import { createEnvironmentsRepository } from "../../../modules/environments/infrastructure/environments-repository.js";
import { appsGatedByFeature } from "../../../modules/environments/services/apps-feature-gate.js";
import { createEnforcement, refuseWithheld } from "../access/enforcement.js";
import { createResourceResolver } from "../access/resources.js";
import { contextBeforeDecision } from "./before-decision.js";
import { ANN_STARTER_KIT_ONBOARDED } from "../../../modules/agents/infrastructure/labels.js";
import { createAgentEditorsRepository } from "../../../modules/agents/infrastructure/agent-editors-repository.js";
import { createKitUpdateMarks } from "../../../modules/agents/infrastructure/kit-update-marks.js";
import {
  createKitClaim,
  createKitStamp,
} from "../../../modules/agents/infrastructure/kit-stamp.js";
import { TRPCError } from "@trpc/server";
import {
  composeHarnessConfigModule,
  defaultSettingsProblem,
  composeStartPair,
  composeToolApprovalCopy,
  createDefaultModelNoticeReader,
  createRunBoundary,
  isNoDefaultModelError,
} from "../../../modules/harness-config/index.js";
import { agentsInstallSettings } from "../../../config.js";
import { composeBudgetsModule } from "../../../modules/budgets/index.js";
import { composeMachineLinksForOwner } from "../../../modules/machine-links/index.js";
import { createChannelProfiles } from "../../../modules/channels/infrastructure/channel-profile.js";
import { findExternalUsersByIdentity } from "../../../modules/channels/infrastructure/identity-links-repository.js";
import type { SlackDmFailureCode } from "../../../modules/channels/services/slack-dm-bridge-service.js";
import type { SlackDmFailurePartial } from "../../../modules/channels/services/slack-dm-bridge-service.js";
import { createSlackLoopGuardDropsRepository } from "../../../modules/channels/infrastructure/slack-loop-guard-drops-repository.js";
import { listSlackInstalls } from "../../../modules/channels/infrastructure/slack-installs-repository.js";
import { withWorkspaceNames } from "../../../modules/channels/domain/slack-channel-choices.js";
import {
  createDisabledMetricsService,
  createDisabledTelemetryService,
  createMetricsService,
  createTelemetryService,
  scopeOwnedAgentIds,
} from "../../../modules/telemetry/index.js";
import { composeSchedulesForOwner } from "../../../modules/schedules/index.js";
import {
  composeKitReportsForOwner,
  composeStarterKitsForOwner,
  createKitSeedDelivery,
} from "../../../modules/starter-kits/index.js";
import {
  composeProfileResolverOn,
  composeProfilesForOwner,
} from "../../../modules/profiles/index.js";
import { composeFeaturesForOwner } from "../../../modules/features/index.js";
import {
  composeChatFormPreferencesForOwner,
  createChatFormPreferencesReader,
} from "../../../modules/chat-forms/index.js";
import { composeSkillsModule } from "../../../modules/skills/compose.js";
import { composeFilesModule } from "../../../modules/files/files-service.js";
import { composeAgentSessions } from "../../../modules/agent-sessions/index.js";
import {
  damKeyPortOf,
  composeAgentSecretRequestsForOwner,
  composeConnectionsForOwner,
  composeSecretRequestsForOwner,
} from "../../../modules/connections/compose.js";
import { oauthCallbackUrl } from "../../../modules/connections/domain/oauth-callback-url.js";
import {
  composeApprovalsService,
  composeEgressProposalsForOwner,
} from "../../../modules/approvals/compose.js";
import { composeAttentionService } from "../../../modules/attention/compose.js";
import { composeCostReviewsForOwner } from "../../../modules/cost-reviews/index.js";
import { composeSecurityChecksForOwner } from "../../../modules/assistant-schedules/index.js";
import { createApprovalsRepository } from "../../../modules/approvals/infrastructure/approvals-repository.js";
import { agentsAnsweredFor } from "../../../modules/approvals/domain/types.js";
import { composeUsageForOwner } from "../../../modules/usage/compose.js";
import { ownsRegisteredAgent } from "../../../modules/usage/infrastructure/agents-postgres-repository.js";
import {
  composeEgressRulesModule,
  createConnectionRulesSyncAdapter,
  composeBoundaryReach,
  createEgressRuleMatchAdapter,
  createEgressRuleWriterAdapter,
  createKitRulesSeederAdapter,
} from "../../../modules/egress-rules/compose.js";
import {
  composeWebSearchForOwner,
  createWebSearchRuleWriter,
} from "../../../modules/web-search/compose.js";
import { createL7HostsPortFor } from "../../../modules/agent-store/l7-hosts.js";
import {
  findAgentByConversation,
  bindConversation,
  unbindConversation,
} from "../../../modules/channels/infrastructure/telegram-conversations-repository.js";
import { createSlackDmBridgesRepository } from "../../../modules/channels/infrastructure/slack-dm-bridges-repository.js";
import type { ApiServerDeps } from "../deps.js";

/* UNIT_BOUNDARY_DESCRIPTION: How a Bridge refusal reaches a caller: a code the
 * CLI can branch on, never a silent success, and the part that persisted named
 * in the message so a partial connect is reported rather than hidden. A
 * Slack-side failure is a precondition — the workspace or the app said no. */
function slackDmError(
  code: SlackDmFailureCode,
  message: string,
  partial?: SlackDmFailurePartial,
): TRPCError {
  const trpcCode =
    code === "agent-not-found"
      ? "NOT_FOUND"
      : code === "linked-to-another-account" ||
          code === "linked-to-another-workspace"
        ? "CONFLICT"
        : "PRECONDITION_FAILED";
  const persisted = partial
    ? ` (${[
        partial.link === undefined ? null : `link ${partial.link}`,
        partial.binding === undefined ? null : `binding ${partial.binding}`,
        partial.helloPosted === undefined
          ? null
          : `hello ${partial.helloPosted ? "posted" : "not posted"}`,
      ]
        .filter(Boolean)
        .join(", ")} in ${partial.dmChannelId})`
    : "";
  return new TRPCError({
    code: trpcCode,
    message: `${message}${persisted}`,
    cause: partial,
  });
}

export function createApiContextFactory(boot: ApiServerDeps) {
  const {
    config,
    api,
    db,
    assistantFirstResultLock,
    channelManager,
    slackDm,
    telegramBindFlows,
    slackBindFlows,
    seedSources,
    spendForOwner,
    spendCeilingsForOperator,
    spendHold,
    userBudgetsForOperator,
    loginTestimonials,
    providerStatus,
    outageAlerts,
    wrapperFrameSender,
    presetSeeder,
    platformAccess,
    trustedHosts,
    insideHosts,
    restrictedEgress,
    restrictedConnections,
    agentCleanupHooks,
    environmentsFor,
    secretStore,
    runtimeMutator,
    outboxRepo,
    contributionsProgress,
    onboardingChecklists,
    gettingStarted,
    sidebarOrder,
    ownerActivity,
    sessionPins,
    browserStreamTickets,
    getAgentCapabilities,
    schedulesBoot,
    listRegisteredAgentIds,
    subPseudonymizer,
    telemetryReader,
    terms,
    isTermsAccepted,
    e2e,
    k8sClient,
    agentsRepo,
    templatesRepo,
    harnessCatalog: harnesses,
    starterKitsRepo,
    kitUpstream,
    linkedKits,
    featuredKits,
    firePair,
    connectionsBoot,
    apiKeysModule,
    satellitesBoot,
    liveEvents,
    userDirectory,
    wakeAgent,
    artifactLibraryFor,
    sessionMessages,
  } = boot;

  const defaultLimits = {
    cpu: config.agentDefaultCpuLimit,
    memory: config.agentDefaultMemoryLimit,
  };
  const readChatFormPreferences = createChatFormPreferencesReader(db);
  const isRegisteredAgentId = ownsRegisteredAgent(db, subPseudonymizer);

  const agentResource = composeAgentResources({ db, repo: agentsRepo });
  const agentSessions = composeAgentSessions({
    namespace: config.namespace,
    sessionMessages,
  });
  const egressRulesRepo = createEgressRulesRepository(db);
  const environmentsRepo = createEnvironmentsRepository(db);
  const approvalsRepo = createApprovalsRepository(db);
  const artifactOwners = createArtifactOwnerLookup(db);
  const subAgentsOf = composeSubAgentsOf(db);
  const enforcement = createEnforcement({
    agentResource,
    subAgentsOf,
    agentsOfAccount: async (account) =>
      (await agentsRepo.list(ownerOfAccount(account))).map((agent) => ({
        id: agent.id,
        restricted: agent.restricted === true,
      })),
    resourcesOf: createResourceResolver({
      agent: agentResource,
      schedule: (id) => schedulesBoot.repo.getById(id),
      egressRule: (id) => egressRulesRepo.getById(id),
      environment: (id) => environmentsRepo.get(id),
      approval: async (id) => {
        const row = await approvalsRepo.getPending(id);
        return row && { agentIds: agentsAnsweredFor(row) };
      },
      artifact: (id) => artifactOwners.getById(id),
    }),
  });

  /* UNIT_BOUNDARY_DESCRIPTION: the Agents of other accounts whose artifacts a person signed in reads as their editor, sub-agents included, each asked of the one access decision. */
  const agentEditors = createAgentEditorsRepository(db);
  const sharedArtifactAgents = async (caller: Authenticated, owner: string) => {
    const email = signedInEmailOf(caller);
    if (email === null) return [];
    const edited = await agentEditors.agentIdsFor(email);
    const below = (await Promise.all(edited.map(subAgentsOf))).flat();
    const agents = await Promise.all(
      [...new Set([...edited, ...below])].map(agentResource),
    );
    return agents.flatMap((agent) =>
      agent !== null &&
      agent.account.owner !== owner &&
      authorize(caller, "artifacts:read", agent).allowed
        ? [{ agentId: agent.id, owner: agent.account.owner }]
        : [],
    );
  };

  /* UNIT_BOUNDARY_DESCRIPTION: the services of one decided request, made for what it was allowed: the account's data, budget and Connections, reaching the Agents the decision named, with every change attributed to the principal that acts. */
  const servicesFor = (
    access: RequestAccess,
    caller: Authenticated,
    surface: string,
    before: Pick<ApiContext, "enforce">,
  ): ApiContext => {
    const owner = ownerOfAccount(access.account);
    const actor = access.actor.id;
    const wholeAccount = accountWideAgents(access) === "*";
    /* UNIT_BOUNDARY_DESCRIPTION: asked by the calls that are decided on the account and name its Agents in their input: a user's key is refused there for a Restricted Agent, as it is on a call decided on the Agent, and the refusal is recorded. */
    const notWithheld = (
      permission: Permission,
      agentIds: string | readonly string[],
      path: string,
    ) =>
      refuseWithheld(caller, access, permission, agentIds, {
        path,
        type: "mutation",
      });
    /* UNIT_BOUNDARY_DESCRIPTION: whether a person signed in asks for themselves, on their own account. Only then does a switch give or take away a Schedule, and only then is the assistant provisioned: a key, an Agent and an editor on someone else's Agent may write the flag, and nothing follows from it. */
    const personRequest =
      caller.credential.kind === "session" &&
      access.actor.kind === "user" &&
      accountOfUser(access.actor.id) === access.account;
    const { features } = composeFeaturesForOwner({
      db,
      owner: owner,
      surface,
      modes: config.featureModes,
    });
    /* UNIT_BOUNDARY_DESCRIPTION: whether a feature is on for this person — the install's mode, and in `user` their own switch — asked so that a mode set to `on` or `off` costs no read at all. */
    const featureOn = (feature: FeatureId) => async (): Promise<boolean> => {
      const mode = config.featureModes[feature];
      if (mode === "on") return true;
      if (mode !== "user") return false;
      return featureOnForUser(mode, (await features.flags())[feature]);
    };
    /* UNIT_BOUNDARY_DESCRIPTION: who acts in this request, for every write that grants an Agent something or that only the owner makes. Each such write is bounded by this, in its own service. */
    const acting: ActingPrincipal = {
      principal: { kind: access.actor.kind, id: access.actor.id },
      parentOf: storedParentOf(db),
    };
    const signedIn = caller.credential.kind === "session";
    const refuseUndecidableWrite = refuseUndecidable(acting, signedIn);
    const connections = composeConnectionsForOwner({
      ownerId: owner,
      signedIn,
      parentOf: storedParentOf(db),
      grantCheck: { ...acting, reaches: composeBoundaryReach(db) },
      restrictedConnections,
      insideHosts,
      db,
      templates: connectionsBoot.templates,
      oauthEngine: connectionsBoot.oauthEngine,
      githubAppEngine: connectionsBoot.githubAppEngine,
      s3CredentialProbe: connectionsBoot.s3CredentialProbe,
      providerKeyProbe: connectionsBoot.providerKeyProbe,
      secretStore,
      runtimeMutator,
      agentsRepo,
      connectionRulesSync: createConnectionRulesSyncAdapter(db),
      oauthCallbackUrl: oauthCallbackUrl(config.uiBaseUrl),
      brandName: config.brand.name,
      curveBenderDeploymentKey: config.curveBenderDeployment?.apiKey ?? null,
      harnesses,
      providerModelCatalog: connectionsBoot.providerModelCatalog,
      damKey: damKeyPortOf(apiKeysModule, owner, config.brand.name),
      mcpToolLister: connectionsBoot.mcpToolLister,
      newAgentProvider: async () => {
        const chosen = await newAgentDefault();
        return chosen
          ? { connectionId: chosen.connectionId, harness: chosen.harness }
          : null;
      },
    });

    const secretRequests = composeSecretRequestsForOwner({
      ownerId: owner,
      db,
      uiBaseUrl: config.uiBaseUrl,
      stores: connectionsBoot.secretRequestStores,
      templates: connectionsBoot.templates,
      connections,
      agentName: async (agentId) =>
        (await agentsRepo.get(agentId, owner))?.name ?? null,
    });
    const agentSecretRequests = composeAgentSecretRequestsForOwner({
      ownerId: owner,
      db,
      uiBaseUrl: config.uiBaseUrl,
      stores: connectionsBoot.secretRequestStores,
      templates: connectionsBoot.templates,
    });
    const egressProposals = composeEgressProposalsForOwner({
      db,
      ruleMatcher: createEgressRuleMatchAdapter(db, restrictedEgress),
      parentOf: storedParentOf(db),
      reaches: composeBoundaryReach(db),
      ownerSub: owner,
      isRestricted: restrictedEgress.isRestricted,
    });
    const { budgets, storageGate } = composeBudgetsModule({
      k8s: k8sClient,
      owner: owner,
      cpuPool: {
        defaultCpu: config.defaultUserCpuBudget,
        machineCpus: config.vmMachineCpus,
        agentStore: { authority: config.agentStore, db },
      },
      listAgentIds: async () => (await agentsRepo.list(owner)).map((a) => a.id),
      isSlackUnlinked: async () =>
        channelManager.availableChannels()[ChannelType.Slack] === true &&
        (await findExternalUsersByIdentity(db)(ChannelType.Slack, owner))
          .length === 0,
    });
    const { profiles, resolveProfile, newAgentDefault } =
      composeProfilesForOwner({
        db,
        subPseudonymizer,
        owner: owner,
        agentBinding: accountWideAgents(access),
        catalog: harnesses,
        sharedCurveBender: config.curveBenderDeployment !== null,
        // UNIT_BOUNDARY_DESCRIPTION: the deployment owns that Connection only while its key is set, so only then does a create reconcile it.
        ...(config.curveBenderDeployment && {
          reconcileConnections: () => connections.reconcileManagedConnections(),
        }),
        republish: (agentId) => harnessConfig.republishDefaults(agentId),
        settingsProblem: async (pair) => {
          const catalog = await connections.modelCatalog();
          return defaultSettingsProblem(catalog.harnesses, catalog, pair);
        },
        restrictedFit: async (agentId) => {
          if ((await agentsRepo.get(agentId))?.restricted !== true) return null;
          const catalog = await connections.modelCatalog(undefined, {
            inHouseOnly: true,
          });
          const harnessesOffered = new Set(
            catalog.harnesses.map((h) => h.name),
          );
          const models = new Set(
            catalog.providers.flatMap((p) =>
              p.models.map((m) => `${p.template} ${m.name}`),
            ),
          );
          return (profile) =>
            harnessesOffered.has(profile.harness) &&
            models.has(`${profile.providerTemplate} ${profile.model}`) &&
            (profile.subagentModel === null ||
              models.has(
                `${profile.subagentProviderTemplate} ${profile.subagentModel}`,
              ));
        },
      });
    const { agents, isOwnedAgent } = composeAgentsModule({
      clearDmOptOut: createSlackDmBridgesRepository(db).clearOptOut,
      api,
      resolveSlackWorkspace: boot.resolveSlackWorkspace,
      isRestricted: restrictedEgress.isRestricted,
      slackChannelMembership: (keycloakSub, slackChannelId, teamId) =>
        channelManager.slackChannelMembership(
          keycloakSub,
          slackChannelId,
          teamId,
        ),
      agentStateCache: boot.agentStateCache,
      agentStore: { authority: config.agentStore },
      namespace: config.namespace,
      agentIdleTimeoutMinutes: config.agentIdleTimeoutMinutes,
      agentDefaultLimits: defaultLimits,
      install: agentsInstallSettings(config, harnesses),
      storageGate,
      owner: owner,
      actor: actor,
      viewer: caller,
      refuseUndecidable: refuseUndecidableWrite,
      resolveUserEmail: (sub) => userDirectory.resolveBySub(sub),
      db,
      telegramBinding: telegramBindFlows
        ? {
            peekFlow: telegramBindFlows.peek,
            consumeFlow: telegramBindFlows.consume,
            findAgentByConversation: findAgentByConversation(db),
            bind: bindConversation(db),
            postMessage: (agentId, conversationId, text) =>
              channelManager.postMessage(agentId, ChannelType.Telegram, text, {
                conversationId,
              }),
            listConversations: (agentId) =>
              channelManager.listConversations(agentId, ChannelType.Telegram),
            unbind: unbindConversation(db),
          }
        : undefined,
      slackBinding: {
        peekFlow: slackBindFlows.peek,
        consumeFlow: slackBindFlows.consume,
        postMessage: (agentId, slackChannelId, text) =>
          channelManager.postMessage(agentId, ChannelType.Slack, text, {
            conversationId: slackChannelId,
          }),
        ownsSlackAccount: (sub, teamId, slackUserId) =>
          slackDm.ownsSlackAccount(sub, { teamId, slackUserId }),
        isAssistant: async (agentId) =>
          (await assistants.state())?.agentId === agentId,
        welcome: (agentId, teamId, dmChannelId) =>
          channelManager.slackWelcome(agentId, teamId, dmChannelId),
        brand: config.brand,
      },
      resolveSlackConversationLabels: (refs) =>
        channelManager.resolveSlackConversationLabels(refs),
      readSlackLoopGuardDrops: (slackChannelIds) =>
        createSlackLoopGuardDropsRepository(db).readMany(slackChannelIds),
      readTemplateSpec: templatesRepo.readSpec,
      presetSeeder,
      cleanupHooks: agentCleanupHooks,
      runtimeMutator,
      contributionsProgress,
      onboardingChecklists,
      grantProvisioner: connectionGrantProvisioner(connections, harnesses),
      agentAccess: platformAccess,
      newAgentDefault,
      startPair: composeStartPair({
        db,
        subPseudonymizer,
        owner: owner,
        ownerCatalog: (options) => connections.modelCatalog(undefined, options),
      }),
      copyToolApproval: composeToolApprovalCopy({
        db,
        subPseudonymizer,
        owner,
      }),
    });
    const agentExists = async (agentId: string) =>
      (await agents.get(agentId)) !== null;
    const { schedules } = composeSchedulesForOwner({
      boot: schedulesBoot,
      owner: owner,
      agentBinding: access.agents,
      agentExists,
    });
    const provisioning = assistantProvisioningGuard();
    const { assistants, ensure: ensureAssistant } = composeAssistantsForOwner({
      db,
      owner: owner,
      assistantName: config.brand.assistantName,
      brandName: config.brand.name,
      admitted: () => isTermsAccepted(owner),
      agentOf: (agentId) => agentsRepo.getLive(agentId, owner),
      agents,
      gettingStarted,
      firstResultLock: assistantFirstResultLock,
      damConnection: () => connections.ensureDamConnection(),
    });
    const securityCheckOn = featureOn("security-check");
    const securityChecks = composeSecurityChecksForOwner({
      db,
      owner: owner,
      assistantName: config.brand.assistantName,
      mode: config.featureModes["security-check"],
      enabled: securityCheckOn,
      assistantAgentId: async () => {
        const state = await assistants.state();
        if (state === null || !state.ready) return null;
        const agent = await agentsRepo.getLive(state.agentId, owner);
        return agent === null ? null : state.agentId;
      },
      ownsAgent: (agentId) => agentsRepo.isOwnedBy(agentId, owner),
      schedules,
    });
    const skills = composeSkillsModule({
      agentStateCache: boot.agentStateCache,
      agentStore: { authority: config.agentStore },
      surface,
      api,
      namespace: config.namespace,
      owner: owner,
      db,
      seedSources,
      brandName: config.brand.name,
      runtimeMutator,
      templatesRepo,
      runtimeProgress: contributionsProgress,
    });
    const l7Hosts = createL7HostsPortFor({
      authority: config.agentStore,
      k8s: k8sClient,
      db,
    });
    const chatSessionPair = (agentId: string) =>
      firePair(agentId, "chat", {}).catch((err: unknown) => {
        if (isNoDefaultModelError(err))
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: `${err.message.charAt(0).toUpperCase()}${err.message.slice(1)}.`,
          });
        throw err;
      });
    const { starterKits } = composeStarterKitsForOwner({
      owner: owner,
      repo: starterKitsRepo,
      agents,
      schedules,
      connections,
      skills,
      surface,
      readTemplateSpec: templatesRepo.readSpec,
      wakeAgent,
      markAgentOnboarded: (agentId, at) =>
        agentsRepo.patchAnnotation(agentId, ANN_STARTER_KIT_ONBOARDED, at),
      runtimeMutator,
      sessionPair: chatSessionPair,
      egressRules: createKitRulesSeederAdapter(db, l7Hosts),
      kitUpstream,
      kitUpdateMarks: createKitUpdateMarks(agentsRepo),
      stampKit: createKitStamp(agentsRepo),
      kitClaim: createKitClaim(agentsRepo),
      kitSeed: createKitSeedDelivery({
        capabilities: getAgentCapabilities,
        runtimeMutator,
        readEventReport: (agentId, eventId) =>
          outboxRepo.readEventReport(agentId, eventId),
      }),
      linkedKits,
      featured: featuredKits,
      chatFormPreferences: readChatFormPreferences,
    });
    const kitReports = composeKitReportsForOwner({
      owner,
      agents,
      checklists: onboardingChecklists,
      markAgentOnboarded: (agentId, at) =>
        agentsRepo.patchAnnotation(agentId, ANN_STARTER_KIT_ONBOARDED, at),
      marks: createKitUpdateMarks(agentsRepo),
    });
    const isAgentOwnedBy = async (agentId: string, ownerSub: string) =>
      (await agentExists(agentId)) && ownerSub === owner;
    const chatFormPreferences = composeChatFormPreferencesForOwner({
      db,
      ownerSub: owner,
      isAgentOwnedBy,
    });
    const egressRuleWriter = createEgressRuleWriterAdapter(db, l7Hosts);
    const { service: egressRules } = composeEgressRulesModule({
      db,
      ownerSub: owner,
      actor: actor,
      acting,
      signedIn,
      resolveUserEmail: (sub) => userDirectory.resolveBySub(sub),
      isAgentOwnedBy,
      l7Hosts,
      presetSeeder,
      trustedHosts,
      insideHosts,
      platformAccess,
    });
    const { service: approvals } = composeApprovalsService({
      db,
      ownerSub: owner,
      actor: actor,
      actorEmail: signedInEmailOf(caller),
      agentBinding: access.agents,
      wholeAccount,
      isAgentOwnedBy: (agentId, ownerSub) =>
        agentsRepo.isOwnedBy(agentId, ownerSub),
      egressRuleWriter,
      webSearchRuleWriter: createWebSearchRuleWriter(db),
      wrapperFrameSender,
      approvedPostSender: {
        send: async ({ agentId, conversationId, teamId, text }) => {
          const posted = await channelManager.postMessage(
            agentId,
            ChannelType.Slack,
            text,
            { approvedOutside: { conversationId, teamId } },
          );
          return "error" in posted ? { error: posted.error } : { ok: true };
        },
      },
    });
    const webSearch = composeWebSearchForOwner({
      db,
      refuseUndecidable: refuseUndecidableWrite,
      controlOf: webSearchControlOf({
        agentOf: (agentId) => agentsRepo.get(agentId),
        parentOf: storedParentOf(db),
      }),
      platformSearch: config.webSearchApiKey !== null,
      ownerSub: owner,
      actor: actor,
      resolveUserEmail: (sub) => userDirectory.resolveBySub(sub),
      isAgentOwnedBy,
    });
    const costReviews = composeCostReviewsForOwner({
      db,
      owner: owner,
      floors: {
        minWeeklyUsd: config.costReviewMinWeeklyUsd,
        minWeeklyBobcoins: config.costReviewMinWeeklyBobcoins,
      },
      ownedAgents: async () =>
        (await agentsRepo.list(owner)).flatMap((agent) =>
          agent.createdAt
            ? [{ id: agent.id, createdAt: new Date(agent.createdAt) }]
            : [],
        ),
      spendHold,
      sessionPair: chatSessionPair,
      runtimeMutator,
      wakeAgent,
    });
    const attention = composeAttentionService({
      db,
      ownerSub: owner,
      ownsApproval: async (approvalId) =>
        (await createApprovalsRepository(db).getPending(approvalId))
          ?.ownerSub === owner,
      ownsAgent: async (agentId) =>
        !access.withheld?.includes(agentId) &&
        (await agentsRepo.isOwnedBy(agentId, owner)),
      ownedAgentIds: async () =>
        (await agentsRepo.list(owner))
          .map((agent) => agent.id)
          .filter((id) => !access.withheld?.includes(id)),
      ...(access.withheld ? { withheld: access.withheld } : {}),
      pinnedKeys: () => sessionPins.pinnedKeysOf(owner),
      defaultModelNotices: async () =>
        createDefaultModelNoticeReader(
          db,
          resolveProfile,
        )((await agentsRepo.list(owner)).map((agent) => agent.id)),
      outageAlerts: () => outageAlerts.noticesFor(owner, new Date()),
      costReviews: () => costReviews.offers(),
      securityCheck: () => securityChecks.current(),
    });
    const files = composeFilesModule(
      agentsRepo,
      config.namespace,
      owner,
      surface,
    );
    const apiKeys = apiKeysModule.createService({
      ownerSub: owner,
      surface,
    });
    const satellites = satellitesBoot.serviceFor(owner, access.agents);
    /* UNIT_BOUNDARY_DESCRIPTION: the defaults a runtime follows are settled for their run here, so the event carries the native subagent keys derived from each pair (D193B). */
    const runBoundary = createRunBoundary({
      inputsOf: async (agentId) => ({
        capabilities: await getAgentCapabilities(agentId),
        catalog: await connections.modelCatalog(agentId),
      }),
    });
    const { service: harnessConfig } = composeHarnessConfigModule({
      boundary: runBoundary,
      resolveProfileOn: composeProfileResolverOn(subPseudonymizer),
      catalog: harnesses,
      resolveProfile,
      db,
      outboxRepo,
      ownerSub: owner,
      surface,
      runtimeMutator,
      isOwnedAgent,
      getCapabilities: getAgentCapabilities,
      ownerCatalog: (agentId) => connections.modelCatalog(agentId),
      specHarness: async (agentId) =>
        (await agentsRepo.get(agentId))?.spec.harness,
      hiddenHarnesses: async () => hiddenHarnessesFor(await features.flags()),
      isRestricted: async (agentId) =>
        (await agentsRepo.get(agentId))?.restricted === true,
    });
    const scope = artifactScopeOf(access.agents, access.withheld);
    const artifactLibrary = artifactLibraryFor(owner, surface, {
      ...(scope ? { scope } : {}),
      ...(access.actor.kind === "user" && actor !== owner
        ? { editor: { id: actor, email: signedInEmailOf(caller) } }
        : {}),
      ...(personRequest
        ? { sharedAgents: () => sharedArtifactAgents(caller, owner) }
        : {}),
      agentExists,
      validateChoice: (agentId, pair, references) =>
        harnessConfig.validateChoice(agentId, pair, references),
    });
    const listOwnedAgentIds = async (): Promise<string[]> => {
      const [live, registered] = await Promise.all([
        agents.list(),
        listRegisteredAgentIds(owner),
      ]);
      return scopeOwnedAgentIds({
        liveIds: live.map((a) => a.id),
        registeredIds: registered,
        granted: access.agents,
      });
    };
    const metrics = telemetryReader
      ? createMetricsService({
          reader: telemetryReader,
          listOwnedAgentIds,
        })
      : createDisabledMetricsService();
    const telemetry = telemetryReader
      ? createTelemetryService({
          reader: telemetryReader,
          ownedAgentIds: async () => {
            const [live, registered] = await Promise.all([
              agentsRepo.list(owner),
              listRegisteredAgentIds(owner),
            ]);
            return scopeOwnedAgentIds({
              liveIds: live.map((agent) => agent.id),
              registeredIds: registered,
              granted: access.agents,
            });
          },
          isLiveOwnedAgent: async (agentId) =>
            (await agentsRepo.get(agentId, owner)) !== null,
          isRegisteredAgent: (agentId) => isRegisteredAgentId(agentId, owner),
          granted: access.agents,
        })
      : createDisabledTelemetryService();

    /* UNIT_BOUNDARY_DESCRIPTION: a release can change the procedure of the security check, and a Schedule made before it still holds the old task, so a person's first request to a replica puts the current text over it. It rides on the assistant's provisioning, which nothing waits for; a failure is written here because that guard reports none, and the next request tries again. */
    const refreshSecurityCheck = async (): Promise<void> => {
      try {
        await securityChecks.refresh();
      } catch (err) {
        process.stderr.write(
          `[security-check] ${owner}: could not bring the check's task up to date: ${(err as Error).message}\n`,
        );
      }
    };

    /* UNIT_BOUNDARY_DESCRIPTION: the assistant is on for everyone, so a person's first request gives them one — once, and never again after they delete theirs. It runs behind the replica's guard and is never awaited: a create takes as long as it takes, the person's page is answered without it, and the UI picks the Agent up from the agents live hint. It reads the person's record first, which is one indexed read for anyone who already has it. A request from an API key or from an Agent's own credentials is not a person arriving, so it gives nothing. */
    const provisionAssistant = (): void => {
      if (!personRequest) return;
      provisioning.start(owner, async () => {
        await ensureAssistant();
        if (config.featureModes["security-check"] === "on")
          await securityChecks.ensure();
        await refreshSecurityCheck();
      });
    };

    /* UNIT_BOUNDARY_DESCRIPTION: the security check follows the assistant. When the onboarding reset makes a person's assistant again, the check they have on moves to the new Agent, since its Schedule went with the old one. A failure is logged, not raised: the assistant itself was made. */
    const securityCheckFollowsAssistant = async (): Promise<void> => {
      try {
        if (await securityCheckOn()) await securityChecks.ensure();
      } catch (err) {
        process.stderr.write(
          `[security-check] ${owner}: could not follow the assistant: ${(err as Error).message}\n`,
        );
      }
    };

    const ctx: ApiContext = {
      templates: templatesRepo,
      harnesses,
      agents,
      schedules,
      channels: {
        available: channelManager.availableChannels(),
        telegramBotUsername: () => channelManager.telegramBotUsername(),
        setChoice: async ({
          agentId,
          type,
          slackChannelId,
          conversationId,
          pair,
          ...references
        }) => {
          await harnessConfig.validateChoice(agentId, pair, references);
          await createChannelProfiles(db, resolveProfile).set({
            agentId,
            channel: { type, id: slackChannelId ?? conversationId ?? "" },
            pair,
            references,
          });
        },
        slackDm: {
          status: () => slackDm.status(owner),
          connect: async (input) => {
            const result = await slackDm.connect(owner, input);
            if (!result.ok)
              throw slackDmError(result.code, result.message, result.partial);
            return {
              teamId: result.teamId,
              slackUserId: result.slackUserId,
              dmChannelId: result.dmChannelId,
              link: result.link,
              binding: result.binding,
              isDefault: result.isDefault,
              helloPosted: result.helloPosted,
            };
          },
          disconnect: async (input) => {
            const result = await slackDm.disconnect(owner, input);
            if (!result.ok)
              throw slackDmError(result.code, result.message, result.partial);
            return {
              disconnected: result.disconnected,
              threadsReleased: result.threadsReleased,
              linksRemoved: result.linksRemoved,
              incomplete: result.incomplete,
            };
          },
        },
        slackChannelChoices: async () => {
          if (access.actor.kind !== "user") return { linked: false };
          const [choices, installs] = await Promise.all([
            channelManager.slackChannelChoices(access.actor.id),
            listSlackInstalls(db)(),
          ]);
          return withWorkspaceNames(
            choices,
            new Map(installs.map((i) => [i.teamId, i.teamName])),
          );
        },
      },
      connections: {
        ...connections,
        setGrantToolAccess: async (input) => {
          const call = "connections.setGrantToolAccess";
          notWithheld("credentials:manage", input.agentId, call);
          return connections.setGrantToolAccess(input);
        },
      },
      secretRequests,
      agentSecretRequests,
      skills,
      approvals,
      attention,
      costReviews: {
        ...costReviews,
        start: async (agentId) => {
          notWithheld("costReviews:manage", agentId, "costReviews.start");
          return costReviews.start(agentId);
        },
        dismiss: async (agentIds) => {
          notWithheld("costReviews:manage", agentIds, "costReviews.dismiss");
          return costReviews.dismiss(agentIds);
        },
      },
      securityChecks: {
        ...securityChecks,
        enable: async () => {
          if (personRequest) await securityChecks.enable();
        },
        disable: async () => {
          if (personRequest) await securityChecks.disable();
        },
        setLevel: async (level) => {
          if (personRequest) await securityChecks.setLevel(level);
        },
      },
      egressRules,
      egressProposals,
      webSearch,
      environments: appsGatedByFeature(
        environmentsFor(owner),
        featureOn("apps"),
      ),
      starterKits: {
        ...starterKits,
        applyToAgent: async (input) => {
          notWithheld("kits:manage", input.agentId, "starterKits.applyToAgent");
          return starterKits.applyToAgent(input);
        },
        updateChanges: async (agentId) => {
          notWithheld("kits:read", agentId, "starterKits.updateChanges");
          return starterKits.updateChanges(agentId);
        },
        startUpdate: async (agentId) => {
          notWithheld("kits:manage", agentId, "starterKits.startUpdate");
          return starterKits.startUpdate(agentId);
        },
        skipUpdate: async (agentId) => {
          notWithheld("kits:manage", agentId, "starterKits.skipUpdate");
          return starterKits.skipUpdate(agentId);
        },
      },
      kitReports,
      artifactLibrary,
      profiles,
      features,
      chatFormPreferences,
      gettingStarted: gettingStarted.forOwner(owner),
      sidebarOrder: sidebarOrder.forOwner(owner),
      ownerActivity: { touch: () => ownerActivity.touch(owner) },
      sessionPins: sessionPins.forOwner(owner, (agentId) =>
        agentsRepo.isOwnedBy(agentId, owner),
      ),
      /* UNIT_BOUNDARY_DESCRIPTION: a ticket for one Agent's browser stream, for the person who asks. The call was decided on that Agent before it got here. A key gets none: the panel is opened by a person signed in, and a socket opened by ticket is not watched for a key that is revoked. */
      browserStream: {
        ticket: async (agentId, viewerOrigin) => {
          if (caller.credential.kind !== "session")
            throw new TRPCError({
              code: "FORBIDDEN",
              message:
                "Only a person signed in opens an agent's browser panel.",
            });
          return browserStreamTickets.mint({
            agentId,
            caller,
            surface,
            viewerOrigin,
          });
        },
      },
      agentSessions,
      files,
      harnessConfig,
      links: config.links,
      machineLinks: composeMachineLinksForOwner({ k8s: k8sClient, owner }),
      liveEvents,
      metrics,
      telemetry,
      terms,
      usage: composeUsageForOwner(owner),
      e2e,
      apiKeys,
      satellites,
      satelliteWorker: satellitesBoot.workerOps,
      budgets,
      spend: spendForOwner({
        ownerSub: owner,
        acting,
        signedIn,
        agentBinding: access.agents,
        wholeAccount,
        isAgentOwnedBy: (agentId, ownerSub) =>
          agentsRepo.isOwnedBy(agentId, ownerSub),
      }),
      spendCeilings: spendCeilingsForOperator(owner),
      userBudgets: userBudgetsForOperator(owner),
      loginTestimonials: loginTestimonials.forOperator(owner),
      providerStatus,
      caller,
      access,
      assistants: {
        ...assistants,
        resetOnboarding: async () => {
          const result = await assistants.resetOnboarding();
          await securityCheckFollowsAssistant();
          return result;
        },
      },
      provisionAssistant,
      e2eEnabled: config.e2eEnabled,
      featureModes: config.featureModes,
      telemetryBackend: telemetryReader !== null,
      enforce: before.enforce,
    };
    return ctx;
  };

  /* UNIT_BOUNDARY_DESCRIPTION: the context a request starts with: no service until the enforcement point has decided a call, then the services of what it allowed. A request that asks the same access again, such as the calls of one socket, reuses the services made for it; each call is still decided afresh. The assistant is provisioned for a person signed in, on their own account. */
  const forRequest = (caller: Authenticated, surface: string): ApiContext => {
    const made = new Map<string, ApiContext>();
    const servicesOf = (access: RequestAccess): ApiContext => {
      const key = `${access.account}\u0000${access.agents === "*" ? "*" : access.agents.join(",")}`;
      const known = made.get(key);
      if (known) return known;
      const ctx = servicesFor(access, caller, surface, { enforce });
      made.set(key, ctx);
      return ctx;
    };
    const enforce: ApiContext["enforce"] = async (permission, target, call) =>
      servicesOf(await enforcement.decide(caller, permission, target, call));
    const { principal, credential } = caller;
    const provisionAssistant = (): void => {
      if (principal.kind !== "user" || credential.kind !== "session") return;
      servicesOf({
        actor: principal,
        account: accountOfUser(principal.id),
        agents: "*",
      }).provisionAssistant();
    };
    return contextBeforeDecision({
      caller,
      enforce,
      terms,
      provisionAssistant,
      e2eEnabled: config.e2eEnabled,
      featureModes: config.featureModes,
      telemetryBackend: telemetryReader !== null,
    });
  };

  return { forRequest, enforcement };
}
