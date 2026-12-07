import type { GrantCheck } from "./domain/grant-escalation.js";
import { TRPCError } from "@trpc/server";
import type { Db } from "db";
import {
  CURVE_BENDER_DEPLOYMENT_TEMPLATE_ID,
  createModelDiscovery,
  damKeyName,
  type AgentSecretRequestsService,
  type ApiKeysService,
  type Connection,
  type ConnectionsService,
  type HarnessCatalog,
  type SecretRequestsService,
} from "api-server-api";
import { createXactLock } from "../../core/xact-lock.js";
import { connectionEnv } from "./domain/connection-env.js";
import { damKeyPortFor, type DamKeyLedger } from "./domain/dam-connection.js";
import type { AgentKeyIssuer } from "../api-keys/index.js";
import { derivedCredentialsOf } from "./domain/derived-credentials.js";
import { getLogger } from "../../core/logger.js";
import { createKbShareResolver } from "../kb-shares/index.js";
import {
  createConnectionsRepository,
  type ConnectionsRepository,
  type GrantToolAnswerRow,
  listDerivedKeys,
  listConnectionsByTemplate,
  listConnectionsWithUndescribedTools,
  listOwnersWithChildConnections,
} from "./infrastructure/connections-repository.js";
import { readConnectionTemplateIds } from "./infrastructure/connection-template-ids.js";
import { outboundFetch } from "./infrastructure/outbound-fetch.js";
import { createProviderBalanceSource } from "./infrastructure/provider-balance-source.js";
import {
  createOAuthEngine,
  type OAuthEngine,
  type PendingFlow,
} from "./infrastructure/oauth-engine.js";
import type { TtlStore } from "../../core/ttl-store.js";
import {
  createGitHubAppEngine,
  type GitHubAppEngine,
} from "./infrastructure/github-app-engine.js";
import { createS3CredentialProbe } from "./infrastructure/s3-credential-probe.js";
import { createAcceptingS3CredentialProbe } from "./infrastructure/accepting-s3-credential-probe.js";
import type { S3CredentialProbe } from "./domain/s3-credential-probe.js";
import { createProviderKeyProbe } from "./infrastructure/provider-key-probe.js";
import { createMcpToolLister } from "./infrastructure/mcp-tool-lister.js";
import { createSlackChannelLister } from "./infrastructure/slack-channel-lister.js";
import { createAcceptingProviderKeyProbe } from "./infrastructure/accepting-provider-key-probe.js";
import type { ProviderKeyProbe } from "./domain/provider-key-probe.js";
import { createCredentialProbe } from "./infrastructure/credential-probe.js";
import {
  createConnectionTemplateRegistry,
  type ConnectionTemplateRegistry,
} from "./domain/connection-template.js";
import {
  heldToolAccess,
  toolAccessFor,
  type LimitingConnection,
  type McpToolLister,
  type ToolAccessLimit,
} from "./domain/tool-access.js";
import { buildCatalog, type OperatorCredentials } from "./domain/catalog.js";
import {
  toolAccessDataOf,
  type ToolAccessData,
} from "./domain/tool-access-data.js";
import { Subject } from "rxjs";
import {
  createConnectionsService,
  REMOVED_PROVIDER_TEMPLATE_IDS,
  type DescriptionToolRules,
  type ManagedProviderConnections,
  type ToolRuleTarget,
} from "./services/connections-service.js";
import type { DescriptionRulesWrite } from "./infrastructure/connections-repository.js";
import type { DescriptionToolRule } from "./infrastructure/tool-rule-rows.js";
import {
  createProviderModelCatalog,
  type ProviderModelCatalog,
} from "./services/provider-model-catalog.js";
import { loadShippedHarnessFacts } from "./infrastructure/shipped-harness-manifests.js";
import {
  createContributionFanOut,
  type FanOutPort,
} from "./services/contribution-fanout.js";
import { createOAuthFlowService } from "./services/oauth-flow.js";
import {
  createToolCallLabels as createToolCallLabelsService,
  type ToolCallLabels,
} from "./services/tool-call-labels.js";
import { createSecretRequestsService } from "./services/secret-requests.js";
import {
  createAgentSecretRequests,
  type AgentSecretRequests,
} from "./services/agent-secret-requests.js";
import type {
  PendingSecretRequest,
  SecretRequestOutcome,
} from "./domain/secret-request.js";
import {
  providerEgressScopes,
  scopeCovers,
  type ProviderEgressRequest,
} from "./domain/provider-egress-scopes.js";
import {
  createOAuthRefreshLoop,
  type OAuthRefreshLoop,
} from "./services/oauth-refresh.js";
import {
  createAccountLabelBackfill,
  type AccountLabelBackfill,
} from "./services/account-label.js";
import type { SecretStore } from "../secret-store/index.js";
import type { RuntimeMutator } from "../runtime-delivery/index.js";
import type { AgentsRepository } from "../agents/infrastructure/agents-repository.js";
import { createAgentEditorsRepository } from "../agents/infrastructure/agent-editors-repository.js";
import type { ConnectionRulesSync } from "../egress-rules/services/connection-rules-sync.js";
import type { DamKeyPort, DamSkillFile } from "./domain/dam-connection.js";
import {
  createToolDescriptionBackfill,
  type ToolDescriptionBackfill,
} from "./sagas/tool-description-backfill.js";

