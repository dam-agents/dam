import { getLogger } from "../../core/logger.js";
import type { RefuseUndecidable } from "../../core/escalation.js";
import {
  PROVIDER_TEMPLATE_IDS,
  providerTypeForTemplateId,
  type AgentDefaultProvider,
  type HarnessCatalog,
  type ProviderPresetType,
} from "api-server-api";
import type { InfraAgent } from "./infrastructure/agent-mappers.js";
import type * as k8s from "@kubernetes/client-node";
import type { Subscription } from "rxjs";
import type { Db } from "db";
import { emit, EventType } from "../../events.js";
import type { AgentsService, ConnectionsService } from "api-server-api";
import { createK8sClient } from "./infrastructure/k8s.js";
import type {
  AgentStateCache,
  RunningAgentStateCache,
} from "./infrastructure/agent-state-cache.js";
import { createAgentRegistrySecretPort } from "./infrastructure/agent-registry-secret-port.js";
import { createAgentSecretRefPort } from "./infrastructure/agent-secret-ref-port.js";
import { createAgentServiceStatusClient } from "./infrastructure/agent-service-status-client.js";
import { createUnitOfWork } from "../../core/unit-of-work.js";
import {
  createAgentsRepository,
  type AgentsRepository,
} from "./infrastructure/agents-repository.js";
import { createControlAgentsRepository } from "../agent-store/agents-repository.js";
import { readsRows, type AgentStoreMode } from "../agent-store/fence.js";
import { createAgentsRuntimeRepo } from "../runtime-delivery/infrastructure/outbox-repo.js";
import { createAgentEnvRepository } from "./infrastructure/agent-env-repository.js";
import { createAgentEditorsRepository } from "./infrastructure/agent-editors-repository.js";
import { createAgentParentsRepository } from "./infrastructure/agent-parents-repository.js";
import { agentResource } from "./domain/agent-resource.js";
import {
  parentFactsReader,
  parentPayerReader,
  type ActingAsOwner,
} from "./services/parent-facts.js";
import { createXactLock } from "../../core/xact-lock.js";
import {
  agentGrantLockKey,
  createConnectionsRepository,
} from "../connections/index.js";
import type { AgentResource, Authenticated } from "api-server-api";
import {
  createAgentsService,
  type AgentCleanupHook,
  type PresetSeeder,
  type ContributionsProgressPort,
  type OnboardingChecklistReader,
  type StorageGatePort,
  type TelegramBindingPort,
  type SlackBindingPort,
} from "./services/agents-service.js";
import {
  hasAnyBinding,
  listChannelsByOwner,
  listChannelsByAgent,
  deleteChannelByType,
  deleteSlackChannelByAgent,
  findSlackBindingsByChannelId,
  claimSlackDefaultIfVacantTx,
  handSlackDefaultToFirstReachableTx,
  upsertChannelTx,
  listChannelsByAgentTx,
  confineRestrictedAgentBindings,
} from "./infrastructure/channel-bindings-repository.js";
import {
  getProfile,
  upsertProfile,
  tombstoneProfile,
  retireProfile,
  listLiveProfileAgentIds,
  listProfileIdsForReconcile,
} from "./infrastructure/public-agent-profile-repository.js";
import {
  createPublicAgentPageService,
  type PublicAgentIdentity,
  type PublicAgentPageService,
} from "./services/public-agent-page-service.js";
import {
  createPublicAgentProfileReconcileService,
  type PublicAgentProfileReconcileService,
} from "./services/public-agent-profile-reconcile-service.js";
import { startPersistPublicAgentProfileSaga } from "./sagas/persist-public-agent-profile.js";
import type { KeycloakUserDirectory } from "./infrastructure/keycloak-user-directory.js";
import { createSlackOwnedThreadsRepository } from "../channels/infrastructure/slack-owned-threads-repository.js";
import { harnessFits, type ReadTemplateSpec } from "../templates/index.js";
import type { RuntimeMutator } from "../runtime-delivery/index.js";

type AgentsServiceDeps = Parameters<typeof createAgentsService>[0];

