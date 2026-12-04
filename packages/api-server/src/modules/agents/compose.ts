import { getLogger } from "../../core/logger.js";
import {
  PROVIDER_TEMPLATE_IDS,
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
import { createInheritanceRepository } from "./infrastructure/inheritance-repository.js";
import { createSubAgentCascade } from "./services/sub-agent-cascade.js";
import { createChildEgressGrantsRepository } from "./infrastructure/child-egress-grants-repository.js";
import { createAgentEditorsRepository } from "./infrastructure/agent-editors-repository.js";
import { accessTo } from "./domain/agent-access.js";
import { permissionsOf } from "./domain/agent-permissions.js";
import type { AgentPermission } from "api-server-api";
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
  deleteChannelsByAgentIds,
  findSlackBindingsByChannelId,
  claimSlackDefaultIfVacantTx,
  handSlackDefaultToFirstReachableTx,
  upsertChannelTx,
  listChannelsByAgentTx,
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
import { harnessFits, type ReadTemplateSpec } from "../templates/index.js";
import type { RuntimeMutator } from "../runtime-delivery/index.js";

type AgentsServiceDeps = Parameters<typeof createAgentsService>[0];

export interface AgentsInstallSettings {
  defaultHarness: string;
  telemetry: boolean;
}

export function composeAgentsModule(deps: {
  api: k8s.CoreV1Api;
  resolveSlackWorkspace: AgentsServiceDeps["resolveSlackWorkspace"];
  slackChannelMembership?: AgentsServiceDeps["slackChannelMembership"];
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
  resolveSlackConversationLabels?: AgentsServiceDeps["resolveSlackConversationLabels"];
  readSlackLoopGuardDrops: NonNullable<
    AgentsServiceDeps["readSlackLoopGuardDrops"]
  >;
  grantProvisioner?: AgentsServiceDeps["grantProvisioner"];
  childEgress?: AgentsServiceDeps["childEgress"];
  newAgentDefault?: AgentsServiceDeps["newAgentDefault"];
  startPair?: AgentsServiceDeps["startPair"];
  editorEmail: string | null;
  actor?: string;
  actorKind?: "user" | "system";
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
      agentEnvRepo,
      agentIdleTimeoutMinutes: deps.agentIdleTimeoutMinutes,
      agentDefaultLimits: deps.agentDefaultLimits,
      defaultHarness: deps.install.defaultHarness,
      telemetry: deps.install.telemetry,
      storageGate: deps.storageGate,
      owner: deps.owner,
      actor: deps.actor ?? deps.owner,
      ...(deps.actorKind ? { actorKind: deps.actorKind } : {}),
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
      inheritance: createInheritanceRepository(deps.db),
      childEgress: deps.childEgress,
      newAgentDefault: deps.newAgentDefault,
      startPair: deps.startPair,
      listChannelsByOwner: listChannelsByOwner(deps.db, owner),
      listChannelsByAgent: (agentId, agentOwner) =>
        listChannelsByAgent(deps.db, agentOwner)(agentId),
      deleteChannelByType: deleteChannelByType(deps.db, owner),
      deleteSlackChannelByAgent: deleteSlackChannelByAgent(deps.db, owner),
      deleteChannelsByAgentIds: deleteChannelsByAgentIds(deps.db, owner),
      unitOfWork: createUnitOfWork(deps.db),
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
      telegramBinding: deps.telegramBinding,
      slackBinding: deps.slackBinding,
      resolveSlackConversationLabels: deps.resolveSlackConversationLabels,
      readSlackLoopGuardDrops: deps.readSlackLoopGuardDrops,
      editors: createAgentEditorsRepository(deps.db),
      editorEmail: deps.editorEmail,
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
  | "grantScopesOf"
  | "unscopedGrantsOf"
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
    async applyAfterCreate(agentId, sel) {
      if (sel.connectionIds.length)
        await connections.setAgentConnections(agentId, sel.connectionIds, {
          ...(sel.scopes ? { scopes: sel.scopes } : {}),
          ...(sel.asOwner ? { asOwner: sel.asOwner } : {}),
        });
    },
    async inherited(parentAgentId, connectionIds) {
      return {
        scopes: await connections.grantScopesOf(parentAgentId, connectionIds),
        asOwner: await connections.unscopedGrantsOf(
          parentAgentId,
          connectionIds,
        ),
      };
    },
    async held(agentId) {
      return (await connections.getAgentConnections(agentId)).connections.map(
        (grant) => grant.connectionId,
      );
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
 * without one, and an Environment never gets one: only its owner grants it a
 * connection, in the app. One agent failing does not keep the provider from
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
): Promise<void> {
  const failed: unknown[] = [];
  for (const agent of agents) {
    if (agent.spec.environmentOf) continue;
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
 * UNIT_BOUNDARY_DESCRIPTION: The Editor Lists as the rest of the server needs
 * them: who edits an Agent, for live hints, and the cleanup that drops an
 * Agent's list when the Agent goes. The cleanup tells each removed Agent
 * Editor, so the Agent leaves their sidebar too.
 */
export function composeAgentEditors(db: Db): {
  editorsOf: (agentId: string) => Promise<string[]>;
  listAgentIds: () => Promise<string[]>;
  cleanup: (agentId: string) => Promise<void>;
} {
  const repo = createAgentEditorsRepository(db);
  return {
    editorsOf: (agentId) => repo.list(agentId),
    listAgentIds: () => repo.listAgentIds(),
    async cleanup(agentId) {
      const emails = await repo.deleteForAgent(agentId);
      if (emails.length > 0)
        emit({ type: EventType.AgentEditorsChanged, agentId, emails });
    },
  };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: How a signed-in person stands as an Agent Editor
 * of one Agent: whose Agent it is and which Agent Permissions they hold on
 * it. Null when they are not its editor: they own it, it does not exist, or
 * their verified email is not on its Editor List.
 */
export function composeEditorStanding(deps: {
  db: Db;
  repo: AgentsRepository;
}): (
  agentId: string,
  caller: { sub: string; editorEmail: string },
) => Promise<{ ownerSub: string; permissions: AgentPermission[] } | null> {
  const editors = createAgentEditorsRepository(deps.db);
  return async (agentId, caller) => {
    const infra = await deps.repo.get(agentId);
    if (!infra?.owner || infra.owner === caller.sub) return null;
    const list = await editors.list(agentId);
    if (accessTo(infra.owner, list, caller) !== "editor") return null;
    return { ownerSub: infra.owner, permissions: permissionsOf("editor") };
  };
}

// UNIT_BOUNDARY_DESCRIPTION: the children whose connections mirror an Agent's, for the connections module to keep them in step, and the cleanup that drops a deleted Agent's inheritance record.
export function childrenMirroringConnections(
  db: Db,
): (parentAgentId: string) => Promise<string[]> {
  const repo = createInheritanceRepository(db);
  return (parentAgentId) => repo.childrenMirroringConnections(parentAgentId);
}

// UNIT_BOUNDARY_DESCRIPTION: every child that took connections from an Agent, by `parent` or `subset`, for the connections module to carry a change of the Agent's scope on a Connection to the child's grant of it.
export function childrenTakingConnections(
  db: Db,
): (parentAgentId: string) => Promise<string[]> {
  const repo = createInheritanceRepository(db);
  return (parentAgentId) => repo.childrenTakingConnections(parentAgentId);
}

// UNIT_BOUNDARY_DESCRIPTION: the Agent a child took its connections from, for `parent` and `subset` alike, or null for an Agent that took none from a parent, for the connections module to copy that parent's tool access onto the child's new grants.
export function connectionsParentOf(
  db: Db,
): (agentId: string) => Promise<string | null> {
  const repo = createInheritanceRepository(db);
  return (agentId) => repo.connectionsParentOf(agentId);
}

export function inheritanceCleanup(db: Db): {
  listAgentIds: () => Promise<string[]>;
  cleanup: (agentId: string) => Promise<void>;
} {
  const repo = createInheritanceRepository(db);
  return {
    listAgentIds: () => repo.listAgentIds(),
    cleanup: (agentId) => repo.deleteForAgent(agentId),
  };
}

// UNIT_BOUNDARY_DESCRIPTION: the sub-agents that belong to a deleted Agent, deleted with it. The Agents that have any are what the orphan sweep checks, so a delete that stopped before they went is finished on the sweep's next pass.
export function subAgentsCleanup(deps: {
  db: Db;
  ownerOf: (agentId: string) => Promise<string | null>;
  agentsFor: Parameters<typeof createSubAgentCascade>[0]["agentsFor"];
}): {
  listAgentIds: () => Promise<string[]>;
  cleanup: (agentId: string) => Promise<void>;
} {
  const repo = createInheritanceRepository(deps.db);
  return {
    listAgentIds: () => repo.listParentsOfSubAgents(),
    cleanup: createSubAgentCascade({
      subAgentsOf: (parentAgentId) => repo.subAgentsOf(parentAgentId),
      forget: (agentId) => repo.deleteForAgent(agentId),
      ownerOf: deps.ownerOf,
      agentsFor: deps.agentsFor,
    }),
  };
}

// UNIT_BOUNDARY_DESCRIPTION: the parent a sub-agent belongs to, or null for any other Agent. Such a sub-agent has no Invocation to name who launched it, so whoever walks a launch chain asks here for that link: the egress gate, to decide its requests under its parent's rules, and the spend meter, to count its model calls for its parent.
export function parentOwningOf(
  db: Db,
): (agentId: string) => Promise<string | null> {
  const repo = createInheritanceRepository(db);
  return (agentId) => repo.parentOwning(agentId);
}

// UNIT_BOUNDARY_DESCRIPTION: the nearest Agent on a child's launch chain, the child itself first, whose egress is its own (open or scoped), for the egress gate to decide its requests under; null when every Agent up the chain follows its parent, so the gate resolves the chain as it always has. A chain is walked through the inheritance records alone, which every child that can have egress of its own carries, and at most MAX_INHERITANCE_DEPTH Agents up.
export function nearestOwnEgress(db: Db): (agentId: string) => Promise<{
  agentId: string;
  mode: "open" | "scoped";
  parentAgentId: string;
} | null> {
  const repo = createInheritanceRepository(db);
  return async (agentId) => {
    let current = agentId;
    for (let depth = 0; depth < MAX_INHERITANCE_DEPTH; depth++) {
      const row = await repo.get(current);
      if (!row) return null;
      if (row.egressFrom !== "parent")
        return {
          agentId: current,
          mode: row.egressFrom,
          parentAgentId: row.parentAgentId,
        };
      current = row.parentAgentId;
    }
    return null;
  };
}

const MAX_INHERITANCE_DEPTH = 16;

// UNIT_BOUNDARY_DESCRIPTION: the owner's toggle that lets an Agent's sub-agents and Environments have network access of their own, wider than the Agent's. Only a root Agent's toggle counts: a driver anywhere down a launch chain is granted when the root of its chain is, so a child never gives its own children more than the owner allowed at the root, and a chain longer than MAX_INHERITANCE_DEPTH is never granted. Also the cleanup that drops a deleted Agent's row.
export function childEgressGrants(db: Db): {
  isGrantedFor(driverId: string): Promise<boolean>;
  isGranted(agentId: string): Promise<boolean>;
  rootOf(agentId: string): Promise<string | null>;
  set(agentId: string, on: boolean, decidedBy: string): Promise<void>;
  listAgentIds(): Promise<string[]>;
  cleanup(agentId: string): Promise<void>;
} {
  const inheritance = createInheritanceRepository(db);
  const grants = createChildEgressGrantsRepository(db);
  async function rootOf(agentId: string): Promise<string | null> {
    let current = agentId;
    for (let depth = 0; depth < MAX_INHERITANCE_DEPTH; depth++) {
      const row = await inheritance.get(current);
      if (!row) return current;
      current = row.parentAgentId;
    }
    return null;
  }
  return {
    async isGrantedFor(driverId) {
      const root = await rootOf(driverId);
      return root !== null && (await grants.isGranted(root));
    },
    isGranted: (agentId) => grants.isGranted(agentId),
    rootOf,
    set: (agentId, on, decidedBy) => grants.set(agentId, on, decidedBy),
    listAgentIds: () => grants.listAgentIds(),
    cleanup: (agentId) => grants.deleteForAgent(agentId),
  };
}

// UNIT_BOUNDARY_DESCRIPTION: a child's inheritance record, for a check that only its launching agent may change its open egress.
export function inheritanceOf(db: Db): (agentId: string) => Promise<{
  parentAgentId: string;
  egressFrom: "parent" | "open" | "scoped";
} | null> {
  const repo = createInheritanceRepository(db);
  return (agentId) => repo.get(agentId);
}

// UNIT_BOUNDARY_DESCRIPTION: the children whose egress is their own, for the L7 projection to take their own rules rather than their Owning Agent's.
export function ownEgressAgentIds(db: Db): () => Promise<Set<string>> {
  const repo = createInheritanceRepository(db);
  return async () => new Set(await repo.listOwnEgressAgentIds());
}