export interface SecretRequestStores {
  pending: TtlStore<PendingSecretRequest>;
  outcomes: TtlStore<SecretRequestOutcome>;
}

export interface ConnectionsBootCompose {
  templates: ReturnType<typeof createConnectionTemplateRegistry>;
  secretRequestStores: SecretRequestStores;
  oauthEngine: OAuthEngine;
  githubAppEngine: GitHubAppEngine;
  s3CredentialProbe: S3CredentialProbe;
  providerKeyProbe: ProviderKeyProbe;
  mcpToolLister: McpToolLister;
  refreshLoop: OAuthRefreshLoop;
  accountLabelBackfill: AccountLabelBackfill;
  providerModelCatalog: ProviderModelCatalog;
  /* UNIT_BOUNDARY_DESCRIPTION: emits after every write of a Connections service that can change what the tool-access policy decides: a tool rule, a grant, a Connection's host or tool list, or a removed Connection. */
  toolAccessChanges: Subject<void>;
}

export interface ComposeConnectionsAtBootOpts {
  db: Db;
  secretStore: SecretStore;
  pendingFlowStore: TtlStore<PendingFlow>;
  secretRequestStores: SecretRequestStores;
  operatorCredentials?: OperatorCredentials;
  shareBaseUrl?: string;
  curveBenderDeployment?: boolean;
  damBaseUrl?: string;
  brandName?: string;
  damSkill?: readonly DamSkillFile[];
  e2eEnabled?: boolean;
}

export function composeConnectionsAtBoot(
  opts: ComposeConnectionsAtBootOpts,
): ConnectionsBootCompose {
  const templates = createConnectionTemplateRegistry(
    buildCatalog(opts.operatorCredentials, {
      ...(opts.shareBaseUrl ? { shareBaseUrl: opts.shareBaseUrl } : {}),
      ...(opts.damBaseUrl ? { damBaseUrl: opts.damBaseUrl } : {}),
      ...(opts.brandName ? { brandName: opts.brandName } : {}),
      ...(opts.damSkill ? { damSkill: opts.damSkill } : {}),
      curveBenderDeployment: opts.curveBenderDeployment ?? false,
    }),
  );

  const oauthEngine = createOAuthEngine({
    pendingStore: opts.pendingFlowStore,
  });
  const githubAppEngine = createGitHubAppEngine();
  const s3CredentialProbe = opts.e2eEnabled
    ? createAcceptingS3CredentialProbe()
    : createS3CredentialProbe();
  const providerKeyProbe = opts.e2eEnabled
    ? createAcceptingProviderKeyProbe()
    : createProviderKeyProbe();
  const refreshLoop = createOAuthRefreshLoop({
    db: opts.db,
    engine: oauthEngine,
    githubAppEngine,
    templates,
    secretStore: opts.secretStore,
    connectionLock: createXactLock(opts.db),
  });

  const accountLabelBackfill = createAccountLabelBackfill({
    db: opts.db,
    templates,
    secretStore: opts.secretStore,
  });

  return {
    templates,
    secretRequestStores: opts.secretRequestStores,
    oauthEngine,
    githubAppEngine,
    s3CredentialProbe,
    providerKeyProbe,
    mcpToolLister: createMcpToolLister(),
    toolAccessChanges: new Subject<void>(),
    refreshLoop,
    accountLabelBackfill,
    providerModelCatalog: createProviderModelCatalog({
      secretStore: opts.secretStore,
      discover: createModelDiscovery({
        log: (m) => getLogger().info(m),
        fetchImpl: outboundFetch,
      }),
      shipped: loadShippedHarnessFacts({
        log: (m) => getLogger().warn(m),
      }),
    }),
  };
}