export interface AgentsInstallSettings {
  defaultHarness: string;
  /* UNIT_BOUNDARY_DESCRIPTION: the harnesses offered to a Restricted Agent. */
  restrictedHarnesses: ReadonlySet<string>;
  telemetry: boolean;
  /* UNIT_BOUNDARY_DESCRIPTION: the most sub-agents one Agent may hold on this install. */
  subAgentsMax: number;
}

export function composeAgentsModule(deps: {
  api: k8s.CoreV1Api;
  resolveSlackWorkspace: AgentsServiceDeps["resolveSlackWorkspace"];
  slackChannelMembership?: AgentsServiceDeps["slackChannelMembership"];
  isRestricted: AgentsServiceDeps["isRestricted"];
  agentStateCache: AgentStateCache;
  agentStore: { authority: AgentStoreMode };
  namespace: string;
  agentIdleTimeoutMinutes: number;
  agentDefaultLimits: { cpu: string; memory: string };
  install: AgentsInstallSettings;
  storageGate?: StorageGatePort;
  owner: string | undefined;
  db: Db;
  readTemplateSpec: ReadTemplateSpec;
  presetSeeder?: PresetSeeder;
  cleanupHooks: readonly AgentCleanupHook[];
  runtimeMutator: RuntimeMutator;
  contributionsProgress: ContributionsProgressPort;
  onboardingChecklists: OnboardingChecklistReader;
  telegramBinding?: TelegramBindingPort;
  slackBinding?: SlackBindingPort;
  /* UNIT_BOUNDARY_DESCRIPTION: the one Disconnect write a completed Get started
   * bind makes, brought in by the composition root. */
  clearDmOptOut: AgentsServiceDeps["clearDmOptOut"];
  resolveSlackConversationLabels?: AgentsServiceDeps["resolveSlackConversationLabels"];
  readSlackLoopGuardDrops: NonNullable<
    AgentsServiceDeps["readSlackLoopGuardDrops"]
  >;
  grantProvisioner?: AgentsServiceDeps["grantProvisioner"];
  agentAccess?: AgentsServiceDeps["agentAccess"];
  newAgentDefault?: AgentsServiceDeps["newAgentDefault"];
  startPair?: AgentsServiceDeps["startPair"];
  copyToolApproval?: AgentsServiceDeps["copyToolApproval"];
  viewer: Authenticated | null;
  /* UNIT_BOUNDARY_DESCRIPTION: the one check of a write only the owner makes; it refuses an Agent, and a person's API key on a sub-agent. */
  refuseUndecidable: RefuseUndecidable;
  actor?: string;
  resolveUserEmail: (sub: string) => Promise<string | null>;
}): {
  agents: AgentsService;
  isOwnedAgent: (agentId: string) => Promise<boolean>;
} {
  const k8s = createK8sClient(deps.api, deps.namespace);
  const repo = readsRows(deps.agentStore.authority)
    ? createControlAgentsRepository(
        deps.db,
        deps.agentStateCache as RunningAgentStateCache,
      )
    : createAgentsRepository(k8s, deps.agentStateCache);
  const agentEnvRepo = createAgentEnvRepository(deps.db);
  const agentsRuntimeRepo = createAgentsRuntimeRepo(deps.db);
  const registrySecretPort = createAgentRegistrySecretPort(k8s);
  const owner = deps.owner ?? "";
  return {
    agents: createAgentsService({
      repo,
      refuseUndecidable: deps.refuseUndecidable,
      agentEnvRepo,
      agentIdleTimeoutMinutes: deps.agentIdleTimeoutMinutes,
      agentDefaultLimits: deps.agentDefaultLimits,
      defaultHarness: deps.install.defaultHarness,
      restrictedHarnesses: deps.install.restrictedHarnesses,
      telemetry: deps.install.telemetry,
      storageGate: deps.storageGate,
      owner: deps.owner,
      actor: deps.actor ?? deps.owner,
      readTemplateSpec: deps.readTemplateSpec,
      lastHelloAt: async (agentId) =>
        (await agentsRuntimeRepo.get(agentId))?.runtimeLastHelloAt ?? null,
      presetSeeder: deps.presetSeeder,
      cleanupHooks: deps.cleanupHooks,
      registrySecretPort,
      secretRefs: createAgentSecretRefPort(k8s),
      runtimeMutator: deps.runtimeMutator,
      contributionsProgress: deps.contributionsProgress,
      onboardingChecklists: deps.onboardingChecklists,
      agentServiceStatus: createAgentServiceStatusClient(deps.namespace),
      grantProvisioner: deps.grantProvisioner,
      agentAccess: deps.agentAccess,
      newAgentDefault: deps.newAgentDefault,
      startPair: deps.startPair,
      copyToolApproval: deps.copyToolApproval,
      listChannelsByOwner: listChannelsByOwner(deps.db, owner),
      listChannelsByAgent: (agentId, agentOwner) =>
        listChannelsByAgent(deps.db, agentOwner)(agentId),
      deleteChannelByType: deleteChannelByType(deps.db, owner),
      deleteSlackChannelByAgent: deleteSlackChannelByAgent(deps.db, owner),
      forgetSlackThreads: createSlackOwnedThreadsRepository(deps.db).forgetChat,
      forgetAllSlackThreads: createSlackOwnedThreadsRepository(deps.db)
        .forgetAgent,
      unitOfWork: createUnitOfWork(deps.db),
      clearDmOptOut: deps.clearDmOptOut,
      channelsTxRepo: {
        upsertChannel: (tx, agentId, channel) =>
          upsertChannelTx(tx, owner, agentId, channel),
        listByAgent: (tx, agentId) => listChannelsByAgentTx(tx, owner, agentId),
        claimDefaultIfVacant: (tx, agentId, slackChannelId) =>
          claimSlackDefaultIfVacantTx(tx, owner, agentId, slackChannelId),
        handDefaultToFirstReachable: handSlackDefaultToFirstReachableTx,
      },
      findSlackBindings: findSlackBindingsByChannelId(deps.db),
      resolveSlackWorkspace: deps.resolveSlackWorkspace,
      slackChannelMembership: deps.slackChannelMembership,
      isRestricted: deps.isRestricted,
      telegramBinding: deps.telegramBinding,
      slackBinding: deps.slackBinding,
      resolveSlackConversationLabels: deps.resolveSlackConversationLabels,
      readSlackLoopGuardDrops: deps.readSlackLoopGuardDrops,
      editors: createAgentEditorsRepository(deps.db),
      actingAsOwner: actingAsOwnerReader(deps.db),
      grantLock: agentGrantLock(deps.db),
      parents: createAgentParentsRepository(deps.db),
      subAgentsMax: deps.install.subAgentsMax,
      viewer: deps.viewer,
      resolveUserEmail: deps.resolveUserEmail,
    }),
    isOwnedAgent: (agentId) =>
      deps.owner ? repo.isOwnedBy(agentId, deps.owner) : Promise.resolve(true),
  };
}