export function createConnectionGrantsCleanupHook(
  db: Db,
): (agentId: string) => Promise<void> {
  const repo = createConnectionsRepository(db);
  return (agentId) => repo.revokeAllForAgent(agentId);
}

export function listConnectionGrantAgentIds(db: Db): Promise<string[]> {
  return createConnectionsRepository(db).listDistinctGrantAgentIds();
}

/* UNIT_BOUNDARY_DESCRIPTION: one pass of the conversion of connections made from a GitHub account into grants of the account, for every owner who still has one. An owner whose conversion fails is logged and tried again on the next pass; the others are still converted. It answers how many grants it wrote. */
export async function convertGitHubChildConnections(opts: {
  db: Db;
  serviceFor: (ownerId: string) => ManagedProviderConnections;
  log: (message: string) => void;
}): Promise<number> {
  let grants = 0;
  for (const ownerId of await listOwnersWithChildConnections(opts.db)()) {
    try {
      const done = await opts.serviceFor(ownerId).convertChildConnections();
      grants += done.grants;
      if (done.removed > 0 || done.unconvertible > 0)
        opts.log(
          `github child conversion: ${done.grants} grant(s), ${done.removed} connection(s) removed, ${done.dropped} dropped for an agent that held several, ${done.unconvertible} left with no stated reach`,
        );
    } catch (err) {
      opts.log(
        `github child conversion failed for one owner: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return grants;
}

export async function listManagedConnectionOwners(db: Db): Promise<string[]> {
  const repo = createConnectionsRepository(db);
  const owners = await Promise.all(
    [CURVE_BENDER_DEPLOYMENT_TEMPLATE_ID, ...REMOVED_PROVIDER_TEMPLATE_IDS].map(
      (templateId) => repo.listOwnersOfTemplate(templateId),
    ),
  );
  return [...new Set(owners.flat())];
}

export function listConnectionTemplateIds(db: Db): () => Promise<string[]> {
  return () => readConnectionTemplateIds(db);
}

export function createGrantedConnectionTemplates(db: Db): {
  templateOf(agentId: string, connectionId: string): Promise<string | null>;
  ownedTemplateOf(
    ownerSub: string,
    connectionId: string,
  ): Promise<string | null>;
  grantedTo(
    agentId: string,
  ): Promise<readonly { connectionId: string; templateId: string }[]>;
} {
  const repo = createConnectionsRepository(db);
  return {
    async templateOf(agentId, connectionId) {
      const granted = await repo.listConnectionsForAgent(agentId);
      return granted.find((c) => c.id === connectionId)?.templateId ?? null;
    },
    async ownedTemplateOf(ownerSub, connectionId) {
      const owned = await repo.get(connectionId, ownerSub);
      const pending =
        owned?.auth.kind === "oauth" &&
        !owned.auth.connectedAt &&
        !owned.auth.expiresAt;
      return owned && !pending ? owned.templateId : null;
    },
    async grantedTo(agentId) {
      const granted = await repo.listConnectionsForAgent(agentId);
      return granted.map((c) => ({
        connectionId: c.id,
        templateId: c.templateId,
      }));
    },
  };
}

interface PricedConnection {
  readonly connectionId: string;
  readonly provider: string;
  readonly env: Readonly<Record<string, string>>;
  credential(): Promise<string | null>;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the Connections of one provider template with
 * their env and a way to read their key, for the spend module's price
 * reader. The key is read from the secret store only when a read asks for
 * it, and only a key-header Connection has one.
 */
export function createPricedConnections(deps: {
  db: Db;
  secretStore: SecretStore;
}): {
  list(provider: string): Promise<PricedConnection[]>;
  one(connectionId: string): Promise<PricedConnection | null>;
} {
  const repo = createConnectionsRepository(deps.db);
  const priced = (connection: Connection): PricedConnection => ({
    connectionId: connection.id,
    provider: connection.templateId,
    env: connectionEnv(connection),
    credential: async () =>
      connection.auth.kind === "header"
        ? deps.secretStore.getField(connection.auth.valueRef)
        : null,
  });
  return {
    async list(provider) {
      return (await listConnectionsByTemplate(deps.db, provider)).map(priced);
    },
    async one(connectionId) {
      const connection = await repo.getById(connectionId);
      return connection ? priced(connection) : null;
    },
  };
}

export function createProviderEgressScopes(db: Db): {
  covers(agentId: string, request: ProviderEgressRequest): Promise<boolean>;
} {
  const repo = createConnectionsRepository(db);
  return {
    async covers(agentId, request) {
      const granted = await repo.listConnectionsForAgent(agentId);
      return providerEgressScopes(granted).some((scope) =>
        scopeCovers(scope, request),
      );
    },
  };
}

// UNIT_BOUNDARY_DESCRIPTION: answers the egress gate which grant limits the tool calls of a request of an Agent to a host, and the rule of each tool. Any MCP Connection with a Secret can limit its own MCP host, so it reads the Agent's granted Connections with each grant's tool access once for each request, with no cache, and the owner's change holds from the next request. For an Agent with Sentry on every grant limits, since the company security policy's rules may decide any of its calls. The one read answers every host the check looks up, and whether the Agent holds a limiting grant on any host, for a request whose real host the gateway did not say. `sentry` says the Agent has Sentry on, so the gate checks a request on every host it names.
export function createToolAccessConnections(
  db: Db,
  templates: Pick<ConnectionTemplateRegistry, "get">,
  sentryOn: (agentId: string) => Promise<boolean> = async () => false,
): {
  forAgent(agentId: string): Promise<{
    limiting(request: {
      host: string;
      connectionId: string | null;
    }): ToolAccessLimit | null;
    held(): LimitingConnection | null;
    granted(connectionId: string): boolean;
    sentry: boolean;
  }>;
} {
  const repo = createConnectionsRepository(db);
  const templateOf = (templateId: string) => templates.get(templateId);
  return {
    async forAgent(agentId) {
      const [granted, everyGrant] = await Promise.all([
        repo.listGrantedConnections(agentId),
        sentryOn(agentId),
      ]);
      return {
        limiting: (request) =>
          toolAccessFor(granted, templateOf, request, { everyGrant }),
        held: () => heldToolAccess(granted, templateOf, { everyGrant }),
        granted: (connectionId) =>
          granted.some((grant) => grant.connection.id === connectionId),
        sentry: everyGrant,
      };
    },
  };
}

// UNIT_BOUNDARY_DESCRIPTION: reads the tool-access policy's data from the database: every grant, the granted Connections with their Templates' facts, and every tool rule, in one consistent read.
export function createToolAccessData(
  db: Db,
  templates: Pick<ConnectionTemplateRegistry, "get">,
): { read(): Promise<ToolAccessData> } {
  const repo = createConnectionsRepository(db);
  return {
    async read() {
      return toolAccessDataOf(await repo.readToolAccessSnapshot(), (id) =>
        templates.get(id),
      );
    },
  };
}

function notifyingToolAccessChanges(
  repo: ConnectionsRepository,
  changed: () => void,
): ConnectionsRepository {
  const after =
    <A extends unknown[], R>(write: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      const result = await write(...args);
      changed();
      return result;
    };
  return {
    ...repo,
    setToolMode: after(repo.setToolMode),
    setGrantToolAccess: after(repo.setGrantToolAccess),
    writeDescriptionToolRules: after(repo.writeDescriptionToolRules),
    resetToolAnswer: after(repo.resetToolAnswer),
    grant: after(repo.grant),
    grantSet: after(repo.grantSet),
    revoke: after(repo.revoke),
    revokeAllForAgent: after(repo.revokeAllForAgent),
    delete: after(repo.delete),
    updateContributions: after(repo.updateContributions),
    updateToolList: after(repo.updateToolList),
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: remembers the answer someone gave to a held tool call as the answer of the ask once rules that asked for it, and tells the tool-access policy's sync, so later calls follow the answer without asking. `changed` resolves once the policy's data was pushed, or the push was tried, and `remember` waits for it: a call decided between the write and the push is decided from old data, which is no decision. Answers the answers written. */
export function createToolAnswerWriter(
  db: Db,
  changed: () => Promise<void>,
): ToolAnswerWriter {
  return toolAnswerWriterOf(createConnectionsRepository(db), changed);
}

interface ToolAnswerWriter {
  remember(
    ruleIds: readonly string[],
    answer: { verdict: "allow" | "deny"; answeredBy: string },
  ): Promise<GrantToolAnswerRow[]>;
}

export function toolAnswerWriterOf(
  repo: Pick<ConnectionsRepository, "rememberToolAnswers">,
  changed: () => Promise<void>,
): ToolAnswerWriter {
  return {
    async remember(ruleIds, answer) {
      const written = await repo.rememberToolAnswers(ruleIds, answer);
      if (written.length > 0) await changed();
      return written;
    },
  };
}

export function createToolCallLabels(deps: {
  db: Db;
  secretStore: SecretStore;
}): ToolCallLabels {
  return createToolCallLabelsService({
    repo: createConnectionsRepository(deps.db),
    secretStore: deps.secretStore,
  });
}

export function createConnectionNames(db: Db): {
  namesOf(ownerSub: string): Promise<ReadonlyMap<string, string>>;
} {
  const repo = createConnectionsRepository(db);
  return {
    async namesOf(ownerSub) {
      return new Map(
        (await repo.listByOwner(ownerSub)).map((c) => [c.id, c.name]),
      );
    },
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the tool rules Sentry's onboarding reads and writes for an Agent with Sentry on, each through the connections service of the owner who may set them: the Agent's owner reads, and a grant's rules are written as the Connection's owner, the one who sets them in the app. An Agent the install does not hold reads as null; a write for an Agent with Sentry off, or one the install does not hold, is refused, so no owner gets rules from the description without turning Sentry on. */
export function sentryToolRulesOf(deps: {
  agentOf(agentId: string): Promise<{ owner: string; sentry: boolean } | null>;
  connectionOwnerOf(connectionId: string): Promise<string | null>;
  serviceFor(ownerId: string): DescriptionToolRules;
}): {
  targets(agentId: string): Promise<ToolRuleTarget[] | null>;
  write(
    agentId: string,
    connectionId: string,
    rules: readonly DescriptionToolRule[],
  ): Promise<DescriptionRulesWrite>;
} {
  return {
    async targets(agentId) {
      const agent = await deps.agentOf(agentId);
      if (!agent) return null;
      return deps.serviceFor(agent.owner).toolRuleTargets(agentId);
    },
    async write(agentId, connectionId, rules) {
      const agent = await deps.agentOf(agentId);
      if (!agent)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "no such agent on this install",
        });
      if (!agent.sentry)
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "Sentry is off for this agent, so its tool rules are not filled in from its description",
        });
      const owner = await deps.connectionOwnerOf(connectionId);
      if (owner === null)
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "connection not found",
        });
      return deps
        .serviceFor(owner)
        .setDescriptionToolRules({ agentId, connectionId, rules });
    },
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the one-time read at start of the tool lists stored before tool descriptions were kept, each through its owner's Connections service, as the Refresh button reads it. */
export function composeToolDescriptionBackfill(opts: {
  db: Db;
  serviceFor: (ownerId: string) => Pick<ConnectionsService, "refreshTools">;
  log: (message: string) => void;
}): ToolDescriptionBackfill {
  return createToolDescriptionBackfill({
    connections: () => listConnectionsWithUndescribedTools(opts.db),
    refresh: (conn) =>
      opts.serviceFor(conn.ownerId).refreshTools({ id: conn.id }),
    log: opts.log,
  });
}

export function composeConnectionsForOwner(opts: {
  ownerId: string;
  /* UNIT_BOUNDARY_DESCRIPTION: whether the caller is a person signed in. Only they give any Agent a Slack Connection, so no key gives the Slack Account again without the channel limit its owner set. */
  signedIn: boolean;
  db: Db;
  templates: ReturnType<typeof createConnectionTemplateRegistry>;
  oauthEngine: OAuthEngine;
  githubAppEngine: GitHubAppEngine;
  s3CredentialProbe: S3CredentialProbe;
  providerKeyProbe: ProviderKeyProbe;
  secretStore: SecretStore;
  runtimeMutator: RuntimeMutator;
  agentsRepo: AgentsRepository;
  connectionRulesSync: ConnectionRulesSync;
  oauthCallbackUrl: string;
  brandName: string;
  maxSharedKbConnections?: number;
  damKey: DamKeyPort;
  mcpToolLister: McpToolLister;
  curveBenderDeploymentKey: string | null;
  harnesses: Pick<HarnessCatalog, "default" | "harnesses">;
  providerModelCatalog: ProviderModelCatalog;
  newAgentProvider?: () => Promise<{
    connectionId: string;
    harness: string;
  } | null>;
  parentOf: (agentId: string) => Promise<string | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: who grants in this request, and what holds a grant to what its granting principal holds. */
  grantCheck: GrantCheck;
  sentryOn?: (agentId: string) => Promise<boolean>;
  toolAccessChanged: () => void;
  resolveUserEmail?: (sub: string) => Promise<string | null>;
}): ConnectionsService & ManagedProviderConnections & DescriptionToolRules {
  const repo = notifyingToolAccessChanges(
    createConnectionsRepository(opts.db),
    opts.toolAccessChanged,
  );
  const derivedKeys = listDerivedKeys(opts.db);
  const connectionLock = createXactLock(opts.db);
  const editors = createAgentEditorsRepository(opts.db);

  const port: FanOutPort = {
    async setConnectionGrants(agentId, connectionIds): Promise<void> {
      await opts.agentsRepo.patchSpec(agentId, {
        grantedConnectionIds: connectionIds,
        derivedCredentials: derivedCredentialsOf(
          connectionIds,
          await derivedKeys(agentId),
        ),
      });
    },
    async syncEgressHosts(input): Promise<void> {
      await opts.connectionRulesSync.syncForAgent(input);
    },
  };

  const fanOut = createContributionFanOut({
    port,
    runtimeMutator: opts.runtimeMutator,
  });

  const oauthFlow = createOAuthFlowService({
    engine: opts.oauthEngine,
    githubAppEngine: opts.githubAppEngine,
    repo,
    templates: opts.templates,
    secretStore: opts.secretStore,
    runtimeMutator: opts.runtimeMutator,
    ownerId: opts.ownerId,
    callbackUrl: opts.oauthCallbackUrl,
    connectionLock,
    mcpToolLister: opts.mcpToolLister,
  });

  return createConnectionsService({
    ownerId: opts.ownerId,
    signedIn: opts.signedIn,
    parentOf: opts.parentOf,
    grantCheck: opts.grantCheck,
    ...(opts.sentryOn && { sentryOn: opts.sentryOn }),
    templates: opts.templates,
    repo,
    secretStore: opts.secretStore,
    fanOut,
    oauthFlow,
    oauthEngine: opts.oauthEngine,
    githubAppEngine: opts.githubAppEngine,
    s3CredentialProbe: opts.s3CredentialProbe,
    providerBalance: createProviderBalanceSource(),
    providerKeyProbe: opts.providerKeyProbe,
    credentialProbe: createCredentialProbe(),
    oauthCallbackUrl: opts.oauthCallbackUrl,
    brandName: opts.brandName,
    damKey: opts.damKey,
    mcpToolLister: opts.mcpToolLister,
    slackChannelLister: createSlackChannelLister(),
    ...(opts.resolveUserEmail
      ? { resolveUserEmail: opts.resolveUserEmail }
      : {}),
    connectionLock,
    isOwnedAgent: (agentId) => opts.agentsRepo.isOwnedBy(agentId, opts.ownerId),
    agentHasEditors: async (agentId) =>
      (await editors.list(agentId)).length > 0,
    resolveKbShare: createKbShareResolver(opts.db),
    curveBenderDeploymentKey: opts.curveBenderDeploymentKey,
    harnesses: opts.harnesses,
    providerModelCatalog: opts.providerModelCatalog,
    newAgentProvider: opts.newAgentProvider,
    ...(opts.maxSharedKbConnections !== undefined
      ? { maxSharedKbConnections: opts.maxSharedKbConnections }
      : {}),
  });
}

export function composeSecretRequestsForOwner(opts: {
  ownerId: string;
  db: Db;
  uiBaseUrl: string;
  stores: SecretRequestStores;
  templates: ReturnType<typeof createConnectionTemplateRegistry>;
  connections: Pick<
    ConnectionsService,
    | "createFromTemplate"
    | "update"
    | "getConnection"
    | "updateAgentConnections"
    | "setGrantScope"
  >;
  agentName: (agentId: string) => Promise<string | null>;
}): SecretRequestsService {
  return createSecretRequestsService({
    ownerId: opts.ownerId,
    uiBaseUrl: opts.uiBaseUrl,
    pending: opts.stores.pending,
    outcomes: opts.stores.outcomes,
    templates: opts.templates,
    repo: createConnectionsRepository(opts.db),
    connections: opts.connections,
    agentName: opts.agentName,
  });
}

export function composeAgentSecretRequests(opts: {
  ownerId: string;
  agentId: string;
  db: Db;
  uiBaseUrl: string;
  stores: SecretRequestStores;
  templates: ReturnType<typeof createConnectionTemplateRegistry>;
}): AgentSecretRequests {
  return createAgentSecretRequests({
    ownerId: opts.ownerId,
    agentId: opts.agentId,
    uiBaseUrl: opts.uiBaseUrl,
    pending: opts.stores.pending,
    outcomes: opts.stores.outcomes,
    templates: opts.templates,
    repo: createConnectionsRepository(opts.db),
  });
}

/* UNIT_BOUNDARY_DESCRIPTION: the Secret Requests made for the owner's Agents through the API, each for the one Agent the call names, after the enforcement point decided the call on that Agent. Each request is narrowed as an Agent's own is, and nothing here returns a secret. */
export function composeAgentSecretRequestsForOwner(opts: {
  ownerId: string;
  db: Db;
  uiBaseUrl: string;
  stores: SecretRequestStores;
  templates: ReturnType<typeof createConnectionTemplateRegistry>;
}): AgentSecretRequestsService {
  const forAgent = (agentId: string) =>
    composeAgentSecretRequests({ ...opts, agentId });
  return {
    options: (agentId) => forAgent(agentId).options(),
    request: (agentId, input) =>
      "connectionId" in input
        ? forAgent(agentId).request({
            action: "update",
            connectionId: input.connectionId,
          })
        : forAgent(agentId).requestNew(input),
    status: (agentId, requestId) => forAgent(agentId).status(requestId),
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the platform Connection's key port for one owner: the owner's own key it is minted with, and the keys it issues for that owner's Agents as the derived credentials of their scoped grants, each named after its Agent. Both are the owner's API keys, so the owner sees and can revoke them. */
export function damKeyPortOf(
  apiKeys: {
    createService: (perRequest: {
      ownerSub: string;
      surface: string;
    }) => ApiKeysService;
    activeKeyIds: (ids: readonly string[]) => Promise<ReadonlySet<string>>;
    keyLedger: (ownerSub: string) => DamKeyLedger;
    agentKeys: AgentKeyIssuer;
  },
  ownerSub: string,
  brandName: string,
): DamKeyPort {
  return damKeyPortFor(
    apiKeys.createService({ ownerSub, surface: "platform" }),
    { activeKeyIds: apiKeys.activeKeyIds, ledger: apiKeys.keyLedger(ownerSub) },
    brandName,
    {
      issue: async (agentId) => {
        const issued = await apiKeys.agentKeys.issue({
          ownerSub,
          agentId,
          name: `${damKeyName(brandName)} · ${agentId}`,
        });
        return issued.ok ? issued.value : null;
      },
      issueForNewAgent: (agentId) =>
        apiKeys.agentKeys.issueForNewAgent({
          ownerSub,
          agentId,
          name: `${damKeyName(brandName)} · ${agentId}`,
        }),
      grantSwitches: async (id, switches) => {
        await apiKeys.agentKeys.grantSwitches({ ownerSub, id, switches });
      },
    },
  );
}

export {
  listAgentIdsWithDerivedCredentials,
  listConnectionsDerivedForAgent,
  listGitHubParentsGrantedTo,
} from "./infrastructure/connections-repository.js";