export function composePublicAgentPage(deps: {
  db: Db;
  repo: AgentsRepository;
  userDirectory: KeycloakUserDirectory;
  log: (message: string) => void;
}): {
  service: PublicAgentPageService;
  startSaga: () => Subscription;
  reconcileService: PublicAgentProfileReconcileService;
  listLiveAgentIds: () => Promise<string[]>;
  retireProfile: (agentId: string) => Promise<void>;
} {
  const readAgent = async (
    agentId: string,
  ): Promise<PublicAgentIdentity | null> => {
    const agent = await deps.repo.get(agentId);
    if (!agent?.owner) return null;
    return { name: agent.name, ownerSub: agent.owner };
  };
  const upsert = upsertProfile(deps.db);
  const tombstone = tombstoneProfile(deps.db);
  const retire = retireProfile(deps.db);
  const bound = hasAnyBinding(deps.db);

  return {
    service: createPublicAgentPageService({
      hasAnyBinding: bound,
      getProfile: getProfile(deps.db),
      upsertProfile: upsert,
      tombstoneProfile: tombstone,
      readAgent,
      resolveOwnerName: (ownerSub) =>
        deps.userDirectory.resolveDisplayNameBySub(ownerSub),
      log: deps.log,
    }),
    listLiveAgentIds: listLiveProfileAgentIds(deps.db),
    retireProfile: retire,
    startSaga: () =>
      startPersistPublicAgentProfileSaga({
        hasAnyBinding: bound,
        readAgent,
        upsertProfile: upsert,
        tombstoneProfile: tombstone,
        log: deps.log,
      }),
    reconcileService: createPublicAgentProfileReconcileService({
      listProfileIds: listProfileIdsForReconcile(deps.db),
      readAgent,
      upsertProfile: upsert,
      retireProfile: retire,
      log: deps.log,
    }),
  };
}

type ProvisionerConnections = Pick<
  ConnectionsService,
  | "validateProviderConnection"
  | "validateGrantSet"
  | "setAgentConnections"
  | "grantNewAgent"
  | "ungrantNewAgent"
  | "childScopesOf"
  | "ensureDamConnection"
  | "defaultProviderConnections"
  | "listConnections"
  | "getAgentConnections"
>;

type ProviderOrderSource = Exclude<AgentDefaultProvider["source"], "profile">;

async function fittingProviders(
  connections: ProvisionerConnections,
  catalog: Pick<HarnessCatalog, "harnesses">,
  connectionIds: string[],
  {
    harness,
    providers,
    preferred,
  }: {
    harness?: string;
    providers?: readonly string[];
    preferred?: readonly string[];
  },
  upTo?: string,
): Promise<{ ids: string[]; source: ProviderOrderSource }> {
  const chosen = new Set(connectionIds);
  const holdsProvider = (await connections.listConnections()).some(
    (c) => chosen.has(c.id) && PROVIDER_TEMPLATE_IDS.has(c.templateId),
  );
  const inCatalog =
    harness !== undefined && catalog.harnesses.some((h) => h.name === harness);
  const source = !inCatalog && providers ? "template" : "harness";
  if (holdsProvider) return { ids: [], source };
  const fits = (type: ProviderPresetType, templateId: string) =>
    inCatalog
      ? harnessFits(catalog, harness, type, templateId)
      : !providers || providers.includes(type);
  const preferredIds =
    preferred &&
    (await connections.defaultProviderConnections(
      (type, templateId) => preferred.includes(type) && fits(type, templateId),
      harness,
      upTo,
    ));
  return preferredIds?.length
    ? { ids: preferredIds, source: "kit" }
    : {
        ids: await connections.defaultProviderConnections(fits, harness, upTo),
        source,
      };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: what a new Agent is granted besides the
 * Connections its create names. With no provider among them it gets one: the
 * first provider of the owner's its harness runs on, in the harness's alias
 * order, the order a default provider is resolved in; a provider its starter
 * kit lists comes first, when the owner has one. One provider, not every
 * fitting one, so the default its runtime saves at its first hello has one
 * provider to sit on and is the image's preset model, and no call goes to a
 * provider the owner never chose for this Agent.
 */
export function connectionGrantProvisioner(
  connections: ProvisionerConnections,
  catalog: Pick<HarnessCatalog, "harnesses">,
): NonNullable<AgentsServiceDeps["grantProvisioner"]> {
  return {
    async resolveSpecGrants(sel) {
      if (sel.providerConnectionId)
        await connections.validateProviderConnection(sel.providerConnectionId);
      await connections.validateGrantSet(sel.connectionIds);
      return {
        grantedConnectionIds: Array.from(new Set(sel.connectionIds)),
      };
    },
    async defaultProviders(connectionIds, template) {
      const { ids, source } = await fittingProviders(
        connections,
        catalog,
        connectionIds,
        template,
      );
      return { ids: ids.slice(0, 1), source };
    },
    grantBeforeCreate: (agentId, sel) =>
      connections.grantNewAgent(agentId, sel.connectionIds, {
        ...(sel.scopes ? { scopes: sel.scopes } : {}),
        ...(sel.asOwner ? { asOwner: sel.asOwner } : {}),
        ...(sel.restricted ? { restricted: true } : {}),
      }),
    ungrantBeforeCreate: (agentId) => connections.ungrantNewAgent(agentId),
    async applyAfterCreate(agentId, sel) {
      if (sel.connectionIds.length)
        await connections.setAgentConnections(agentId, sel.connectionIds, {
          ...(sel.scopes ? { scopes: sel.scopes } : {}),
          ...(sel.asOwner ? { asOwner: sel.asOwner } : {}),
        });
    },
    inherited(parentAgentId, connectionIds) {
      return connections.childScopesOf(parentAgentId, connectionIds);
    },
    async platformConnection() {
      try {
        return await connections.ensureDamConnection();
      } catch (err) {
        getLogger().warn(
          { err },
          "agents: no platform connection for a create",
        );
        return null;
      }
    },
    async accounts(connectionIds) {
      const wanted = new Set(connectionIds);
      return (await connections.listConnections())
        .filter((c) => wanted.has(c.id) && c.isParent === true)
        .map((c) => c.id);
    },
    async providerHarnesses(connectionIds) {
      const wanted = new Set(connectionIds);
      return new Map(
        (await connections.listConnections()).flatMap((c) =>
          wanted.has(c.id) && c.provider ? [[c.id, c.provider.harnesses]] : [],
        ),
      );
    },
    async heldBy(agentId) {
      const { connections: grants } =
        await connections.getAgentConnections(agentId);
      return {
        connectionIds: grants.map((g) => g.connectionId),
        providers: grants.flatMap((g) => {
          const type = g.connection
            ? providerTypeForTemplateId(g.connection.templateId)
            : null;
          return type && g.connection?.provider
            ? [
                {
                  connectionId: g.connectionId,
                  type,
                  harnesses: g.connection.provider.harnesses,
                },
              ]
            : [];
        }),
      };
    },
  };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Gives a just-connected provider to each of the
 * owner's agents that holds none, when it is the first provider that agent's
 * default would grant: the agent predates every provider its harness runs
 * on. Age decides, not the count of the owner's providers, because several
 * providers created together all exist before this runs: the default is read
 * as of this connection, and the ones created after it are cut off. An agent
 * whose default holds an older provider was detached on purpose and is left
 * without one, and an Environment or a sub-agent never gets one: only its
 * owner grants it a connection, by name. One agent failing does not keep the provider from
 * the rest.
 */
export async function attachProviderToBareAgents(
  connections: ProvisionerConnections &
    Pick<ConnectionsService, "getAgentConnections" | "updateAgentConnections">,
  catalog: Pick<HarnessCatalog, "harnesses">,
  agents: readonly {
    id: string;
    spec: Pick<InfraAgent["spec"], "harness" | "environmentOf">;
  }[],
  connectionId: string,
  withParent: (agentIds: readonly string[]) => Promise<ReadonlySet<string>>,
): Promise<void> {
  const failed: unknown[] = [];
  const subAgents = await withParent(agents.map((a) => a.id));
  for (const agent of agents) {
    if (agent.spec.environmentOf || subAgents.has(agent.id)) continue;
    try {
      const { connections: grants } = await connections.getAgentConnections(
        agent.id,
      );
      const { ids: chosen } = await fittingProviders(
        connections,
        catalog,
        grants.map((g) => g.connectionId),
        agent.spec.harness ? { harness: agent.spec.harness } : {},
        connectionId,
      );
      if (chosen.length === 1 && chosen[0] === connectionId)
        await connections.updateAgentConnections(agent.id, {
          grant: [connectionId],
          revoke: [],
        });
    } catch (err) {
      failed.push(err);
    }
  }
  if (failed.length > 0)
    throw new AggregateError(failed, `${failed.length} agent(s) not attached`);
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: turns web search control on for every
 * Restricted Agent that does not have it, such as one made before the
 * control was part of the mark. Its gateway sends model call bodies only
 * with the control on, and the egress check refuses every model call of a
 * Restricted Agent it cannot read, so without this such an agent could run
 * nothing. Each change restarts that agent's gateway once, as the owner's own
 * switch does; an agent that fails is retried at the next run, and the rest
 * go on.
 */
export async function turnOnRestrictedModelChecks(
  repo: Pick<AgentsRepository, "list" | "updateSpec">,
  runtimeMutator: Pick<RuntimeMutator, "bump" | "enqueueAfterCommit">,
): Promise<void> {
  const failed: unknown[] = [];
  for (const agent of await repo.list()) {
    if (!agent.restricted || agent.spec.webSearchControl === true) continue;
    try {
      await repo.updateSpec(agent.id, agent.owner, { webSearchControl: true });
      await runtimeMutator.bump(agent.id, []);
      await runtimeMutator.enqueueAfterCommit(agent.id);
    } catch (err) {
      failed.push(err);
    }
  }
  if (failed.length > 0)
    throw new AggregateError(
      failed,
      `${failed.length} restricted agent(s) not given model checks`,
    );
}

/* UNIT_BOUNDARY_DESCRIPTION: which of some Agents act as their owner on this install, from their grants of the platform Connection. */
function actingAsOwnerReader(db: Db): ActingAsOwner {
  const connections = createConnectionsRepository(db);
  return (agentIds) => connections.actingAsOwner(agentIds);
}

/* UNIT_BOUNDARY_DESCRIPTION: an Agent's grant lock, the one every write of its grants holds. */
function agentGrantLock(
  db: Db,
): <T>(agentId: string, fn: () => Promise<T>) => Promise<T> {
  const lock = createXactLock(db);
  return (agentId, fn) => lock(agentGrantLockKey(agentId), fn);
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The Editor Lists as the rest of the server needs
 * them: the editors who count on an Agent, for live hints and for how many
 * people may open its Environments, and the cleanup that drops an Agent's
 * list when the Agent goes. An Agent that acts as its owner has no editors
 * who count, whatever its list says. The cleanup tells each removed Agent
 * Editor, so the Agent leaves their sidebar too.
 */
export function composeAgentEditors(db: Db): {
  editorsOf: (agentId: string) => Promise<string[]>;
  listAgentIds: () => Promise<string[]>;
  cleanup: (agentId: string) => Promise<void>;
} {
  const repo = createAgentEditorsRepository(db);
  const actingAsOwner = actingAsOwnerReader(db);
  return {
    async editorsOf(agentId) {
      const [editors, acting] = await Promise.all([
        repo.list(agentId),
        actingAsOwner([agentId]),
      ]);
      return acting.has(agentId) ? [] : editors;
    },
    listAgentIds: () => repo.listAgentIds(),
    async cleanup(agentId) {
      const emails = await repo.deleteForAgent(agentId);
      if (emails.length > 0)
        emit({ type: EventType.AgentEditorsChanged, agentId, emails });
    },
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: an Agent as the access decision reads it, by its id alone, whoever's it is: null when it does not exist. The enforcement point decides on it before any service of the request is made. */
export function composeAgentResources(deps: {
  db: Db;
  repo: AgentsRepository;
}): (agentId: string) => Promise<AgentResource | null> {
  const editors = createAgentEditorsRepository(deps.db);
  const actingAsOwner = actingAsOwnerReader(deps.db);
  const parentFacts = parentFactsReader({
    parents: createAgentParentsRepository(deps.db),
    repo: deps.repo,
    editors,
    actingAsOwner,
  });
  return async (agentId) => {
    const infra = await deps.repo.get(agentId);
    if (!infra) return null;
    const [listed, acting, parent] = await Promise.all([
      editors.list(agentId),
      actingAsOwner([agentId]),
      parentFacts(infra),
    ]);
    return agentResource(
      infra,
      { editors: listed, actsAsOwner: acting.has(agentId) },
      parent,
    );
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the sub-agents of an Agent, by the stored parent relationship, for the enforcement point to let a call across Agents reach them. */
export function composeSubAgentsOf(
  db: Db,
): (parentAgentId: string) => Promise<string[]> {
  const parents = createAgentParentsRepository(db);
  return (parentAgentId) => parents.subAgentsOf(parentAgentId);
}

/* UNIT_BOUNDARY_DESCRIPTION: the Agent a sub-agent's model calls are paid as: its parent, so a parent's spend limit bounds everything its sub-agents spend. Null for an Agent the account holds. */
export function composeParentPayer(deps: {
  db: Db;
  ownerOf: (agentId: string) => Promise<string | null>;
}): (agentId: string) => Promise<string | null> {
  return parentPayerReader({
    parents: createAgentParentsRepository(deps.db),
    ownerOf: deps.ownerOf,
  });
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: What goes with a deleted Agent in the table of
 * parents: every row that names it, as sub-agent or as parent, is forgotten.
 * It runs on each delete and from the sweep for Agents that went some other
 * way. It deletes no Agent: the Agents service deletes a parent's sub-agents
 * before the parent, inside the parent's own account, so a row that names a
 * parent in another account never deletes anything.
 */
export function composeParentRowsCleanup(db: Db): {
  name: string;
  listAgentIds: () => Promise<string[]>;
  cleanup: (agentId: string) => Promise<void>;
} {
  const parents = createAgentParentsRepository(db);
  return {
    name: "sub-agents",
    listAgentIds: () => parents.namedAgentIds(),
    cleanup: (agentId) => parents.forget(agentId),
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: which of some Agents have a stored parent. A path that grants an Agent something by itself, such as a provider just connected, asks it first and grants a sub-agent nothing: a sub-agent holds only what its parent held when it was made, and what the owner grants it by name. */
export function composeStoredParents(
  db: Db,
): (agentIds: readonly string[]) => Promise<ReadonlySet<string>> {
  const parents = createAgentParentsRepository(db);
  return async (agentIds) =>
    new Set((await parents.parentsOf(agentIds)).keys());
}

/* UNIT_BOUNDARY_DESCRIPTION: holds every Restricted Agent's bindings, and those of each sub-agent or App whose parent is restricted, to the rule a bind of one keeps (#7610). The mark is set only when an Agent is made, so the bindings made before that rule existed are the only ones it ever changes; it runs at each start because the mark lives in the store of record, custom resources or rows, which no SQL migration reads in every install. */
export function composeRestrictedBindingsSweep(deps: {
  db: Db;
  listAgents: () => Promise<
    readonly { id: string; restricted?: boolean | undefined }[]
  >;
}): () => Promise<{ slack: number; telegram: number }> {
  const parents = createAgentParentsRepository(deps.db);
  const confine = confineRestrictedAgentBindings(deps.db);
  return async () => {
    const agents = await deps.listAgents();
    const marked = new Set(
      agents.filter((agent) => agent.restricted === true).map((a) => a.id),
    );
    if (marked.size === 0) return { slack: 0, telegram: 0 };
    const parentOf = await parents.parentsOf(agents.map((agent) => agent.id));
    const held = agents
      .map((agent) => agent.id)
      .filter((id) => marked.has(id) || marked.has(parentOf.get(id) ?? ""));
    return confine(held);
  };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Whether web search control holds on an Agent: its
 * own setting is on, or it is a sub-agent and its parent's is. The agents
 * service turns a sub-agent's own setting on with its parent's, so its gateway
 * sends what the egress check reads; this read does not rest on that. A
 * sub-agent it missed is held to the control anyway, and its model calls are
 * refused rather than let through unread. Every reader in the api-server asks
 * here.
 */
export function webSearchControlOf(deps: {
  agentOf: (
    agentId: string,
  ) => Promise<{ spec: { webSearchControl?: boolean } } | null>;
  parentOf: (agentId: string) => Promise<string | null>;
}): (agentId: string) => Promise<boolean> {
  const ownIsOn = async (agentId: string) =>
    (await deps.agentOf(agentId))?.spec.webSearchControl === true;
  return async (agentId) => {
    if (await ownIsOn(agentId)) return true;
    const parentId = await deps.parentOf(agentId);
    return parentId !== null && (await ownIsOn(parentId));
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the stored parent of a sub-agent, or null for every other Agent. A grant to a sub-agent that is not the owner's, signed in, is held to what this parent holds. The row is not checked against the parent's account here: a parent in another account holds none of this account's Connections, so such a row grants nothing. */
export function storedParentOf(
  db: Db,
): (agentId: string) => Promise<string | null> {
  const parents = createAgentParentsRepository(db);
  return async (agentId) =>
    (await parents.parentsOf([agentId])).get(agentId) ?? null;
}
