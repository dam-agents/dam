import { earliestExpiry } from "../domain/github-user-token-scope.js";
import { randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { TRPCError } from "@trpc/server";
import {
  parseKbShareString,
  SHARED_NOT_AS_OWNER,
  CURVE_BENDER_DEPLOYMENT_TEMPLATE_ID,
  displayNameForTemplate,
  PROVIDER_TEMPLATE_IDS,
  providerTypeForTemplateId,
  type ConnectionStatus,
  SHARED_KB_TEMPLATE_ID,
  DAM_TEMPLATE_ID,
  IBM_LITELLM_HOST,
  type AgentConnections,
  type Connection,
  type ConnectionCreateInput,
  type ConnectionCredentialUpdate,
  type ConnectionsService,
  type ConnectionTemplateView,
  type ConnectionView,
  type Contribution,
  type GitHubUserTokenScope,
  type CredentialCheck,
  type CredentialCheckPolicy,
  credentialExpiresSoon,
  type ProviderBalance,
  type ProviderKeyCheck,
  type ProviderKeyRecheck,
  type SecretRef,
  type SlackChannelChoices,
  preferenceGroupOf,
  signingTargetOf,
  unaddressableRivalHost,
  aliasForProviderType,
  orderByAlias,
  providerAliasConflict,
  harnessFits,
  type ConnectionProviderView,
  type ConnectionToolAccess,
  type ConnectionToolAccessRecord,
  type DerivedCredential,
  type GrantScope,
  type GrantToolAccess,
  type GrantToolAnswer,
  type GrantToolOrigin,
  type HarnessCatalog,
  type ProviderPresetType,
  type ToolMode,
  platformOwnScope,
  refuseKeySwitches,
} from "api-server-api";
import type { SecretStore } from "../../secret-store/index.js";
import type {
  ConnectionsRepository,
  DescriptionRulesWrite,
  GrantToolAnswerRow,
  GrantToolRuleOriginRow,
} from "../infrastructure/connections-repository.js";
import type {
  DescriptionToolRule,
  ToolRuleMode,
  ToolRuleOrigin,
} from "../infrastructure/tool-rule-rows.js";
import { ruleOfMode } from "../infrastructure/tool-rule-rows.js";
import type { ProviderModelCatalog } from "./provider-model-catalog.js";
import type {
  ConnectionTemplate,
  ConnectionTemplateRegistry,
  OAuthConnectionTemplate,
} from "../domain/connection-template.js";
import {
  hostnameOf,
  inheritsFamily,
  isHostChoice,
  isRetiredHost,
  oauthClientIdFor,
  operatorAppFor,
  templateToView,
} from "../domain/connection-template.js";
import {
  connectionHostOf,
  rehostedContributions,
} from "../domain/github-enterprise-host.js";
import {
  buildConnection,
  configInputContributions,
  gitHubAppApiBase,
  normalizePrivateKeyPem,
} from "../domain/build-connection.js";
import { parseClusterEndpoint } from "../domain/kubernetes-contributions.js";
import {
  grantAccessOf,
  isMcpConnection,
  limitsToolCalls,
  MAX_TOOL_ACCESS_OVERRIDES,
  MAX_TOOL_NAME_LENGTH,
  mcpServerOf,
  normalizedAccess,
  operationRulesOf,
  readToolsOf,
  descriptionGroupsOf,
  startingAccessOf,
  toolModeOf,
  toolModesOf,
  toolOperationsOf,
  type McpToolLister,
  type ToolAccessTemplate,
} from "../domain/tool-access.js";
import { createMcpToolList } from "./mcp-tool-list.js";
import type { SlackChannelLister } from "../domain/slack-channels.js";
import {
  DAM_KEY_INPUT,
  PLATFORM_CHILDREN_NARROWED_INPUT,
  PLATFORM_DEFAULTS_INPUT,
  isDamConnection,
  type DamKeyPort,
} from "../domain/dam-connection.js";
import {
  isGitHubInstallation,
  isGitHubParent,
  isGitHubSignIn,
  isGrantable,
  INSTALLATION_CONNECTED_WHOLE,
  namesInstallationReach,
  splitsIntoParent,
  withoutParentScope,
  withoutScope,
} from "../domain/github-parent.js";
import {
  gitHubUserTokenApiBase,
  supportsGitHubUserTokenScope,
} from "../domain/github-user-token-scope.js";
import {
  shareIdFromTokenHeader,
  tokenHeaderName,
} from "../../kb-shares/index.js";
import {
  tokenRejectionOf,
  withoutRefreshFailureMarker,
} from "../domain/refresh-failure-marker.js";
import {
  buildConnectionSdsFields,
  connectionSecretAnnotations,
  CONNECTION_TOKEN_PLACEHOLDER,
  UPSTREAM_CA_SECRET_FIELD,
} from "../domain/connection-sds.js";
import {
  awsCredentialsFile,
  parseS3Endpoint,
  s3EndpointOrigin,
  type Sigv4KeyPair,
  sigv4KeyPair,
} from "../domain/s3-contributions.js";
import {
  balanceQueryFor,
  type ProviderBalanceSource,
} from "../domain/provider-balance.js";
import type {
  S3CredentialProbe,
  S3CredentialProbeFailure,
} from "../domain/s3-credential-probe.js";
import {
  providerKeyTargetOf,
  type ProviderKeyProbe,
  type ProviderKeyProbeOutcome,
} from "../domain/provider-key-probe.js";
import {
  DiscoveryEndpointCredentialsError,
  discoverMcpAuth,
} from "../infrastructure/mcp-discovery.js";
import { oauthClientSource } from "../domain/client-id-metadata.js";
import { probeClusterCa } from "../infrastructure/cluster-ca-probe.js";
import {
  UNRECOGNIZED_OAUTH_ERROR,
  type OAuthEngine,
} from "../infrastructure/oauth-engine.js";
import type { GitHubAppEngine } from "../infrastructure/github-app-engine.js";
import { stripControlChars } from "../infrastructure/github-identity.js";
import type { ContributionFanOut } from "./contribution-fanout.js";
import { grantBoundary } from "../../../core/escalation.js";
import {
  grantEscalation,
  type GrantEscalation,
  type GrantCheck,
  type HeldGrant,
  type HostAllow,
} from "../domain/grant-escalation.js";
import { isSlackConnection } from "../domain/slack-connection.js";
import type { OAuthFlowService } from "./oauth-flow.js";
import { mintClientCredentialsToken } from "./client-credentials.js";
import {
  appAuthForScope,
  checkGitHubApp,
  describeGitHubAppToken,
  githubAppGrantKey,
  gitHubAppMintLockKey,
  mintAppGrantTokens,
  mintGitHubAppToken,
} from "./github-app.js";
import type { XactLock } from "../../../core/xact-lock.js";
import { agentGrantLockKey } from "../domain/agent-grant-lock.js";
import {
  oauthAccessToken,
  refreshOAuthAccessToken,
  resolveOAuthClient,
  type OAuthAuth,
} from "./oauth-token.js";
import {
  githubGrantKey,
  grantUserToken,
  refusalMarked,
} from "./github-children.js";
import { connectionRefreshLockKey } from "./oauth-refresh.js";
import {
  mintUnderLock,
  renewedAuth,
  writeToken,
  type CredentialWriterDeps,
  type TokenAuth,
} from "./credential-writer.js";
import { recordAccountLabel } from "./account-label.js";
import { accountLabelOf } from "../domain/account-label.js";
import {
  KEY_CHECK_INPUT_KEY,
  keyCheckOf,
} from "../domain/provider-key-check.js";
import {
  CREDENTIAL_CHECK_INPUT_KEY,
  CredentialCheckNotPassed,
  credentialCheckOf,
  credentialProbeTarget,
  fromKeyCheck,
  type CredentialProbe,
  type CredentialProbeOutcome,
} from "../domain/credential-check.js";
import { emit, EventType } from "../../../events.js";
import { getLogger } from "../../../core/logger.js";
import { securityLog } from "../../../core/security-log.js";
import {
  type ChildGrant,
  planChildConversion,
} from "../domain/github-child-conversion.js";
import { isUniqueViolation } from "../../../core/db-errors.js";

const MAX_SHARED_KB_CONNECTIONS_PER_OWNER = 20;
const PROVIDER_IS_ACTIVE: Record<ConnectionStatus, boolean> = {
  active: true,
  expired: false,
  pending: false,
  disconnected: false,
};

function assertNoUnaddressableRival(
  added: readonly Connection[],
  desired: readonly Connection[],
): void {
  for (const connection of added) {
    const conflict = providerAliasConflict(desired, connection);
    if (conflict) {
      throw new TRPCError({
        code: "CONFLICT",
        message: `this agent already has a ${conflict.displayName} provider ('${conflict.held.name}'); an agent holds one '${conflict.alias}' provider, so remove it before granting '${connection.name}'`,
      });
    }
    for (const other of desired) {
      const host = unaddressableRivalHost(connection, other);
      if (host === undefined) continue;
      throw new TRPCError({
        code: "CONFLICT",
        message: `an agent can use only one of '${other.name}' and '${connection.name}': both sign in to ${host}`,
      });
    }
  }
}

function loggedAccess(access: GrantToolAccess): Record<string, unknown> {
  return {
    read: access.read,
    write: access.write,
    overrides: Object.keys(access.overrides).length,
    operations: operationRulesOf(access).length,
  };
}

function shownAnswersOf(
  answers: readonly GrantToolAnswerRow[],
  connectionId: string,
  emails: ReadonlyMap<string, string | null>,
): GrantToolAnswer[] {
  return answers.flatMap((answer) => {
    if (answer.connectionId !== connectionId || !answer.rule) return [];
    const email = emails.get(answer.answeredBy);
    return [
      {
        rule: answer.rule,
        verdict: answer.verdict,
        answeredBy: answer.answeredBy,
        ...(email ? { answeredByEmail: email } : {}),
        answeredAt: answer.answeredAt.toISOString(),
      },
    ];
  });
}

function shownOriginsOf(
  origins: readonly GrantToolRuleOriginRow[],
  connectionId: string,
  emails: ReadonlyMap<string, string | null>,
): GrantToolOrigin[] {
  return origins.flatMap((row) => {
    if (row.connectionId !== connectionId || !row.rule) return [];
    const email =
      row.origin === "description" ? null : emails.get(row.updatedBy);
    return [
      {
        rule: row.rule,
        origin: row.origin,
        ...(row.origin === "description" && row.reason
          ? { reason: row.reason }
          : {}),
        ...(row.origin !== "description" && row.described
          ? {
              described: {
                rule: ruleOfMode(row.described.mode),
                reason: row.described.reason,
              },
            }
          : {}),
        ...(row.chosen !== null ? { chosen: row.chosen } : {}),
        setBy: row.updatedBy,
        ...(email ? { setByEmail: email } : {}),
        setAt: row.updatedAt.toISOString(),
      },
    ];
  });
}

/* UNIT_BOUNDARY_DESCRIPTION: who the security log and each rule's `updated_by` name for a write of rules from an Agent's description. */
export const DESCRIPTION_RULES_ACTOR = "sentry";

/* UNIT_BOUNDARY_DESCRIPTION: the most characters of the description's words one rule from it keeps as its reason. */
export const MAX_DESCRIPTION_REASON_LENGTH = 1000;

/* UNIT_BOUNDARY_DESCRIPTION: one MCP Connection an Agent holds, as Sentry's onboarding reads it to decide its tool rules from the description: its id, name and MCP host, the tools it last read from the server with each one's description where the server gives one (null until it has), the operations of each tool that has them, and every rule the grant stores of one tool or one operation, with where it came from. */
export interface ToolRuleTarget {
  readonly connection: string;
  readonly name: string;
  /* UNIT_BOUNDARY_DESCRIPTION: the id of the Template the Connection was made from, so Sentry can tell what kind of destination its host is. */
  readonly template: string;
  readonly host: string;
  readonly tools:
    readonly { name: string; readOnly: boolean; description?: string }[] | null;
  readonly operations: Readonly<Record<string, readonly string[]>>;
  readonly rules: readonly {
    readonly tool: string;
    readonly operation: string | null;
    readonly mode: ToolRuleMode;
    readonly origin: ToolRuleOrigin;
    readonly reason: string | null;
  }[];
}

/* UNIT_BOUNDARY_DESCRIPTION: the tool rules an Agent's description decides, as Sentry's onboarding reads and writes them through the in-cluster API. Server-side only. */
export interface DescriptionToolRules {
  /* UNIT_BOUNDARY_DESCRIPTION: the MCP Connections the Agent holds whose requests the gateway reads, the only ones a tool rule decides. */
  toolRuleTargets(agentId: string): Promise<ToolRuleTarget[]>;
  /* UNIT_BOUNDARY_DESCRIPTION: writes the rules the Agent's description decides on one of its grants, through the same path as a person's save: the same checks of tools and operations and the same cap, the security log, and the tool-access policy's push. Only rules from the description are rewritten; a rule a person set stays and wins, and an unchanged rule keeps its remembered answer. */
  setDescriptionToolRules(input: {
    agentId: string;
    connectionId: string;
    rules: readonly DescriptionToolRule[];
  }): Promise<DescriptionRulesWrite>;
}

function loggedAnswer(answer: GrantToolAnswerRow): Record<string, unknown> {
  return {
    ruleId: answer.ruleId,
    rule: answer.rule,
    verdict: answer.verdict,
    answeredBy: answer.answeredBy,
    answeredAt: answer.answeredAt.toISOString(),
  };
}

function parentKindOf(conn: Connection): string {
  return conn.auth.kind === "github-app"
    ? "GitHub App installation"
    : "GitHub sign-in";
}

function assertGrantable(conn: Connection): void {
  if (isGrantable(conn)) return;
  throw new TRPCError({
    code: "BAD_REQUEST",
    message: `'${conn.name}' is a ${parentKindOf(conn)}, which no agent can hold: give the agent a connection made from it`,
  });
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: a provider Connection the deployment owns: the
 * template exists only while the deployment configures it, its key is the
 * deployment's, and the user never enters or changes it. A key of null means
 * the install no longer serves it, so the only reconcile left is to remove
 * the Connections it left behind.
 */
export interface ManagedProvider {
  templateId: string;
  name: string;
  key: string | null;
  refusal: string;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the provider templates this release only removes.
 * DAM inference is gone from the catalog, the config and the chart, but a user
 * who held one keeps its Connection, its grants, its egress rules and its copy
 * of the operator's key, and its env would keep pointing the Agent's sessions
 * at a server that nothing prices or lists. As a keyless managed provider it
 * is deleted on each user's next boot sweep or listing. Drop it after that
 * release has rolled out everywhere.
 */
export const REMOVED_PROVIDER_TEMPLATE_IDS: readonly string[] = [
  "platform-llm",
];

export interface ChildConversionResult {
  grants: number;
  removed: number;
  dropped: number;
  unconvertible: number;
}

export interface ManagedProviderConnections {
  /* UNIT_BOUNDARY_DESCRIPTION: writes again the Secret of every MCP Connection these Agents hold, so each asks the gateway for request bodies. With Sentry on, the gate reads the body of every request to an MCP host, and the gateway sends a body only where the Connection's Secret asks for it. A Secret written before every MCP Connection asked for bodies, under a grant that limits no tool call, does not; with Sentry on every call of such a Connection would be refused. */
  askForRequestBodies(agentIds: readonly string[]): Promise<void>;
  reconcileManagedConnections(): Promise<void>;
  /* UNIT_BOUNDARY_DESCRIPTION: gives each of these Agents of the owner that does not hold the platform Connection that Connection, held as itself, once for the owner: the Agents made before every new Agent got it. An Agent that holds it already is left as it is, with one exception: a child that took it from its parent with its owner's access, among these Agents and the Environments named, is narrowed to its own scope, because owner access never passes to a child. Each half runs once for the owner, marked apart: the grants, then the narrowing, so an owner whose Agents were given the Connection by an earlier release still has its children narrowed. Null when the install has no platform Connection or both halves ran before. Server-side only. */
  grantPlatformDefaults(
    agentIds: readonly string[],
    environmentIds?: readonly string[],
  ): Promise<{ granted: number; narrowed: number; failed: number } | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: removes every derived credential the owner's Connections hold for one Agent, its Secret and its key, for an Agent that is gone. Server-side only: an Agent's cleanup calls it after the Agent and its grants are deleted. */
  forgetAgentDerived(
    agentId: string,
    connectionIds: readonly string[],
  ): Promise<void>;
  /* UNIT_BOUNDARY_DESCRIPTION: turns every connection made from one of the owner's GitHub sign-ins or installations into grants of the account itself, and removes those connections. It answers what it did. Server-side only, safe to run again: what is already converted is left alone. */
  convertChildConnections(): Promise<ChildConversionResult>;
}

export function createConnectionsService(deps: {
  ownerId: string;
  /* UNIT_BOUNDARY_DESCRIPTION: whether the caller is a person signed in. Only they give any Agent a Slack Connection, so no key, and so no Agent, gives the Slack Account again without the channel limit its owner set. */
  signedIn: boolean;
  templates: ConnectionTemplateRegistry;
  repo: ConnectionsRepository;
  secretStore: SecretStore;
  fanOut: ContributionFanOut;
  oauthFlow: OAuthFlowService;
  oauthEngine: OAuthEngine;
  githubAppEngine: GitHubAppEngine;
  s3CredentialProbe: S3CredentialProbe;
  providerBalance: ProviderBalanceSource;
  providerKeyProbe: ProviderKeyProbe;
  credentialProbe: CredentialProbe;
  oauthCallbackUrl: string;
  brandName: string;
  connectionLock: XactLock;
  isOwnedAgent: (agentId: string) => Promise<boolean>;
  /* UNIT_BOUNDARY_DESCRIPTION: whether an Agent's Editor List names anyone, read as stored now. A write that makes the Agent act as its owner asks it under the Agent's grant lock, which naming an editor holds too. */
  agentHasEditors: (agentId: string) => Promise<boolean>;
  /* UNIT_BOUNDARY_DESCRIPTION: the email of a signed-in user, by subject, for naming who gave a remembered answer; null when the directory has none. */
  resolveUserEmail?: (sub: string) => Promise<string | null>;
  resolveKbShare: (
    shareId: string,
    presentedSecret: string | null,
  ) => Promise<{
    agentId: string;
    name: string | null;
    reachable: boolean;
  } | null>;
  maxSharedKbConnections?: number;
  curveBenderDeploymentKey?: string | null;
  /* UNIT_BOUNDARY_DESCRIPTION: the owner's API keys, as the Connection that drives this install is minted with one; absent means this api-server cannot mint it, so no such Connection is provisioned. */
  damKey?: DamKeyPort;
  /* UNIT_BOUNDARY_DESCRIPTION: reads the tool list of an MCP server, with the credential the service hands over; the service stores what it returns on the Connection. */
  mcpToolLister: McpToolLister;
  /* UNIT_BOUNDARY_DESCRIPTION: reads the channels of a Slack workspace with a Slack Account's user token, for the owner who picks the channels a grant may read. */
  slackChannelLister: SlackChannelLister;
  harnesses: Pick<HarnessCatalog, "default" | "harnesses">;
  providerModelCatalog: ProviderModelCatalog;
  /* UNIT_BOUNDARY_DESCRIPTION: the Connection a plain create grants from the owner's default for new agents, and the harness that default boots the agent on, in place of the default harness's provider order; null while that default names none the owner holds. */
  newAgentProvider?: () => Promise<{
    connectionId: string;
    harness: string;
  } | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: whether an Agent has Sentry on, its own switch or that of the Agent that launched it. A new grant of an MCP Connection to such an Agent writes the Connection's Secret again, whatever its tool access, since the gate then reads every request body. Absent: no Agent has. */
  sentryOn?: (agentId: string) => Promise<boolean>;
  /* UNIT_BOUNDARY_DESCRIPTION: the stored parent of a sub-agent, an Environment included, or null for every other Agent. A new grant of a sub-agent copies the tool access of this parent's grant of the same Connection. */
  parentOf: (agentId: string) => Promise<string | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: who grants in this request, and what holds a grant to what its granting principal holds. Every set of grants is checked against it under the grant lock, whoever calls. */
  grantCheck: GrantCheck;
}): ConnectionsService & ManagedProviderConnections & DescriptionToolRules {
  const maxSharedKbConnections =
    deps.maxSharedKbConnections ?? MAX_SHARED_KB_CONNECTIONS_PER_OWNER;
  const toolList = createMcpToolList({
    lister: deps.mcpToolLister,
    repo: deps.repo,
    templates: deps.templates,
    secretStore: deps.secretStore,
    connectionLock: deps.connectionLock,
    engine: deps.oauthEngine,
    githubAppEngine: deps.githubAppEngine,
  });

  function writerDeps(lockKey: string): CredentialWriterDeps {
    return {
      repo: deps.repo,
      secretStore: deps.secretStore,
      connectionLock: deps.connectionLock,
      lockKey,
    };
  }

  function providerView(templateId: string): ConnectionProviderView | null {
    const type = providerTypeForTemplateId(templateId);
    if (type === null) return null;
    return {
      alias: aliasForProviderType(type),
      harnesses: deps.harnesses.harnesses
        .filter((h) => harnessFits(deps.harnesses, h.name, type, templateId))
        .map((h) => h.name),
    };
  }

  /* UNIT_BOUNDARY_DESCRIPTION: whether the key the DAM Connection names is still live. A key its owner revoked in Settings stops working at once, so the Connection has to read as expired rather than active; a key store that cannot answer says nothing, because this is a listing and not a gate. */
  async function damKeyIsLive(conn: Connection): Promise<boolean> {
    const keyId = rememberedInput(conn, DAM_KEY_INPUT);
    if (keyId === null || !deps.damKey) return true;
    try {
      return (await deps.damKey.active([keyId])).has(keyId);
    } catch {
      return true;
    }
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the install's own API host, which only the DAM Connection may claim: a second Connection there would put another credential, another upstream port and another upstream CA on the same TLS chain, so the install's key could be sent where that Connection points. */
  function installHost(): string | null {
    const template = deps.templates.get(DAM_TEMPLATE_ID);
    return template && "host" in template && template.host
      ? template.host.toLowerCase()
      : null;
  }

  function assertNotInstallHost(
    templateId: string,
    contributions: readonly Contribution[],
  ): void {
    if (isDamConnection(templateId)) return;
    const host = installHost();
    if (host === null) return;
    const claimed = contributions.some(
      (c) =>
        (c.kind === "egress-allow" ||
          c.kind === "egress-inject" ||
          c.kind === "egress-sign") &&
        c.host.toLowerCase() === host,
    );
    if (!claimed) return;
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `"${host}" is this install's own address, which only the Connection the platform makes for it may reach: an Agent that drives ${deps.brandName} uses that one.`,
    });
  }

  async function firstProviderPerAlias(
    fits: (type: ProviderPresetType, templateId: string) => boolean,
    harness?: string,
    upTo?: string,
  ): Promise<{ id: string; type: ProviderPresetType }[]> {
    const oldest = await deps.repo.listByOwnerOldestFirst(deps.ownerId);
    const cutoff =
      upTo === undefined ? -1 : oldest.findIndex((c) => c.id === upTo);
    const usable = (
      cutoff === -1 ? oldest : oldest.slice(0, cutoff + 1)
    ).flatMap((c) => {
      const type = providerTypeForTemplateId(c.templateId);
      return type !== null &&
        fits(type, c.templateId) &&
        PROVIDER_IS_ACTIVE[deriveStatus(c)]
        ? [{ id: c.id, type }]
        : [];
    });
    const aliases = new Set<string>();
    return orderByAlias(usable, harness).filter((c) => {
      const alias = aliasForProviderType(c.type);
      if (aliases.has(alias)) return false;
      aliases.add(alias);
      return true;
    });
  }

  async function preferredProviderId(): Promise<string | undefined> {
    const fromDefault = await deps
      .newAgentProvider?.()
      .catch((err: unknown) => {
        getLogger().warn(
          { err },
          "connections: the default for new agents could not be read; the harness's provider order marks the preferred provider",
        );
        return null;
      });
    /* UNIT_BOUNDARY_DESCRIPTION: a plain create boots on the default's harness, else the install's, and grants the default's provider only when the owner holds an active provider that harness runs on, and none without one; the marker follows the same steps, so it marks what that create grants. */
    const harness = fromDefault?.harness ?? deps.harnesses.default;
    const granted = await firstProviderPerAlias((type, templateId) =>
      harnessFits(deps.harnesses, harness, type, templateId),
    );
    const first = orderByAlias(granted, harness)[0]?.id;
    return first === undefined
      ? undefined
      : (fromDefault?.connectionId ?? first);
  }

  function toView(conn: Connection, preferredId?: string): ConnectionView {
    const template = deps.templates.get(conn.templateId);
    const accountLabel = accountLabelOf(conn);
    const keyCheck = keyCheckOf(conn);
    const check = credentialCheckOf(conn);
    const hosts = [
      ...new Set(
        conn.contributions.flatMap((c) =>
          c.kind === "egress-allow" ||
          c.kind === "egress-inject" ||
          c.kind === "egress-sign"
            ? [c.host]
            : [],
        ),
      ),
    ];
    const operatorApp =
      conn.auth.kind === "oauth" && template?.authKind === "oauth"
        ? operatorAppFor(template, conn.auth.host)
        : undefined;
    const presetAppSlug =
      conn.auth.kind === "oauth" &&
      operatorApp?.clientId !== undefined &&
      oauthClientIdFor(template, conn.auth) === operatorApp.clientId
        ? operatorApp.appSlug
        : undefined;
    const appSlug =
      conn.auth.kind === "oauth"
        ? (conn.auth.appSlug ?? presetAppSlug)
        : undefined;
    const oauthExtras =
      conn.auth.kind === "oauth" ||
      conn.auth.kind === "client-credentials" ||
      conn.auth.kind === "github-app"
        ? {
            ...(conn.auth.host ? { host: conn.auth.host } : {}),
            ...(appSlug ? { appSlug } : {}),
            ...(conn.auth.kind === "oauth" &&
            conn.auth.clientSecretRef &&
            !conn.parentId
              ? { hasClientSecret: true }
              : {}),
            ...(conn.auth.connectedAt
              ? {
                  connectedAt: new Date(
                    conn.auth.connectedAt * 1000,
                  ).toISOString(),
                }
              : {}),
            ...(conn.auth.kind === "github-app" && !conn.isParent
              ? githubAppScopeView(conn.auth)
              : {}),
            ...(conn.auth.kind === "oauth" &&
            !conn.isParent &&
            supportsGitHubUserTokenScope(conn.templateId)
              ? {
                  githubUserToken: conn.auth.githubUserTokenScope
                    ? { scope: conn.auth.githubUserTokenScope }
                    : {},
                }
              : {}),
          }
        : {};
    const provider = providerView(conn.templateId);
    const toolAccess = toolAccessView(conn, template);
    const host = connectionHostOf(conn);
    const retiredHost =
      template && host && isRetiredHost(template, host) ? host : undefined;
    return {
      id: conn.id,
      ownerId: conn.ownerId,
      templateId: conn.templateId,
      category: template?.category ?? "other",
      name: conn.name,
      status: retiredHost ? "disconnected" : deriveStatus(conn),
      ...(retiredHost ? { retiredHost } : {}),
      authKind: conn.auth.kind,
      contributions: conn.contributions,
      hosts,
      ...(accountLabel ? { accountLabel } : {}),
      ...(keyCheck ? { keyCheck } : {}),
      ...(check ? { check } : {}),
      ...oauthExtras,
      ...(conn.parentId ? { parentId: conn.parentId } : {}),
      ...(conn.isParent ? { isParent: true as const } : {}),
      ...((conn.auth.kind === "oauth" || conn.auth.kind === "github-app") &&
      conn.auth.fullAccess === true
        ? { fullAccess: true as const }
        : {}),
      ...(toolAccess ? { toolAccess } : {}),
      ...(provider
        ? { provider: { ...provider, preferred: conn.id === preferredId } }
        : {}),
    };
  }

  function toolAccessView(
    conn: Connection,
    template: ToolAccessTemplate | null | undefined,
  ): ConnectionToolAccess | null {
    if (!isMcpConnection(conn)) return null;
    return {
      mode: toolModeOf(conn, template),
      modes: toolModesOf(conn),
      defaultMode: template?.defaultToolMode ?? "allow-all",
      tools: conn.toolAccess?.tools ?? null,
      listedAt: conn.toolAccess?.listedAt ?? null,
      listError: conn.toolAccess?.listError ?? null,
      operations: toolOperationsOf(template).names,
    };
  }

  function assertToolModeOffered(
    conn: Pick<Connection, "name" | "auth" | "contributions">,
    mode: ToolMode,
  ): void {
    if (!toolModesOf(conn).includes(mode)) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `The connection "${conn.name}" does not offer the tool mode "${mode}".`,
      });
    }
  }

  /* UNIT_BOUNDARY_DESCRIPTION: writes a Connection's tool mode, one of the modes it offers. A mode that limits tool calls writes the Secret again first, so a Secret made before its Template declared tool access asks the gateway for request bodies. It clears the tool access of every grant of the Connection, so every Agent that holds it follows the mode again. */
  async function setToolMode(conn: Connection, mode: ToolMode): Promise<void> {
    const template = deps.templates.get(conn.templateId);
    assertToolModeOffered(conn, mode);
    const from = await deps.connectionLock(
      connectionRefreshLockKey(conn.id),
      async () => {
        const fresh = await deps.repo.get(conn.id, deps.ownerId);
        if (!fresh) return null;
        if (mode !== "allow-all") await restampConnectionSecret(fresh);
        await deps.repo.setToolMode(conn.id, mode, deps.ownerId);
        return toolModeOf(fresh, template);
      },
    );
    if (from === null) return;
    securityLog("info", "connection.access_update", {
      category: "credential",
      actor: deps.ownerId,
      actorKind: "user",
      target: conn.id,
      result: "success",
      detail: { templateId: conn.templateId, from, to: mode },
    });
  }

  /* UNIT_BOUNDARY_DESCRIPTION: reads the tool list of an MCP Connection once its credential works: at create, and again when a new credential replaces the old one, since read only refuses every tool the list does not name. The list is for the owner and for read only, not for the Connection to work, so a failure is stored on the Connection or logged, and never fails the create or the update. */
  async function readToolsAfterConnect(conn: Connection): Promise<void> {
    await toolList.read(conn).catch((err: unknown) => {
      securityLog("warn", "connection.tools_list", {
        category: "credential",
        actor: deps.ownerId,
        actorKind: "user",
        target: conn.id,
        result: "failure",
        reason: err instanceof Error ? err.message : "unknown",
        detail: { templateId: conn.templateId },
      });
    });
  }

  async function readToolsAfterCredentialWrite(id: string): Promise<void> {
    const fresh = await deps.repo.get(id, deps.ownerId).catch(() => null);
    if (fresh && !fresh.isParent) await readToolsAfterConnect(fresh);
  }

  async function familyClientCreds(): Promise<
    Map<string, { clientId: string; clientSecretRef?: SecretRef }>
  > {
    const out = new Map<
      string,
      { clientId: string; clientSecretRef?: SecretRef }
    >();
    const conns = await deps.repo.listByOwner(deps.ownerId);
    for (const conn of conns) {
      if (conn.auth.kind !== "oauth" || !conn.auth.clientId) continue;
      const t = deps.templates.get(conn.templateId);
      const family = t?.authKind === "oauth" ? t.credentialFamily : undefined;
      if (!family || out.has(family)) continue;
      out.set(family, {
        clientId: conn.auth.clientId,
        ...(conn.auth.clientSecretRef
          ? { clientSecretRef: conn.auth.clientSecretRef }
          : {}),
      });
    }
    return out;
  }

  async function applyFamilyCreds(
    template: ConnectionTemplate,
    input: ConnectionCreateInput,
  ): Promise<ConnectionCreateInput> {
    if (
      input.authKind !== "oauth" ||
      !inheritsFamily(template) ||
      input.clientId
    ) {
      return input;
    }
    const creds = (await familyClientCreds()).get(template.credentialFamily!);
    if (!creds) return input;
    const clientSecret =
      !input.clientSecret && creds.clientSecretRef
        ? await deps.secretStore.getField(creds.clientSecretRef)
        : input.clientSecret;
    return {
      ...input,
      clientId: creds.clientId,
      ...(clientSecret ? { clientSecret } : {}),
    };
  }

  async function fanOutToAgents(
    connectionId: string,
    agentIds: readonly string[],
    allOwnerConnectionIds: ReadonlySet<string>,
    failureEvent: string,
  ): Promise<void> {
    for (const agentId of agentIds) {
      try {
        await deps.connectionLock(agentGrantLockKey(agentId), async () => {
          const grantedConnections =
            await deps.repo.listConnectionsForAgent(agentId);
          await deps.fanOut.apply({
            agentId,
            ownerId: deps.ownerId,
            grantedConnections,
            allOwnerConnectionIds,
          });
        });
      } catch (err) {
        securityLog("warn", failureEvent, {
          category: "credential",
          actor: deps.ownerId,
          actorKind: "user",
          agentId,
          target: connectionId,
          result: "failure",
          reason: err instanceof Error ? err.message : "unknown",
        });
      }
    }
  }

  function withConfigInputs(
    conn: Connection,
    configInputs: Record<string, string>,
  ): Contribution[] {
    const template = deps.templates.get(conn.templateId);
    const specs =
      template?.authKind === "header" ? (template.configInputs ?? []) : [];
    if (specs.length === 0 || specs.some((s) => s.inputName === "region")) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          "This connection's settings cannot be changed in place. Reconnect it instead.",
      });
    }
    const envNames = new Set(specs.map((s) => s.envName));
    let pinned: Contribution[];
    try {
      pinned = configInputContributions(specs, configInputs);
    } catch (err) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: err instanceof Error ? err.message : "invalid settings",
      });
    }
    return [
      ...conn.contributions.filter(
        (c) => c.kind !== "env" || !envNames.has(c.name),
      ),
      ...pinned,
    ];
  }

  /* UNIT_BOUNDARY_DESCRIPTION: writes a Connection's Secret with the gateway's annotations for the contributions it injects. `conn` is the Connection the Secret belongs to, with the contributions written here. */
  async function putConnectionSecret(
    conn: Pick<Connection, "id" | "templateId" | "auth">,
    path: string,
    fields: Record<string, string>,
    contributions: Contribution[],
    derivedKey?: string,
  ): Promise<void> {
    await deps.secretStore.put(
      { storeId: deps.secretStore.storeId, path, field: "" },
      fields,
      {
        owner: deps.ownerId,
        purpose: `connection:${conn.templateId}`,
        extraLabels: {
          "agent-platform.ai/secret-type":
            derivedKey === undefined ? "connection" : "connection-derived",
          "agent-platform.ai/connection": conn.id,
          ...(derivedKey === undefined
            ? {}
            : { "agent-platform.ai/derived-key": derivedKey }),
        },
        extraAnnotations: connectionSecretAnnotations(
          contributions,
          checkBodyHostsOf({ auth: conn.auth, contributions }),
        ),
      },
    );
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the hosts whose requests the gateway sends to the check with their whole body: the MCP host of every MCP Connection with a Secret, whatever its tool mode, so a change of mode holds from the next request with no restart. */
  function checkBodyHostsOf(
    conn: Pick<Connection, "auth" | "contributions">,
  ): string[] {
    const server = mcpServerOf(conn);
    return server ? [server.injectHost] : [];
  }

  /* UNIT_BOUNDARY_DESCRIPTION: writes a Connection's Secret again with the annotations asked for today. A Secret written before every MCP Connection with a Secret asked for request bodies has no `checkBody`, so its gateway sends no body to the check, and a Connection in read only or needs approval would have every call refused. */
  async function restampConnectionSecret(conn: Connection): Promise<void> {
    const path = connectionSecretPath(conn.auth);
    if (!path) return;
    const fields = await deps.secretStore.get({
      storeId: deps.secretStore.storeId,
      path,
    });
    if (!fields) return;
    await putConnectionSecret(
      conn,
      path,
      fields,
      conn.isParent ? [] : conn.contributions,
    );
  }

  /* UNIT_BOUNDARY_DESCRIPTION: revokes a key the platform no longer wants, or — when the key store cannot be reached — records it for the sweep, so a failed create or rotation never leaves a live key nobody names. */
  /* UNIT_BOUNDARY_DESCRIPTION: revokes a key the ledger already holds, and drops its entry only once the revoke went through; a revoke that fails leaves the entry for the sweep, which is the record's whole point. */
  async function settleQueuedDamKey(keyId: string): Promise<void> {
    const damKey = deps.damKey;
    if (!damKey) return;
    try {
      await damKey.revoke(keyId);
    } catch (err) {
      securityLog("warn", "connection.dam_key_revoke_deferred", {
        category: "credential",
        actor: deps.ownerId,
        actorKind: "user",
        target: keyId,
        result: "failure",
        reason: err instanceof Error ? err.message : "unknown",
      });
      return;
    }
    await damKey.ledger.settle(keyId).catch(() => {});
  }

  /* UNIT_BOUNDARY_DESCRIPTION: a freshly minted key, written down before anything uses it. A ledger that cannot take the record means the key is revoked at once and the operation fails: nothing may exist that is live and unnamed by both a Connection and the ledger. */
  async function queueDamKey(
    keyId: string,
    connectionId: string,
  ): Promise<boolean> {
    const damKey = deps.damKey;
    if (!damKey) return false;
    try {
      await damKey.ledger.queue(keyId, connectionId);
      return true;
    } catch (err) {
      securityLog("warn", "connection.dam_key_queue_failed", {
        category: "credential",
        actor: deps.ownerId,
        actorKind: "user",
        target: connectionId,
        result: "failure",
        reason: err instanceof Error ? err.message : "unknown",
      });
      await damKey.revoke(keyId).catch((revokeErr: unknown) => {
        securityLog("warn", "connection.dam_key_orphaned", {
          category: "credential",
          actor: deps.ownerId,
          actorKind: "user",
          target: keyId,
          result: "failure",
          reason: revokeErr instanceof Error ? revokeErr.message : "unknown",
        });
      });
      return false;
    }
  }

  async function rotateHeaderValue(
    conn: Connection,
    auth: Extract<Connection["auth"], { kind: "header" }>,
    value: string,
  ): Promise<void> {
    await deps.secretStore.putFields(auth.valueRef, {
      value,
      ...buildConnectionSdsFields(conn.contributions, value),
    });
    await recordAccountLabel(conn, value, deps);
    emit({
      type: EventType.ConnectionCredentialChanged,
      connectionKey: conn.id,
      templateId: conn.templateId,
    });
    if (providerTypeForTemplateId(conn.templateId) !== null)
      await relistOnAgents(conn.id);
  }

  /* UNIT_BOUNDARY_DESCRIPTION: a model provider's new key takes effect once the gateway has synced its Secret, seconds later and with no restart, but an Agent's model catalog keeps the failed listing's reason until it lists again, which its own retry spaces minutes apart. Each Agent that holds the Connection is told to list now, and a push that fails is only logged: the key is written, and the retry still comes. */
  async function relistOnAgents(connectionId: string): Promise<void> {
    for (const agentId of await deps.repo.listAgentsForConnection(
      connectionId,
    )) {
      try {
        await deps.fanOut.relist(agentId, connectionId);
      } catch (err) {
        securityLog("warn", "connection.relist_failed", {
          category: "credential",
          actor: deps.ownerId,
          actorKind: "user",
          agentId,
          target: connectionId,
          result: "failure",
          reason: err instanceof Error ? err.message : "unknown",
        });
      }
    }
  }

  async function rotateClientSecret(
    conn: Connection,
    auth: Extract<Connection["auth"], { kind: "client-credentials" }>,
    clientSecret: string,
  ): Promise<void> {
    await mintUnderLock(
      conn,
      auth,
      {
        ...writerDeps(connectionRefreshLockKey(conn.id)),
        standDownOnKindChangeOnly: true,
      },
      async (fresh, freshAuth) => {
        const minted = await rejectIfInvalid(() =>
          mintClientCredentialsToken(deps.oauthEngine, {
            connectionRef: `connection:${conn.id}:${conn.templateId}`,
            auth: freshAuth,
            clientSecret,
          }),
        );
        await writeToken(
          deps.secretStore,
          fresh,
          freshAuth,
          minted.accessToken,
          {
            [freshAuth.clientSecretRef.field]: clientSecret,
          },
        );
        return renewedAuth(freshAuth, minted.expiresAt);
      },
    );
  }

  async function recordGitHubAppCheck(
    conn: Connection,
    minted: {
      auth: Extract<Connection["auth"], { kind: "github-app" }>;
      privateKeyPem: string;
      accessToken: string;
    },
  ): Promise<void> {
    const outcome = await describeGitHubAppToken(deps.githubAppEngine, {
      connectionRef: `connection:${conn.id}:${conn.templateId}`,
      ...minted,
    });
    await deps.repo.mergeInputs(conn.id, {
      [CREDENTIAL_CHECK_INPUT_KEY]: stampCheck(
        conn.templateId,
        conn.id,
        outcome,
      ),
    });
  }

  async function rotatePrivateKey(
    conn: Connection,
    auth: Extract<Connection["auth"], { kind: "github-app" }>,
    rawPrivateKey: string,
  ): Promise<void> {
    let rotated: Parameters<typeof recordGitHubAppCheck>[1] | undefined;
    await mintUnderLock(
      conn,
      auth,
      {
        ...writerDeps(gitHubAppMintLockKey(conn.id)),
        standDownOnKindChangeOnly: true,
      },
      async (fresh, freshAuth) => {
        const { privateKeyPem, minted } = await rejectIfInvalid(async () => {
          const pem = normalizePrivateKeyPem(rawPrivateKey);
          return {
            privateKeyPem: pem,
            minted: await mintGitHubAppToken(deps.githubAppEngine, {
              connectionRef: `connection:${conn.id}:${conn.templateId}`,
              auth: freshAuth,
              privateKeyPem: pem,
            }),
          };
        });
        await writeToken(
          deps.secretStore,
          fresh,
          freshAuth,
          minted.accessToken,
          {
            [freshAuth.privateKeyRef.field]: privateKeyPem,
          },
        );
        rotated = {
          auth: freshAuth,
          privateKeyPem,
          accessToken: minted.accessToken,
        };
        return renewedAuth(freshAuth, minted.expiresAt);
      },
    );
    if (rotated) await recordGitHubAppCheck(conn, rotated);
  }

  function refuseOnChild(conn: Connection): void {
    if (!conn.parentId) return;
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        conn.auth.kind === "github-app"
          ? "This connection mints its token with the private key of the GitHub App installation it was made from. Replace the key on the installation."
          : "This connection is renewed by the GitHub sign-in it was made from. Change the credential on the sign-in.",
    });
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: an installation's private key is proven before
   * it is stored, by minting a token for the whole installation that is
   * revoked again, since the installation injects nothing of its own. Every
   * connection made from it then mints a fresh token with the new key; one
   * that GitHub refuses keeps its current token until the refresh loop tries
   * again, so a rotation never costs the others their access.
   */
  async function rotateInstallationKey(
    conn: Connection,
    auth: Extract<Connection["auth"], { kind: "github-app" }>,
    rawPrivateKey: string,
  ): Promise<void> {
    const privateKeyPem = await rejectIfInvalid(async () =>
      normalizePrivateKeyPem(rawPrivateKey),
    );
    const connectionRef = `connection:${conn.id}:${conn.templateId}`;
    const minted = await rejectIfInvalid(() =>
      mintGitHubAppToken(deps.githubAppEngine, {
        connectionRef,
        auth,
        privateKeyPem,
      }),
    );
    let check: CredentialCheck;
    try {
      check = stampCheck(
        conn.templateId,
        conn.id,
        await describeGitHubAppToken(deps.githubAppEngine, {
          connectionRef,
          auth,
          privateKeyPem,
          accessToken: minted.accessToken,
        }),
      );
    } finally {
      await deps.githubAppEngine.revokeInstallationToken({
        apiBaseUrl: auth.apiBaseUrl,
        accessToken: minted.accessToken,
      });
    }
    await deps.connectionLock(gitHubAppMintLockKey(conn.id), async () => {
      await deps.secretStore.putFields(auth.privateKeyRef, {
        [auth.privateKeyRef.field]: privateKeyPem,
      });
      const fresh = await deps.repo.getById(conn.id);
      if (fresh?.auth.kind === "github-app") {
        await deps.repo.updateAuth(
          conn.id,
          withoutRefreshFailureMarker(fresh.auth),
        );
      }
    });
    await deps.repo.mergeInputs(conn.id, {
      [CREDENTIAL_CHECK_INPUT_KEY]: check,
    });
    await mintUnderLock(
      conn,
      auth,
      {
        ...writerDeps(gitHubAppMintLockKey(conn.id)),
        standDownOnKindChangeOnly: true,
      },
      async (fresh, freshAuth) => {
        const { due, derived } = await mintAppGrantTokens(
          deps,
          fresh,
          freshAuth,
          privateKeyPem,
          { actor: deps.ownerId, actorKind: "user" },
        );
        return {
          ...freshAuth,
          derived,
          ...(due !== undefined ? { expiresAt: due } : {}),
        };
      },
    );
    for (const child of await deps.repo.listChildren(conn.id)) {
      if (child.auth.kind !== "github-app") continue;
      try {
        await mintUnderLock(
          child,
          child.auth,
          {
            ...writerDeps(gitHubAppMintLockKey(child.id)),
            standDownOnKindChangeOnly: true,
          },
          async (fresh, freshAuth) => {
            const token = await mintGitHubAppToken(deps.githubAppEngine, {
              connectionRef: `connection:${child.id}:${child.templateId}`,
              auth: freshAuth,
              privateKeyPem,
            });
            await writeToken(
              deps.secretStore,
              fresh,
              freshAuth,
              token.accessToken,
            );
            return renewedAuth(freshAuth, token.expiresAt);
          },
        );
      } catch (err) {
        securityLog("warn", "connection.child_token_failed", {
          category: "credential",
          actor: deps.ownerId,
          actorKind: "user",
          target: child.id,
          result: "failure",
          detail: {
            parentId: conn.id,
            error: err instanceof Error ? err.message : String(err),
          },
        });
      }
    }
  }

  async function retireSharedToken(conn: Connection): Promise<void> {
    if (conn.auth.kind !== "oauth" && conn.auth.kind !== "github-app") return;
    const ref = conn.auth.accessTokenRef;
    await deps.secretStore.putFields(ref, {
      [ref.field]: "",
      ...buildConnectionSdsFields(
        conn.contributions,
        CONNECTION_TOKEN_PLACEHOLDER,
      ),
    });
  }

  async function rotateOAuthClientSecret(
    conn: Connection,
    auth: Extract<Connection["auth"], { kind: "oauth" }>,
    clientSecret: string,
  ): Promise<void> {
    if (!auth.clientSecretRef) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          "This connection uses the OAuth client secret configured for the whole deployment. Rotate it there; it can't be replaced per connection.",
      });
    }
    await deps.secretStore.putFields(auth.clientSecretRef, {
      [auth.clientSecretRef.field]: clientSecret,
    });

    try {
      await deps.connectionLock(connectionRefreshLockKey(conn.id), async () => {
        const fresh = await deps.repo.get(conn.id, deps.ownerId);
        if (!fresh || fresh.auth.kind !== "oauth") return;
        const next = await refreshOAuthAccessToken({
          conn: fresh,
          auth: fresh.auth,
          engine: deps.oauthEngine,
          githubAppEngine: deps.githubAppEngine,
          templates: deps.templates,
          secretStore: deps.secretStore,
          children: deps.repo,
        });
        await deps.repo.updateAuth(conn.id, {
          ...withoutParentScope(fresh, withoutRefreshFailureMarker(fresh.auth)),
          expiresAt: next.expiresAt,
          ...(next.derived ? { derived: next.derived } : {}),
        });
      });
    } catch (err) {
      securityLog("warn", "connection.client_secret_revive_failed", {
        category: "credential",
        actor: deps.ownerId,
        actorKind: "user",
        target: conn.id,
        result: "failure",
        reason: reviveFailureReason(err),
        detail: { templateId: conn.templateId, authKind: conn.auth.kind },
      });
    }
  }

  async function requireGitHubAppConnection(id: string): Promise<{
    conn: Connection;
    auth: Extract<Connection["auth"], { kind: "github-app" }>;
  }> {
    const conn = await deps.repo.get(id, deps.ownerId);
    if (!conn) throw new TRPCError({ code: "NOT_FOUND" });
    if (conn.auth.kind !== "github-app") {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "This connection is not a GitHub App installation.",
      });
    }
    return { conn, auth: conn.auth };
  }

  async function requireGitHubUserTokenConnection(id: string): Promise<{
    conn: Connection;
    auth: OAuthAuth;
  }> {
    const conn = await deps.repo.get(id, deps.ownerId);
    if (!conn) throw new TRPCError({ code: "NOT_FOUND" });
    if (
      conn.auth.kind !== "oauth" ||
      !supportsGitHubUserTokenScope(conn.templateId)
    ) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "This connection is not a GitHub sign-in.",
      });
    }
    return { conn, auth: conn.auth };
  }

  async function userInstallationsReadOf(connectionId: string) {
    const { conn } = await requireGitHubUserTokenConnection(connectionId);
    const source = conn.parentId ? await parentOf(conn) : conn;
    if (source.auth.kind !== "oauth") {
      throw new TRPCError({ code: "PRECONDITION_FAILED" });
    }
    return {
      id: `connection:${source.id}:${source.templateId}`,
      apiBaseUrl: gitHubUserTokenApiBase(source.auth.host),
      accessToken: await readGitHubUserToken(source.auth),
    };
  }

  async function readGitHubUserToken(auth: OAuthAuth): Promise<string> {
    const token = await deps.secretStore.getField(auth.accessTokenRef);
    if (!token) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message:
          "This connection has not signed in to GitHub yet. Authorize it first.",
      });
    }
    return token;
  }

  async function readPrivateKey(
    auth: Extract<Connection["auth"], { kind: "github-app" }>,
  ): Promise<string> {
    const pem = await deps.secretStore.getField(auth.privateKeyRef);
    if (!pem) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "This connection's private key is missing.",
      });
    }
    return pem;
  }

  function rememberShareName(conn: Connection, name: string): void {
    void deps.repo
      .mergeInputs(conn.id, { [SHARE_NAME_INPUT_KEY]: name })
      .catch((err: unknown) => {
        process.stderr.write(
          `[connections] could not remember the shared knowledge base name for ${conn.id}: ${err}\n`,
        );
      });
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: re-pointing writes to two stores that cannot
   * share a transaction — the connection row and the credential store — so the
   * lock buys serialization against a concurrent re-point, not atomicity. The
   * header name is written first deliberately: a failure after it leaves the
   * row pointing at the live share with a stale secret, which reads as expired
   * and is cured by pasting the link again, whereas the reverse order would
   * strand the row on a retired share id that no longer resolves to a name.
   * Returns false when the row disappeared under the lock, leaving the caller
   * to create one rather than hand back an id that no longer exists.
   */
  async function repointSharedKb(
    conn: Connection,
    share: { shareId: string; secret: string },
    remembered: Record<string, string>,
  ): Promise<boolean> {
    const headerName = tokenHeaderName(share.shareId);
    const repointed = await deps.connectionLock(
      connectionRefreshLockKey(conn.id),
      async () => {
        const fresh = await deps.repo.get(conn.id, deps.ownerId);
        if (!fresh) return false;
        if (fresh.auth.kind !== "header") {
          throw new TRPCError({
            code: "CONFLICT",
            message:
              "This knowledge base is already connected through a connection that cannot be re-pointed. Remove it and connect the link again.",
          });
        }
        if (fresh.auth.headerName !== headerName) {
          await deps.repo.updateAuth(fresh.id, { ...fresh.auth, headerName });
        }
        await rotateHeaderValue(fresh, fresh.auth, share.secret);
        await deps.repo.mergeInputs(fresh.id, remembered);
        return true;
      },
    );
    if (!repointed) return false;
    await readToolsAfterCredentialWrite(conn.id);
    securityLog("info", "connection.update", {
      category: "credential",
      actor: deps.ownerId,
      actorKind: "user",
      target: conn.id,
      result: "success",
      detail: {
        templateId: conn.templateId,
        authKind: "header",
        repointed: true,
      },
    });
    return true;
  }

  async function assertS3KeysAccepted(
    keys: Sigv4KeyPair,
    target: { endpoint: string; region: string; bucket?: string },
    connectionId: string,
  ): Promise<void> {
    const bucket = target.bucket?.trim();
    const outcome = await deps.s3CredentialProbe.probe({
      endpoint: target.endpoint,
      region: target.region,
      ...(bucket ? { bucket } : {}),
      ...keys,
    });
    if (outcome.ok) return;
    securityLog("warn", "connection.s3_probe_failed", {
      category: "credential",
      actor: deps.ownerId,
      actorKind: "user",
      target: connectionId,
      result: "failure",
      reason: outcome.reason,
      detail: { probe: outcome.detail },
    });
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: s3ProbeFailureMessage(outcome.reason, outcome.detail, bucket),
    });
  }

  function recordProviderKeyOutcome(
    outcome: ProviderKeyProbeOutcome,
    templateId: string,
    connectionId: string,
  ): ProviderKeyCheck | null {
    const checkedAt = new Date().toISOString();
    if (outcome.ok) {
      if (outcome.unchecked) return null;
      return {
        result: "ok",
        ...(outcome.account ? { account: outcome.account } : {}),
        checkedAt,
      };
    }
    securityLog("warn", "connection.provider_key_probe_failed", {
      category: "credential",
      actor: deps.ownerId,
      actorKind: "user",
      target: connectionId,
      result: "failure",
      reason: outcome.reason,
      detail: { templateId, probe: outcome.detail },
    });
    return { result: outcome.reason, detail: outcome.detail, checkedAt };
  }

  async function assertProviderKeyAccepted(
    templateId: string,
    key: string,
    connectionId: string,
    contributions: readonly Contribution[],
  ): Promise<ProviderKeyCheck | null> {
    const check = recordProviderKeyOutcome(
      await deps.providerKeyProbe.probe(
        templateId,
        key,
        providerKeyTargetOf(contributions),
      ),
      templateId,
      connectionId,
    );
    if (check?.result !== "refused") return check;
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        `The provider refused this key (${check.detail}). Check that it is complete and still valid.` +
        (templateId === "ibm-litellm"
          ? ` There are two ETE LiteLLM instances, and only keys from https://${IBM_LITELLM_HOST}/ui?page=api-keys work with ${deps.brandName}.`
          : ""),
    });
  }

  async function probeStoredProviderKey(
    conn: Connection,
    valueRef: SecretRef,
  ): Promise<ProviderKeyProbeOutcome> {
    let key: string | null;
    try {
      key = await deps.secretStore.getField(valueRef);
    } catch (err) {
      return {
        ok: false,
        reason: "unverified",
        detail: `the stored key could not be read: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
    if (!key)
      return { ok: false, reason: "refused", detail: "no key is stored" };
    return deps.providerKeyProbe.probe(
      conn.templateId,
      key,
      providerKeyTargetOf(conn.contributions),
    );
  }

  async function recheckProviderKey(
    conn: Connection,
  ): Promise<ProviderKeyCheck | null> {
    if (conn.auth.kind !== "header") return null;
    const check = recordProviderKeyOutcome(
      await probeStoredProviderKey(conn, conn.auth.valueRef),
      conn.templateId,
      conn.id,
    );
    if (check) {
      await deps.repo.mergeInputs(conn.id, { [KEY_CHECK_INPUT_KEY]: check });
    }
    return check;
  }

  async function storedUpstreamCa(
    conn: Connection,
    auth: Extract<Connection["auth"], { kind: "header" }>,
  ): Promise<string | undefined> {
    if (
      !conn.contributions.some(
        (c) => c.kind === "egress-inject" && c.upstreamCa,
      )
    ) {
      return undefined;
    }
    const stored = await deps.secretStore.get(auth.valueRef);
    return stored?.[UPSTREAM_CA_SECRET_FIELD];
  }

  async function checkHeaderCredential(
    templateId: string,
    value: string,
    connectionId: string,
    contributions: readonly Contribution[],
    caPem: string | undefined,
  ): Promise<CredentialCheck | null> {
    const template = deps.templates.get(templateId);
    if (template?.authKind !== "header" || !template.credentialCheck) {
      return null;
    }
    const outcome = await deps.credentialProbe.probe(
      template.credentialCheck,
      credentialProbeTarget(template.credentialCheck, contributions, caPem),
      value,
    );
    return stampCheck(templateId, connectionId, outcome);
  }

  function stampCheck(
    templateId: string,
    connectionId: string,
    outcome: CredentialProbeOutcome,
  ): CredentialCheck {
    const check: CredentialCheck = {
      ...outcome,
      at: new Date().toISOString(),
    };
    if (check.status !== "passed") {
      securityLog("warn", "connection.credential_check_not_passed", {
        category: "credential",
        actor: deps.ownerId,
        actorKind: "user",
        target: connectionId,
        result: "failure",
        reason: check.status,
        detail: { templateId, check: check.reason },
      });
    }
    return check;
  }

  function holdUnlessPassed(
    check: CredentialCheck | null,
    policy: CredentialCheckPolicy | undefined,
  ): void {
    if (
      policy?.holdUnlessPassed &&
      check &&
      (check.status !== "passed" || credentialExpiresSoon(check))
    ) {
      throw new CredentialCheckNotPassed(check);
    }
  }

  async function rotateSigv4Keys(
    conn: Connection,
    auth: Extract<Connection["auth"], { kind: "sigv4" }>,
    rawKeys: Sigv4KeyPair,
  ): Promise<void> {
    const keys = await rejectIfInvalid(async () => sigv4KeyPair(rawKeys));
    const signing = signingTargetOf(conn.contributions);
    if (!signing) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: `connection ${conn.id} has no signing target`,
      });
    }
    const bucket = rememberedInput(conn, "bucket");
    await assertS3KeysAccepted(
      keys,
      {
        endpoint: s3EndpointOrigin(signing),
        region: auth.region,
        ...(bucket ? { bucket } : {}),
      },
      conn.id,
    );
    await deps.secretStore.putFields(auth.accessKeyIdRef, {
      [auth.accessKeyIdRef.field]: keys.accessKeyId,
      [auth.secretAccessKeyRef.field]: keys.secretAccessKey,
      [auth.credentialsFileRef.field]: awsCredentialsFile(keys),
    });
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the channels of a Slack workspace the Connection's owner can pick a limit from, read with the Connection's own user token. A failure is a fixed reason, never Slack's answer or the token. */
  async function slackChannelsOf(
    conn: Connection,
  ): Promise<SlackChannelChoices> {
    const template = deps.templates.get(conn.templateId);
    if (!template?.toolAccess?.channelReads || conn.auth.kind !== "oauth") {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `The connection "${conn.name}" lists no Slack channels: only a Slack Account does, because only it reads channels as its owner.`,
      });
    }
    const token = await oauthAccessToken({
      conn,
      auth: conn.auth,
      repo: deps.repo,
      secretStore: deps.secretStore,
      connectionLock: deps.connectionLock,
      lockKey: connectionRefreshLockKey(conn.id),
      engine: deps.oauthEngine,
      githubAppEngine: deps.githubAppEngine,
      templates: deps.templates,
      children: deps.repo,
    });
    if (!token) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: `The connection "${conn.name}" has no token yet. Connect it to Slack first.`,
      });
    }
    const outcome = await deps.slackChannelLister.list(token);
    securityLog(
      outcome.ok ? "info" : "warn",
      "connection.slack_channels_list",
      {
        category: "credential",
        actor: deps.ownerId,
        actorKind: "user",
        target: conn.id,
        result: outcome.ok ? "success" : "failure",
        ...(outcome.ok ? {} : { reason: outcome.reason }),
        detail: {
          templateId: conn.templateId,
          ...(outcome.ok ? { channels: outcome.channels.length } : {}),
        },
      },
    );
    if (!outcome.ok) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: `Slack answered "${outcome.reason}" for the channel list.`,
      });
    }
    return {
      channels: [...outcome.channels],
      ...(outcome.truncated ? { truncated: true as const } : {}),
    };
  }

  async function rejectIfInvalid<T>(mint: () => Promise<T>): Promise<T> {
    try {
      return await mint();
    } catch (err) {
      const rejection = tokenRejectionOf(err);
      if (rejection) {
        process.stderr.write(
          `[connections] credential rejected: ${stripControlChars((err as Error).message)}\n`,
        );
      }
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          rejection?.userMessage ??
          (rejection
            ? `The provider rejected the credential (${reviveFailureReason(err)}).`
            : err instanceof Error
              ? err.message
              : "The credential was rejected."),
      });
    }
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the tool access a new grant of each Connection stores. A Connection whose requests the gateway reads starts safe; any other Connection stores none. */
  function startingAccessFor(
    connections: readonly Connection[],
  ): Map<string, GrantToolAccess> {
    return new Map(
      connections
        .filter((conn) => mcpServerOf(conn) !== null)
        .map((conn) => [
          conn.id,
          startingAccessOf(conn, deps.templates.get(conn.templateId)),
        ]),
    );
  }

  /* UNIT_BOUNDARY_DESCRIPTION: writes the Secret of a Connection again, under its refresh lock, before a grant of it limits tool calls, so a Secret written before every MCP Connection asked for request bodies asks for them, and the gate does not refuse every call of the Agent. */
  async function restampBeforeLimiting(connectionId: string): Promise<void> {
    await deps.connectionLock(
      connectionRefreshLockKey(connectionId),
      async () => {
        const fresh = await deps.repo.get(connectionId, deps.ownerId);
        if (fresh) await restampConnectionSecret(fresh);
      },
    );
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the tool access each new grant of an Agent stores. A sub-agent copies what its parent's grant of that Connection stores, nothing included, so a sub-agent, which often cannot ask a person, is held to its parent's rules. A grant bounded by what an Agent holds copies that Agent's access the same way. A Connection the parent does not hold, and every grant of an Agent with no parent, takes the starting access. A parent's channel limit is not copied: a Connection held with one is only the owner's to grant, signed in. */
  async function initialAccessFor(
    owned: readonly Connection[],
    agentId: string,
    boundaryGrants: readonly HeldGrant[] | null,
  ): Promise<Map<string, GrantToolAccess | null>> {
    const initial = new Map<string, GrantToolAccess | null>(
      startingAccessFor(owned.filter(isGrantable)),
    );
    if (boundaryGrants !== null) {
      for (const grant of boundaryGrants)
        initial.set(grant.connectionId, grant.toolAccess);
      return initial;
    }
    const parentAgentId = await deps.parentOf(agentId);
    if (parentAgentId === null) return initial;
    for (const grant of await deps.repo.listAgentGrants(parentAgentId))
      initial.set(grant.connectionId, grant.toolAccess);
    return initial;
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the refusal of a grant, logged with who really acted, and worded so the caller reads what the boundary Agent lacks and who can grant it instead. */
  function escalationRefused(input: {
    agentId: string;
    boundary: string | null;
    refusal: GrantEscalation;
    name: string;
  }): TRPCError {
    const { refusal, name, boundary } = input;
    securityLog("warn", "connection.escalation_refused", {
      category: "authz-list",
      actor: deps.grantCheck.principal.id,
      actorKind: deps.grantCheck.principal.kind,
      agentId: input.agentId,
      decision: "deny",
      result: "failure",
      reason: refusal.reason,
      target: refusal.connectionId,
      detail: {
        surface: "connection.grants_set",
        ...(boundary !== null ? { boundary } : {}),
      },
    });
    return new TRPCError({
      code: "FORBIDDEN",
      message: `An agent grants only a connection it holds. ${boundary} does not hold "${name}"; only the owner, signed in, grants it.`,
    });
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the one rule for a Slack Connection: only a person signed in gives one, to any Agent, whatever key the caller acts with. The platform cannot tell a key in a person's hands from the same key inside an Agent, and any text an Agent reads may steer it, so a channel limit holds only if no Agent can give the Slack Account again without it. An Agent is never read as signed in, as the grant boundary reads it. The refusal is logged with who really acted. */
  function refuseSlackUnlessSignedIn(
    agentId: string | null,
    granted: readonly Connection[],
  ): void {
    if (deps.signedIn && deps.grantCheck.principal.kind === "user") return;
    const slack = granted.find(isSlackConnection);
    if (slack === undefined) return;
    securityLog("warn", "connection.slack_grant_refused", {
      category: "authz-list",
      actor: deps.grantCheck.principal.id,
      actorKind: deps.grantCheck.principal.kind,
      agentId,
      decision: "deny",
      result: "failure",
      reason: "not-signed-in",
      target: slack.id,
      detail: { surface: "connection.grants_set" },
    });
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `Only a person signed in gives a Slack connection, "${slack.name}" included.`,
    });
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the one place a set of grants is held to what its granting principal holds, under the grant lock, for every caller. When an Agent's grants bound the set, each new grant must be a Connection that Agent holds now, written with that Agent's scope and tool access, read here and not taken from the caller; the platform's Connection is written with the target's own scope. A set prepared for a scope the boundary Agent no longer has is stale. Nothing here refuses taking a Connection back: that only narrows what the Agent reaches. It answers the reach check of the boundary Agent's network rules, which decides the hosts each new grant brings, or null when nothing bounds the set. */
  async function checkEscalation(input: {
    agentId: string;
    boundary: string | null;
    toGrant: readonly string[];
    ownerById: ReadonlyMap<string, Connection>;
    scopes: ReadonlyMap<string, GrantScope>;
    starting: Map<string, GrantToolAccess | null>;
    stale: () => TRPCError;
  }): Promise<((allow: HostAllow) => boolean) | null> {
    const refused = (refusal: GrantEscalation) =>
      escalationRefused({
        agentId: input.agentId,
        boundary: input.boundary,
        refusal,
        name:
          input.ownerById.get(refusal.connectionId)?.name ??
          refusal.connectionId,
      });
    if (input.boundary === null) return null;
    const holds = new Map(
      (await deps.repo.listAgentGrants(input.boundary)).map((g) => [
        g.connectionId,
        g,
      ]),
    );
    const refusal = grantEscalation(input.toGrant, holds);
    if (refusal !== null) throw refused(refusal);
    for (const id of input.toGrant) {
      const held = holds.get(id)!;
      const conn = input.ownerById.get(id);
      const scope =
        conn !== undefined && isDamConnection(conn.templateId)
          ? PLATFORM_OWN_SCOPE
          : held.scope;
      const prepared = input.scopes.get(id) ?? null;
      if (scope === null ? prepared !== null : !sameScope(scope, prepared))
        throw input.stale();
      input.starting.set(id, held.toolAccess);
    }
    return input.toGrant.length > 0
      ? deps.grantCheck.reaches(input.boundary)
      : null;
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the one check of every write that makes an Agent act as its owner on this install: refused while the Agent has Agent Editors, since each of them could then act as the owner too. The caller holds the Agent's grant lock, under which naming an editor is checked against the same grants, so the two writes never pass each other. */
  async function refuseAsOwnerWhileShared(
    agentId: string,
    connectionId: string,
  ): Promise<void> {
    if (!(await deps.agentHasEditors(agentId))) return;
    securityLog("warn", "connection.as_owner_refused", {
      category: "authz-list",
      actor: deps.grantCheck.principal.id,
      actorKind: deps.grantCheck.principal.kind,
      agentId,
      target: connectionId,
      decision: "deny",
      result: "failure",
      reason: "agent-has-editors",
    });
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: SHARED_NOT_AS_OWNER,
    });
  }

  /* UNIT_BOUNDARY_DESCRIPTION: writes one set of an Agent's grants under the caller's `agent:connections:<agentId>` lock, and answers the Connections it granted. It is the part of `applyGrants` that must not take a lock of its own, so a caller that already holds that lock, such as `setGrantChannels`, writes through it rather than nesting. */
  async function writeGrantSet(input: {
    agentId: string;
    desiredFrom: (current: string[]) => string[];
    scopes: ReadonlyMap<string, GrantScope>;
    asOwner: ReadonlySet<string> | undefined;
    issued: ReadonlyMap<string, string>;
    touched: Set<string>;
    starting: Map<string, GrantToolAccess | null>;
    channels: ReadonlyMap<string, readonly string[]> | undefined;
    boundary: string | null;
    project: boolean;
  }): Promise<string[]> {
    const staleSet = () =>
      new TRPCError({
        code: "CONFLICT",
        message:
          "The Agent's Connections changed while its grants were written. Nothing was changed. Try again.",
      });
    const current = await deps.repo.listAgentGrants(input.agentId);
    const ownerRows = await deps.repo.listByOwner(deps.ownerId);
    const ownerById = new Map(ownerRows.map((c) => [c.id, c]));
    const scopedGrants = new Set(
      current.filter((g) => g.derivedKey !== null).map((g) => g.connectionId),
    );
    const deduped = Array.from(
      new Set(input.desiredFrom(current.map((c) => c.connectionId))),
    );
    for (const id of deduped) {
      if (!ownerById.has(id)) {
        securityLog("warn", "authz.owner_mismatch", {
          category: "authz",
          actor: deps.ownerId,
          actorKind: "user",
          agentId: input.agentId,
          decision: "deny",
          reason: "connection-not-owned",
          target: id,
          detail: { surface: "connection.grants_set" },
        });
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "connection not owned by caller",
        });
      }
    }
    const currentIds = new Set(current.map((c) => c.connectionId));
    const desiredIds = new Set(deduped);
    const toGrant = deduped.filter((id) => !currentIds.has(id));
    refuseSlackUnlessSignedIn(
      input.agentId,
      toGrant.map((id) => ownerById.get(id)!),
    );
    const toRevoke = current
      .map((c) => c.connectionId)
      .filter((id) => !desiredIds.has(id));
    const reaches = await checkEscalation({
      agentId: input.agentId,
      boundary: input.boundary,
      toGrant,
      ownerById,
      scopes: input.scopes,
      starting: input.starting,
      stale: staleSet,
    });
    for (const id of toGrant) {
      assertGrantable(ownerById.get(id)!);
      if (input.starting.has(id)) continue;
      input.starting.set(
        id,
        startingAccessFor([ownerById.get(id)!]).get(id) ?? null,
      );
    }
    const needsKey = (id: string): boolean => {
      const conn = ownerById.get(id);
      if (conn === undefined) return false;
      if (isGitHubParent(conn) || input.scopes.has(id)) return true;
      return (
        isDamConnection(conn.templateId) && input.asOwner?.has(id) !== true
      );
    };
    if (toGrant.some((id) => !input.issued.has(id) && needsKey(id)))
      throw staleSet();
    const rescope = current.some((held) => {
      const scope = input.scopes?.get(held.connectionId);
      if (!scope || !desiredIds.has(held.connectionId)) return false;
      if (sameScope(scope, held.scope)) return false;
      return !input.issued.has(held.connectionId);
    });
    if (rescope) throw staleSet();

    const grantedConnections = deduped
      .map((id) => ownerById.get(id))
      .filter((c): c is Connection => c !== undefined);
    assertNoUnaddressableRival(
      grantedConnections.filter((c) => !currentIds.has(c.id)),
      grantedConnections,
    );

    const rescopes = current.flatMap((held) => {
      const scope = input.scopes?.get(held.connectionId);
      const derivedKey = input.issued.get(held.connectionId);
      if (!scope || !derivedKey || !desiredIds.has(held.connectionId))
        return [];
      if (sameScope(scope, held.scope)) return [];
      return [{ held, scope, derivedKey }];
    });
    if (input.boundary !== null && rescopes.length > 0) throw staleSet();
    for (const id of toGrant)
      if (
        isDamConnection(ownerById.get(id)!.templateId) &&
        !input.issued.has(id)
      )
        await refuseAsOwnerWhileShared(input.agentId, id);
    const given = new Set(toGrant);
    const fanOutInput = {
      agentId: input.agentId,
      ownerId: deps.ownerId,
      grantedConnections,
      allOwnerConnectionIds: new Set(ownerRows.map((c) => c.id)),
      ...(reaches
        ? {
            grant: {
              by: deps.grantCheck.principal.id,
              keepOut: (
                connectionId: string,
                allow: Parameters<typeof reaches>[0],
              ) => given.has(connectionId) && !reaches(allow),
            },
          }
        : {}),
    };
    let written = false;
    try {
      await deps.repo.grantSet(input.agentId, {
        grants: toGrant.map((id) => {
          const scope = input.scopes.get(id);
          const derivedKey = input.issued.get(id);
          return {
            connectionId: id,
            toolAccess: input.starting.get(id) ?? null,
            channels:
              input.boundary === null
                ? (input.channels?.get(id) ?? null)
                : null,
            ...(derivedKey
              ? { own: { scope: scope ?? null, derivedKey } }
              : {}),
          };
        }),
        rescopes: rescopes.map(({ held, scope, derivedKey }) => ({
          connectionId: held.connectionId,
          scope,
          derivedKey,
        })),
      });
      written = true;
      if (input.project) await deps.fanOut.project(fanOutInput);
    } catch (err) {
      if (written && input.project) {
        for (const { held } of rescopes)
          await deps.repo
            .setGrantScope(
              held.connectionId,
              input.agentId,
              held.scope,
              held.derivedKey,
            )
            .catch(() => {});
        const restored = await deps.fanOut
          .project({
            ...fanOutInput,
            grantedConnections: current.flatMap((grant) => {
              const conn = ownerRows.find((c) => c.id === grant.connectionId);
              return conn ? [conn] : [];
            }),
          })
          .then(() => true)
          .catch(() => false);
        if (restored)
          for (const id of toGrant) await deps.repo.revoke(id, input.agentId);
      }
      throw err;
    }

    for (const id of toRevoke) {
      if (scopedGrants.has(id)) input.touched.add(id);
      await deps.repo.revoke(id, input.agentId);
    }

    if (toGrant.length > 0 || toRevoke.length > 0) {
      securityLog("info", "connection.grants_set", {
        category: "authz-list",
        actor: deps.grantCheck.principal.id,
        actorKind: deps.grantCheck.principal.kind,
        agentId: input.agentId,
        result: "success",
        detail: {
          granted: toGrant,
          revoked: toRevoke,
          ...(input.boundary !== null ? { boundary: input.boundary } : {}),
        },
      });
    }

    if (input.project) await deps.fanOut.publish(input.agentId);
    return toGrant;
  }

  /* UNIT_BOUNDARY_DESCRIPTION: writes the set of Connections an Agent holds. A grant of the platform Connection that the set adds is held with the Agent's own scope, so the Agent calls the platform as itself, unless the caller names it in `asOwner`: only the platform's own provisioning of the assistant's Agent passes that, and it is ignored for an Agent that took its connections from another, so owner access never passes to a child. A plain grant therefore never gives an Agent its owner's access to the platform; the owner gives that, signed in, by clearing the grant's scope, which a child's grant refuses. A new grant may be written with a Slack channel limit, from `channels`. A grant the Agent already holds keeps what it has. Only a person signed in grants a Slack Connection, checked under the Agent's grant lock, `agent:connections:<agentId>`, where the set is written; taking any grant back is never refused. A revoked grant's row goes only after the gateway's reach is projected without it, so the grant's tool access holds the requests the gateway still carries its credential for. */
  async function applyGrants(
    agentId: string,
    desiredFrom: (current: string[]) => string[],
    opts: {
      scopes?: ReadonlyMap<string, GrantScope>;
      asOwner?: ReadonlySet<string>;
      channels?: ReadonlyMap<string, readonly string[]>;
      forNewAgent?: boolean;
    } = {},
  ): Promise<void> {
    const forNewAgent = opts.forNewAgent === true;
    if (!forNewAgent && !(await deps.isOwnedAgent(agentId))) {
      securityLog("warn", "authz.owner_mismatch", {
        category: "authz",
        actor: deps.ownerId,
        actorKind: "user",
        agentId,
        decision: "deny",
        reason: "agent-not-owned",
        detail: { surface: "connection.grants_set" },
      });
      throw new TRPCError({ code: "NOT_FOUND", message: "agent not found" });
    }
    const owned = await deps.repo.listByOwner(deps.ownerId);
    const ownedById = new Map(owned.map((c) => [c.id, c]));

    const beforeGrants = await deps.repo.listAgentGrants(agentId);
    const before = new Set(beforeGrants.map((g) => g.connectionId));
    const desired = new Set(desiredFrom([...before]));
    const boundary = await grantBoundary(
      deps.grantCheck,
      deps.signedIn,
      agentId,
    );
    const boundaryGrants =
      boundary === null ? null : await deps.repo.listAgentGrants(boundary);
    const scopes = new Map<string, GrantScope>();
    if (boundaryGrants === null)
      for (const [id, scope] of opts.scopes ?? []) scopes.set(id, scope);
    else {
      /* UNIT_BOUNDARY_DESCRIPTION: a grant the boundary Agent does not hold is refused here already, before any credential is issued for it. This read is only the early answer: the set is checked again under the grant lock, where it is written. */
      const refusal = grantEscalation(
        [...desired].filter((id) => !before.has(id) && ownedById.has(id)),
        new Map(boundaryGrants.map((g) => [g.connectionId, g])),
      );
      if (refusal !== null)
        throw escalationRefused({
          agentId,
          boundary,
          refusal,
          name:
            ownedById.get(refusal.connectionId)?.name ?? refusal.connectionId,
        });
      for (const [id, scope] of await scopesForChild(boundaryGrants))
        if (!before.has(id)) scopes.set(id, scope);
    }
    const asOwner =
      opts.asOwner &&
      boundary === null &&
      (await deps.parentOf(agentId)) === null
        ? opts.asOwner
        : undefined;
    for (const id of desired) {
      if (before.has(id) || scopes.has(id) || asOwner?.has(id)) continue;
      const conn = ownedById.get(id);
      if (conn && isDamConnection(conn.templateId))
        scopes.set(id, PLATFORM_OWN_SCOPE);
    }
    const issued = new Map<string, string>();
    const touched = new Set<string>();
    const starting = await initialAccessFor(owned, agentId, boundaryGrants);
    const restamped = new Set<string>();
    const everyBody = (await deps.sentryOn?.(agentId)) ?? false;
    const readByGate = (id: string) => {
      const conn = ownedById.get(id);
      return everyBody && conn !== undefined && mcpServerOf(conn) !== null;
    };
    for (const id of desiredFrom([...before])) {
      const access = starting.get(id);
      const limited = opts.channels?.has(id) === true || readByGate(id);
      if (before.has(id) || (!limited && (!access || !limitsToolCalls(access))))
        continue;
      await restampBeforeLimiting(id);
      restamped.add(id);
    }
    let grantedNew: string[] = [];

    try {
      await issueScopedKeys(
        agentId,
        desired,
        before,
        ownedById,
        scopes,
        issued,
        touched,
        forNewAgent,
      );
      grantedNew = await deps.connectionLock(agentGrantLockKey(agentId), () =>
        writeGrantSet({
          agentId,
          desiredFrom,
          scopes,
          asOwner,
          issued,
          touched,
          starting,
          channels: opts.channels,
          boundary,
          project: !forNewAgent,
        }),
      );
    } catch (err) {
      await releaseUnnamed(agentId, touched);
      throw err;
    }
    for (const id of grantedNew) {
      const access = starting.get(id);
      if (
        !restamped.has(id) &&
        (opts.channels?.has(id) === true ||
          readByGate(id) ||
          (access !== null && access !== undefined && limitsToolCalls(access)))
      )
        await restampBeforeLimiting(id);
    }
    await releaseUnnamed(agentId, touched);
    await reissueSharedTokens(agentId, issued, ownedById, opts.scopes);
  }

  /* UNIT_BOUNDARY_DESCRIPTION: after a set of grants is written, or fails, the derived credential of each Connection it touched goes unless a grant names it: the Agent's own key unless its grant of that Connection names one, and every token of a GitHub sign-in or installation that no grant names. It reads the grants as they are, so it holds whichever step the set reached. */
  async function releaseUnnamed(
    agentId: string,
    connectionIds: ReadonlySet<string>,
  ): Promise<void> {
    if (connectionIds.size === 0) return;
    const named = new Set(
      (await deps.repo.listAgentGrants(agentId))
        .filter((g) => g.derivedKey !== null)
        .map((g) => g.connectionId),
    );
    for (const id of connectionIds) {
      const conn = await deps.repo.get(id, deps.ownerId);
      if (conn && isGitHubParent(conn)) await collectGitHubGrantTokens(id);
      else if (!named.has(id)) await removeAgentDerived(id, agentId);
    }
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the derived credential each grant of a set will name, issued before the Agent's grants are written, so a grant is never written without the credential it needs: a scoped grant's, and every new grant of a GitHub sign-in's, which always names a token for its scope. Only a Connection the set holds and the owner owns gets one; an unowned one is refused with the rest of the set, under the lock. */
  async function issueScopedKeys(
    agentId: string,
    desired: ReadonlySet<string>,
    before: ReadonlySet<string>,
    ownedById: ReadonlyMap<string, Connection>,
    scopes: ReadonlyMap<string, GrantScope> | undefined,
    issued: Map<string, string>,
    touched: Set<string>,
    forNewAgent: boolean,
  ): Promise<void> {
    for (const id of desired) {
      const conn = ownedById.get(id);
      if (!conn) continue;
      const scope = scopes?.get(id) ?? null;
      const needed =
        scope !== null || (isGitHubParent(conn) && !before.has(id));
      if (!needed) continue;
      assertScopable(conn, scope);
      issued.set(id, await ensureDerivedFor(conn, agentId, scope, forNewAgent));
      touched.add(id);
    }
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the scopes a child carries on the grants it takes from its parent: each scope of the parent's, and its own scope on the DAM Connection whichever way the parent holds it. An Agent that acts as its owner on the platform therefore never passes that on: its child acts as itself, with a key of its own. The switches the owner granted the parent's key do not pass on either: they say what the parent may do, and the child's grant, like every new grant, starts with every switch. */
  async function scopesForChild(
    parentGrants: readonly { connectionId: string; scope: GrantScope | null }[],
  ): Promise<Map<string, GrantScope>> {
    const scopes = scopesOfGrants(parentGrants);
    for (const [id, scope] of scopes)
      if (scope.kind === "platform") scopes.set(id, PLATFORM_OWN_SCOPE);
    const unscoped = unscopedOf(parentGrants);
    if (unscoped.size === 0) return scopes;
    for (const conn of await deps.repo.listByOwner(deps.ownerId))
      if (unscoped.has(conn.id) && isDamConnection(conn.templateId))
        scopes.set(conn.id, PLATFORM_OWN_SCOPE);
    return scopes;
  }

  async function parentOf(child: Connection): Promise<Connection> {
    const parent = child.parentId
      ? await deps.repo.get(child.parentId, deps.ownerId)
      : null;
    if (!parent) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: `The ${parentKindOf(child)} '${child.name}' was made from is gone.`,
      });
    }
    return parent;
  }

  /* UNIT_BOUNDARY_DESCRIPTION: refuses a GitHub App installation created with a scope. An installation is connected whole and reaches no Agent by being connected; what an Agent reaches is chosen on that Agent's grant of it. */
  function refuseScopeOnInstallation(
    input: Extract<ConnectionCreateInput, { authKind: "github-app" }>,
  ): void {
    if (!namesInstallationReach(input)) return;
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: INSTALLATION_CONNECTED_WHOLE,
    });
  }

  async function rehost(
    conn: Connection,
    auth: OAuthAuth,
    to: string,
    app: { clientId: string; appSlug?: string },
    template: OAuthConnectionTemplate,
  ): Promise<void> {
    const from = auth.host;
    const contributions = from
      ? rehostedContributions(conn.contributions, from, to)
      : conn.contributions;
    const next: OAuthAuth = {
      ...withoutRefreshFailureMarker(auth),
      clientId: app.clientId,
      authorizationUrl: template.authorizationUrl!.replace(/\{host\}/g, to),
      tokenUrl: template.tokenUrl!.replace(/\{host\}/g, to),
      host: to,
      refreshFailedAt: Math.floor(Date.now() / 1000),
    };
    delete next.expiresAt;
    delete next.clientSecretRef;
    delete next.appSlug;
    if (app.appSlug) next.appSlug = app.appSlug;
    const injected = conn.isParent ? [] : contributions;
    await putConnectionSecret(
      conn,
      auth.accessTokenRef.path,
      {
        [auth.accessTokenRef.field]: "",
        ...buildConnectionSdsFields(injected, CONNECTION_TOKEN_PLACEHOLDER),
      },
      injected,
    );
    for (const entry of auth.derived ?? [])
      await putConnectionSecret(
        conn,
        entry.valueRef.path,
        {
          [entry.valueRef.field]: "",
          ...buildConnectionSdsFields(
            contributions,
            CONNECTION_TOKEN_PLACEHOLDER,
          ),
        },
        contributions,
        entry.key,
      );
    await deps.repo.updateContributions(conn.id, contributions);
    await deps.repo.mergeInputs(conn.id, { host: to });
    await deps.repo.updateAuth(conn.id, next);
  }

  /* UNIT_BOUNDARY_DESCRIPTION: removes a Connection and everything hanging off it — its Secret, its grants, its egress rules and its Agents' state. Its row goes after its Secrets. */
  async function removeConnection(conn: Connection): Promise<void> {
    const children = conn.isParent ? await deps.repo.listChildren(conn.id) : [];
    const removed = [conn, ...children];
    const affectedAgents = [
      ...new Set(
        (
          await Promise.all(
            removed.map((c) => deps.repo.listAgentsForConnection(c.id)),
          )
        ).flat(),
      ),
    ];

    const parent = conn.parentId
      ? await deps.repo.get(conn.parentId, deps.ownerId)
      : null;
    const secretPaths = new Set(
      removed.flatMap((c) =>
        [connectionSecretPath(c.auth), ...derivedSecretPathsOf(c.auth)].filter(
          (path): path is string => path !== undefined && path !== null,
        ),
      ),
    );
    if (
      parent &&
      connectionSecretPath(parent.auth) === connectionSecretPath(conn.auth)
    ) {
      await retireSharedToken(conn);
      secretPaths.clear();
    }
    for (const path of secretPaths) {
      await deps.secretStore.delete({ path });
    }

    await deps.repo.delete(conn.id, deps.ownerId);

    if (affectedAgents.length > 0) {
      const ownerConnsAfter = await deps.repo.listByOwner(deps.ownerId);
      const allOwnerConnectionIds = new Set([
        ...ownerConnsAfter.map((c) => c.id),
        ...removed.map((c) => c.id),
      ]);
      await fanOutToAgents(
        conn.id,
        affectedAgents,
        allOwnerConnectionIds,
        "connection.delete.fanout_failed",
      );
    }

    const template = deps.templates.get(conn.templateId);
    securityLog("info", "connection.delete", {
      category: "credential",
      actor: deps.ownerId,
      actorKind: "user",
      target: conn.id,
      result: "success",
      detail: {
        templateId: conn.templateId,
        authKind: conn.auth.kind,
        secretsDeleted: secretPaths.size,
        affectedAgents: affectedAgents.length,
        ...(children.length > 0 ? { connectionsRemoved: children.length } : {}),
      },
    });
    for (const c of removed) {
      if (c.parentId || deriveStatus(c) === "pending") continue;
      emit({
        type: EventType.ConnectionRemoved,
        actorSub: deps.ownerId,
        connectionKey: c.id,
        templateId: c.templateId,
        kind: template?.category === "mcp" ? "mcp" : "oauth_app",
      });
    }
  }

  /* UNIT_BOUNDARY_DESCRIPTION: removes the Connection that drives this install, once every key it names and every key still queued under it is revoked — the delete and a rotation of one Connection take the same lock, so neither acts on a key the other replaced. A revocation that fails removes nothing, so no live key is left behind a row that is gone. */
  /* UNIT_BOUNDARY_DESCRIPTION: the derived credential of the platform Connection made for one Agent: an API key that belongs to the Agent, in a Secret of its own, recorded with the Connection. Made once and found again on the next call, under the lock the Connection's key rotation takes, so a rotation and an opt-in never write the record over each other. The key is queued in the ledger before anything else, so a failure between issuing it and recording it costs a key the sweep revokes, never a live key nobody names. */
  /* UNIT_BOUNDARY_DESCRIPTION: the Agent's own key of the platform Connection, issued when it is missing, and given the switches its grant lists. A key is issued with no switch and given its switches before any grant names it, so it never reaches more than the grant says. */
  async function ensureAgentDerived(
    connectionId: string,
    agentId: string,
    forNewAgent = false,
    switches: readonly string[] = [],
  ): Promise<string> {
    const damKey = deps.damKey;
    if (!damKey) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: `This install cannot issue keys for ${deps.brandName}'s own connection.`,
      });
    }
    const key = agentDerivedKey(agentId);
    return deps.connectionLock(`dam-key:${connectionId}`, async () => {
      const conn = await deps.repo.get(connectionId, deps.ownerId);
      if (!conn || conn.auth.kind !== "header")
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "connection not found",
        });
      const existing = (conn.auth.derived ?? []).find((d) => d.key === key);
      if (existing) {
        const keyId = existing.inputs.apiKeyId;
        if (keyId) await damKey.grantSwitches(keyId, switches);
        return key;
      }
      const issued = forNewAgent
        ? await damKey.mintForNewAgent(agentId)
        : await damKey.mintForAgent(agentId);
      if (issued === null)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "That agent is not one of yours, so it cannot have a key of its own.",
        });
      if (!(await queueDamKey(issued.id, conn.id)))
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: `The agent's key could not be recorded, so nothing was changed: try again in a moment.`,
        });
      try {
        await damKey.grantSwitches(issued.id, switches);
      } catch (err) {
        await settleQueuedDamKey(issued.id);
        throw withoutKeyMaterial(err, issued.plaintext);
      }
      const ref = deps.secretStore.mintRef({
        owner: deps.ownerId,
        purpose: `connection:${conn.templateId}`,
      });
      try {
        await putConnectionSecret(
          conn,
          ref.path,
          {
            value: issued.plaintext,
            ...buildConnectionSdsFields(conn.contributions, issued.plaintext),
          },
          conn.contributions,
          key,
        );
        await deps.repo.updateAuth(conn.id, {
          ...conn.auth,
          derived: [
            ...(conn.auth.derived ?? []),
            {
              key,
              valueRef: { ...ref, field: "value" },
              inputs: { apiKeyId: issued.id, agentId },
            },
          ],
        });
        await damKey.ledger.settle(issued.id).catch(() => {});
      } catch (err) {
        await deps.secretStore.delete({ path: ref.path }).catch(() => {});
        await settleQueuedDamKey(issued.id);
        throw withoutKeyMaterial(err, issued.plaintext);
      }
      securityLog("info", "connection.derived_issue", {
        category: "credential",
        actor: deps.ownerId,
        actorKind: "user",
        agentId,
        target: conn.id,
        result: "success",
        detail: { key, apiKeyId: issued.id },
      });
      return key;
    });
  }

  /* UNIT_BOUNDARY_DESCRIPTION: removes the derived credential of the platform Connection made for one Agent: the record first, so no grant can find it again, then its Secret and its key. A key that cannot be revoked now stays in the key ledger, and the sweep revokes it, since no Connection names it any more. */
  async function removeAgentDerived(
    connectionId: string,
    agentId: string,
  ): Promise<void> {
    const key = agentDerivedKey(agentId);
    await deps.connectionLock(`dam-key:${connectionId}`, async () => {
      const conn = await deps.repo.get(connectionId, deps.ownerId);
      if (!conn || conn.auth.kind !== "header") return;
      const entry = (conn.auth.derived ?? []).find((d) => d.key === key);
      if (!entry) return;
      await deps.repo.updateAuth(conn.id, {
        ...conn.auth,
        derived: (conn.auth.derived ?? []).filter((d) => d.key !== key),
      });
      await removeDerivedMaterial(conn.id, agentId, entry);
    });
  }

  /* UNIT_BOUNDARY_DESCRIPTION: revokes the key an Agent's derived credential held, recorded in the key ledger first: a revoke that fails leaves the entry, and the sweep revokes it once no Connection names it. A ledger that cannot take the entry means the key is revoked at once, and a failure of that too is logged as a key left live. */
  async function retireAgentKey(
    keyId: string,
    connectionId: string,
    agentId: string,
  ): Promise<void> {
    const damKey = deps.damKey;
    if (!damKey) return;
    const recorded = await damKey.ledger.queue(keyId, connectionId).then(
      () => true,
      () => false,
    );
    if (recorded) return settleQueuedDamKey(keyId);
    await damKey.revoke(keyId).catch((err: unknown) => {
      securityLog("warn", "connection.dam_key_orphaned", {
        category: "credential",
        actor: deps.ownerId,
        actorKind: "user",
        agentId,
        target: keyId,
        result: "failure",
        reason: err instanceof Error ? err.message : "unknown",
      });
    });
  }

  async function removeDerivedMaterial(
    connectionId: string,
    agentId: string,
    entry: {
      key: string;
      valueRef: { path: string };
      inputs: Record<string, string>;
    },
  ): Promise<void> {
    await deps.secretStore
      .delete({ path: entry.valueRef.path })
      .catch(() => {});
    const apiKeyId = entry.inputs.apiKeyId;
    if (apiKeyId) await retireAgentKey(apiKeyId, connectionId, agentId);
    securityLog("info", "connection.derived_remove", {
      category: "credential",
      actor: deps.ownerId,
      actorKind: "user",
      agentId,
      target: connectionId,
      result: "success",
      detail: { key: entry.key },
    });
  }

  /* UNIT_BOUNDARY_DESCRIPTION: a scope as its grant stores it. A GitHub sign-in's scope carries the account's login and the repositories' names for the owner to read, and those are what GitHub reports for the ids, read with the sign-in's token, never what the caller sent; a name GitHub does not report is left out. Every other scope is stored as it is. */
  async function describedScope(
    conn: Connection,
    scope: GrantScope | null,
  ): Promise<GrantScope | null> {
    if (scope?.kind !== "github-sign-in" || conn.auth.kind !== "oauth")
      return scope;
    const { targetId, repositoryIds, permissions } = scope.scope;
    const bare = {
      targetId,
      ...(repositoryIds ? { repositoryIds } : {}),
      ...(permissions ? { permissions } : {}),
    };
    const auth = conn.auth;
    const reported = await readGitHubUserToken(auth)
      .then((accessToken) =>
        deps.githubAppEngine.readUserInstallations({
          id: `connection:${conn.id}:${conn.templateId}`,
          apiBaseUrl: gitHubUserTokenApiBase(auth.host),
          accessToken,
        }),
      )
      .then((probe) => probe.installations.find((i) => i.targetId === targetId))
      .catch(() => undefined);
    const names = new Map(
      (reported?.repositories ?? []).map((r) => [r.id, r.name] as const),
    );
    const repositoryNames = (repositoryIds ?? []).flatMap((id) => {
      const name = names.get(id);
      return name ? [name] : [];
    });
    return {
      kind: "github-sign-in",
      scope: {
        ...bare,
        ...(reported?.accountLogin
          ? { targetLogin: reported.accountLogin }
          : {}),
        ...(repositoryIds && repositoryNames.length === repositoryIds.length
          ? { repositoryNames }
          : {}),
      },
    };
  }

  /* UNIT_BOUNDARY_DESCRIPTION: sets one Agent's scope on its grant of a Connection. A scope issues the Agent's derived credential before the grant names it; clearing it clears the grant before the credential goes, so the gateway never names a credential that is gone. */
  async function scopeGrant(
    conn: Connection,
    agentId: string,
    scope: GrantScope | null,
    owned: ReadonlySet<string>,
  ): Promise<void> {
    if (isGitHubParent(conn)) {
      const key = await ensureDerivedFor(conn, agentId, scope);
      await deps.repo.setGrantScope(conn.id, agentId, scope, key);
      await ensureDerivedFor(conn, agentId, scope);
      await fanOutToAgents(
        conn.id,
        [agentId],
        owned,
        "connection.grant_scope_fanout_failed",
      );
      await collectGitHubGrantTokens(conn.id);
      return;
    }
    if (scope !== null) {
      const key = await ensureAgentDerived(
        conn.id,
        agentId,
        false,
        keySwitchesOfScope(scope),
      );
      await deps.repo.setGrantScope(conn.id, agentId, scope, key);
      await fanOutToAgents(
        conn.id,
        [agentId],
        owned,
        "connection.grant_scope_fanout_failed",
      );
      return;
    }
    await deps.connectionLock(agentGrantLockKey(agentId), async () => {
      if (isDamConnection(conn.templateId))
        await refuseAsOwnerWhileShared(agentId, conn.id);
      await deps.repo.setGrantScope(conn.id, agentId, null, null);
    });
    await fanOutToAgents(
      conn.id,
      [agentId],
      owned,
      "connection.grant_scope_fanout_failed",
    );
    await removeAgentDerived(conn.id, agentId);
  }

  /* UNIT_BOUNDARY_DESCRIPTION: refuses a scope on a Connection that has none to give one Agent: the platform's own Connection, a GitHub sign-in and an App installation have one. */
  function assertScopable(conn: Connection, scope?: GrantScope | null): void {
    const switchesRefused =
      scope?.kind === "platform" ? refuseKeySwitches(scope.switches) : null;
    if (switchesRefused !== null)
      throw new TRPCError({ code: "BAD_REQUEST", message: switchesRefused });
    const kind =
      isDamConnection(conn.templateId) && conn.parentId === undefined
        ? "platform"
        : isGitHubSignIn(conn)
          ? "github-sign-in"
          : isGitHubInstallation(conn)
            ? "github-installation"
            : null;
    if (
      scope?.kind === "github-installation" &&
      !scope.scope.repositories?.length &&
      !scope.scope.repositoryIds?.length &&
      Object.keys(scope.scope.permissions ?? {}).length === 0
    )
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          "A scope names at least one repository or permission. To give the agent the whole installation, choose full access.",
      });
    if (kind !== null && (scope == null || scope.kind === kind)) return;
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        kind === null
          ? `The connection "${conn.name}" has no scope to set for one agent: only ${deps.brandName}'s own connection, a GitHub sign-in and a GitHub App installation have one so far.`
          : `That scope does not fit the connection "${conn.name}".`,
    });
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the derived credential a grant of a Connection with this scope names, issued when it is missing: the Agent's own API key for the platform Connection, the token for the scope for a GitHub sign-in, which grants with the same scope share. */
  async function ensureDerivedFor(
    conn: Connection,
    agentId: string,
    scope: GrantScope | null,
    forNewAgent = false,
  ): Promise<string> {
    if (isGitHubSignIn(conn))
      return ensureGitHubGrantToken(
        conn.id,
        scope?.kind === "github-sign-in" ? scope.scope : null,
      );
    if (isGitHubInstallation(conn))
      return ensureGitHubAppGrantToken(
        conn.id,
        scope?.kind === "github-installation" ? scope.scope : null,
      );
    return ensureAgentDerived(
      conn.id,
      agentId,
      forNewAgent,
      keySwitchesOfScope(scope),
    );
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the derived credential an Agent's grant of a Connection no longer needs goes: for the platform Connection the Agent's own key, for a GitHub sign-in every token no grant names any more. */
  async function releaseDerivedFor(
    connectionId: string,
    agentId: string,
  ): Promise<void> {
    const conn = await deps.repo.get(connectionId, deps.ownerId);
    if (conn && isGitHubParent(conn)) return collectGitHubGrantTokens(conn.id);
    await removeAgentDerived(connectionId, agentId);
  }

  /* UNIT_BOUNDARY_DESCRIPTION: a grant token GitHub had refused to renew, given again when a grant asks for its scope: the new token goes into the Secret the record already names, and the record loses its mark. The caller holds the account's lock and has just been given the token, so a scope GitHub still refuses never gets here. */
  async function renewRefused(
    account: Connection,
    auth: Extract<Connection["auth"], { kind: "oauth" | "github-app" }>,
    recorded: DerivedCredential,
    token: string,
  ): Promise<void> {
    await deps.secretStore.putFields(recorded.valueRef, {
      [recorded.valueRef.field]: token,
      ...buildConnectionSdsFields(account.contributions, token),
    });
    await deps.repo.updateAuth(account.id, {
      ...auth,
      derived: (auth.derived ?? []).map((d) =>
        d.key === recorded.key ? refusalMarked(d, null) : d,
      ),
    });
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the token for one scope of a GitHub sign-in, issued once and shared by every grant with that scope. It is made from the sign-in's user token under the sign-in's refresh lock, written to a derived Secret with the sign-in's injection, and recorded with the sign-in; a failure before the record writes nothing that stays. A token GitHub had refused to renew is asked for again, so a grant of a refused scope either renews it or is refused itself. */
  async function ensureGitHubGrantToken(
    connectionId: string,
    scope: GitHubUserTokenScope | null,
  ): Promise<string> {
    const key = githubGrantKey(scope);
    return deps.connectionLock(
      connectionRefreshLockKey(connectionId),
      async () => {
        const fresh = await deps.repo.get(connectionId, deps.ownerId);
        if (!fresh || fresh.auth.kind !== "oauth")
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "connection not found",
          });
        const auth = fresh.auth;
        const recorded = (auth.derived ?? []).find((d) => d.key === key);
        if (recorded && recorded.inputs.refusedAt === undefined) return key;
        if (deriveStatus(fresh) === "pending")
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message:
              "This GitHub sign-in has not finished. Sign in first, then give it to an agent.",
          });
        const userToken = await readGitHubUserToken(auth);
        const minted = await rejectIfInvalid(async () =>
          grantUserToken(
            deps,
            fresh,
            auth,
            scope,
            { accessToken: userToken, expiresAt: auth.expiresAt },
            await resolveOAuthClient({
              conn: fresh,
              auth,
              templates: deps.templates,
              secretStore: deps.secretStore,
            }),
          ),
        );
        if (recorded) {
          await renewRefused(fresh, auth, recorded, minted.accessToken);
          return key;
        }
        const ref = deps.secretStore.mintRef({
          owner: deps.ownerId,
          purpose: `connection:${fresh.templateId}`,
        });
        try {
          await putConnectionSecret(
            fresh,
            ref.path,
            {
              value: minted.accessToken,
              ...buildConnectionSdsFields(
                fresh.contributions,
                minted.accessToken,
              ),
            },
            fresh.contributions,
            key,
          );
          const expiresAt = earliestExpiry(auth.expiresAt, minted.expiresAt);
          await deps.repo.updateAuth(fresh.id, {
            ...auth,
            ...(expiresAt !== undefined ? { expiresAt } : {}),
            derived: [
              ...(auth.derived ?? []),
              {
                key,
                valueRef: { ...ref, field: "value" },
                inputs: {
                  scope: scope === null ? "full" : JSON.stringify(scope),
                },
              },
            ],
          });
        } catch (err) {
          await deps.secretStore.delete({ path: ref.path }).catch(() => {});
          throw err;
        }
        securityLog("info", "connection.grant_token_issue", {
          category: "credential",
          actor: deps.ownerId,
          actorKind: "user",
          target: fresh.id,
          result: "success",
          detail: { key },
        });
        return key;
      },
    );
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the installation token for one scope of a GitHub App installation, minted once with the App's key and shared by every grant with that scope. It is written to a derived Secret with the installation's injection and recorded with the installation, whose renewal date moves up to the token's expiry so the renewal keeps it fresh; a failure before the record writes nothing that stays. */
  async function ensureGitHubAppGrantToken(
    connectionId: string,
    scope: {
      repositories?: string[];
      repositoryIds?: number[];
      permissions?: Record<string, string>;
    } | null,
  ): Promise<string> {
    const key = githubAppGrantKey(scope);
    return deps.connectionLock(gitHubAppMintLockKey(connectionId), async () => {
      const fresh = await deps.repo.get(connectionId, deps.ownerId);
      if (!fresh || fresh.auth.kind !== "github-app")
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "connection not found",
        });
      const auth = fresh.auth;
      const recorded = (auth.derived ?? []).find((d) => d.key === key);
      if (recorded && recorded.inputs.refusedAt === undefined) return key;
      const privateKeyPem = await deps.secretStore.getField(auth.privateKeyRef);
      if (!privateKeyPem)
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "This installation has no App key to mint a token with.",
        });
      const minted = await rejectIfInvalid(async () =>
        mintGitHubAppToken(deps.githubAppEngine, {
          connectionRef: `connection:${fresh.id}:${fresh.templateId}`,
          auth: appAuthForScope(auth, scope),
          privateKeyPem,
        }),
      );
      if (recorded) {
        await renewRefused(fresh, auth, recorded, minted.accessToken);
        return key;
      }
      const ref = deps.secretStore.mintRef({
        owner: deps.ownerId,
        purpose: `connection:${fresh.templateId}`,
      });
      try {
        await putConnectionSecret(
          fresh,
          ref.path,
          {
            value: minted.accessToken,
            ...buildConnectionSdsFields(
              fresh.contributions,
              minted.accessToken,
            ),
          },
          fresh.contributions,
          key,
        );
        await deps.repo.updateAuth(fresh.id, {
          ...auth,
          expiresAt:
            auth.expiresAt === undefined
              ? minted.expiresAt
              : Math.min(auth.expiresAt, minted.expiresAt),
          derived: [
            ...(auth.derived ?? []),
            {
              key,
              valueRef: { ...ref, field: "value" },
              inputs: {
                scope: scope === null ? "full" : JSON.stringify(scope),
              },
            },
          ],
        });
      } catch (err) {
        await deps.secretStore.delete({ path: ref.path }).catch(() => {});
        throw err;
      }
      securityLog("info", "connection.grant_token_issue", {
        category: "credential",
        actor: deps.ownerId,
        actorKind: "user",
        target: fresh.id,
        result: "success",
        detail: { key },
      });
      return key;
    });
  }

  /* UNIT_BOUNDARY_DESCRIPTION: a shared token a grant was just written with is issued again if another grant's removal collected it between its issue and the grant's write, since that removal could not see the new grant yet. Issuing a token that is there does nothing. */
  async function reissueSharedTokens(
    agentId: string,
    issued: ReadonlyMap<string, string>,
    ownedById: ReadonlyMap<string, Connection>,
    scopes: ReadonlyMap<string, GrantScope> | undefined,
  ): Promise<void> {
    for (const id of issued.keys()) {
      const conn = ownedById.get(id);
      if (conn && isGitHubParent(conn))
        await ensureDerivedFor(conn, agentId, scopes?.get(id) ?? null);
    }
  }

  /* UNIT_BOUNDARY_DESCRIPTION: removes every token of a GitHub sign-in that no grant names any more: the record first, so no grant finds it again, then its Secret. */
  async function collectGitHubGrantTokens(connectionId: string): Promise<void> {
    const conn = await deps.repo.get(connectionId, deps.ownerId);
    if (!conn) return;
    const lockKey =
      conn.auth.kind === "github-app"
        ? gitHubAppMintLockKey(connectionId)
        : connectionRefreshLockKey(connectionId);
    await deps.connectionLock(lockKey, async () => {
      const fresh = await deps.repo.get(connectionId, deps.ownerId);
      if (
        !fresh ||
        (fresh.auth.kind !== "oauth" && fresh.auth.kind !== "github-app")
      )
        return;
      const named = new Set(await deps.repo.listGrantKeys(connectionId));
      const all = fresh.auth.derived ?? [];
      const unused = all.filter((d) => !named.has(d.key));
      if (unused.length === 0) return;
      const kept = all.filter((d) => named.has(d.key));
      const next = { ...fresh.auth, derived: kept };
      if (fresh.auth.kind === "github-app" && kept.length === 0)
        delete (next as { expiresAt?: number }).expiresAt;
      await deps.repo.updateAuth(fresh.id, next);
      for (const entry of unused)
        await deps.secretStore
          .delete({ path: entry.valueRef.path })
          .catch(() => {});
    });
  }

  /* UNIT_BOUNDARY_DESCRIPTION: carries out the conversion of one GitHub account's connections, under the account's lock. It follows the plan and adds nothing to it: each Agent's grant of the account gets the scope the plan names and a token for exactly that scope, which is the token the kept connection already holds, copied into a derived Secret of the account, so nothing is asked of GitHub and no token is made for a scope no connection had. The grant is written with its scope and token in one row. Then the connections' grants are revoked, the connections are removed with their Secrets, and each Agent's gateway is told. A run that stops part way is finished by the next one. */
  async function convertAccountChildren(
    accountId: string,
  ): Promise<ChildConversionResult> {
    const nothing = { grants: 0, removed: 0, dropped: 0, unconvertible: 0 };
    const account = await deps.repo.get(accountId, deps.ownerId);
    if (!account || !isGitHubParent(account)) return nothing;
    const auth = account.auth;
    if (auth.kind !== "oauth" && auth.kind !== "github-app") return nothing;
    const children = await deps.repo.listChildren(account.id);
    if (children.length === 0) return nothing;
    const childIds = new Set(children.map((c) => c.id));
    const childById = new Map(children.map((c) => [c.id, c]));

    const agents = new Set<string>();
    for (const child of children)
      for (const agentId of await deps.repo.listAgentsForConnection(child.id))
        agents.add(agentId);
    const childGrants: ChildGrant[] = [];
    for (const agentId of agents)
      for (const g of await deps.repo.listAgentGrants(agentId))
        if (childIds.has(g.connectionId))
          childGrants.push({
            agentId,
            connectionId: g.connectionId,
            grantedAt: g.grantedAt,
            preferred: g.preferred,
          });
    const plan = planChildConversion(
      children,
      childGrants,
      new Set(await deps.repo.listAgentsForConnection(account.id)),
    );

    const keyOf = (scope: GrantScope | null): string =>
      auth.kind === "github-app"
        ? githubAppGrantKey(
            scope?.kind === "github-installation" ? scope.scope : null,
          )
        : githubGrantKey(scope?.kind === "github-sign-in" ? scope.scope : null);
    const derived = [...(auth.derived ?? [])];
    let expiresAt = auth.expiresAt;
    for (const grant of plan.grants) {
      const key = keyOf(grant.scope);
      if (derived.some((d) => d.key === key)) continue;
      const child = childById.get(grant.keptChildId)!;
      const childAuth = child.auth;
      if (childAuth.kind !== "oauth" && childAuth.kind !== "github-app")
        continue;
      const token =
        (await deps.secretStore.getField(childAuth.accessTokenRef)) ?? "";
      const ref = deps.secretStore.mintRef({
        owner: deps.ownerId,
        purpose: `connection:${account.templateId}`,
      });
      await putConnectionSecret(
        account,
        ref.path,
        {
          value: token,
          ...buildConnectionSdsFields(
            account.contributions,
            token === "" ? CONNECTION_TOKEN_PLACEHOLDER : token,
          ),
        },
        account.contributions,
        key,
      );
      const scoped =
        grant.scope === null || grant.scope.kind === "platform"
          ? "full"
          : JSON.stringify(grant.scope.scope);
      derived.push(
        refusalMarked(
          {
            key,
            valueRef: { ...ref, field: "value" },
            inputs: { scope: scoped },
          },
          childAuth.refreshFailedAt ?? null,
        ),
      );
      const due =
        token === "" ? Math.floor(Date.now() / 1000) : childAuth.expiresAt;
      expiresAt =
        expiresAt === undefined
          ? due
          : due === undefined
            ? expiresAt
            : Math.min(expiresAt, due);
    }
    await deps.repo.updateAuth(account.id, {
      ...auth,
      derived,
      ...(expiresAt !== undefined ? { expiresAt } : {}),
    });

    for (const grant of plan.grants) {
      await deps.repo.grant(account.id, grant.agentId, null, {
        scope: grant.scope,
        derivedKey: keyOf(grant.scope),
      });
      if (grant.preferred)
        await deps.repo.setPreferred(grant.agentId, account.id, []);
      securityLog("info", "connection.child_converted", {
        category: "authz-list",
        actor: "system:child-conversion",
        actorKind: "system",
        agentId: grant.agentId,
        target: account.id,
        result: "success",
        detail: {
          from: grant.keptChildId,
          dropped: grant.droppedChildIds,
          scope: grant.scope,
        },
      });
    }
    for (const childId of plan.removedChildIds)
      for (const agentId of await deps.repo.listAgentsForConnection(childId))
        await deps.repo.revoke(childId, agentId);
    for (const childId of plan.removedChildIds)
      await removeConnection(childById.get(childId)!);

    const after = await deps.repo.listByOwner(deps.ownerId);
    await fanOutToAgents(
      account.id,
      [...agents],
      new Set([...after.map((c) => c.id), ...plan.removedChildIds]),
      "connection.child_conversion.fanout_failed",
    );
    return {
      grants: plan.grants.length,
      removed: plan.removedChildIds.length,
      dropped: plan.grants.reduce((n, g) => n + g.droppedChildIds.length, 0),
      unconvertible: plan.unconvertibleChildIds.length,
    };
  }

  /* UNIT_BOUNDARY_DESCRIPTION: deletes the platform Connection and every key it holds. Its own key goes first, and a failure there stops the deletion with nothing changed. The Agents' keys come after, each through the key ledger, so one that cannot be revoked is left to the sweep instead of stopping a deletion that has already revoked the Connection's own key. */
  async function deleteDamConnection(id: string): Promise<void> {
    const conn = await deps.repo.get(id, deps.ownerId);
    if (!conn) return;
    const damKey = deps.damKey;
    if (damKey) {
      const keys = new Set(
        await damKey.ledger.pendingFor(conn.id).catch(() => [] as string[]),
      );
      const named = rememberedInput(conn, DAM_KEY_INPUT);
      if (named !== null) keys.add(named);
      for (const keyId of keys) {
        try {
          await damKey.revoke(keyId);
        } catch (err) {
          securityLog("warn", "connection.dam_key_revoke_failed", {
            category: "credential",
            actor: deps.ownerId,
            actorKind: "user",
            target: conn.id,
            result: "failure",
            reason: err instanceof Error ? err.message : "unknown",
          });
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: `The key this Connection uses could not be revoked, so nothing was removed: the Connection, its key and every agent's grant of it are as they were. Try again in a moment.`,
          });
        }
        await damKey.ledger.settle(keyId).catch(() => {});
      }
    }
    if (conn.auth.kind === "header")
      for (const entry of conn.auth.derived ?? [])
        await removeDerivedMaterial(conn.id, entry.inputs.agentId ?? "", entry);
    await removeConnection(conn);
  }

  const service: Omit<ConnectionsService, "listAndReconcileConnections"> = {
    async modelCatalog(agentId) {
      const owned = await deps.repo.listByOwner(deps.ownerId);
      const granted =
        agentId === undefined
          ? null
          : new Set(
              (await deps.repo.listAgentGrants(agentId)).map(
                (g) => g.connectionId,
              ),
            );
      return deps.providerModelCatalog.read(
        granted ? owned.filter((c) => granted.has(c.id)) : owned,
        deps.harnesses,
      );
    },

    async listTemplates(): Promise<ConnectionTemplateView[]> {
      const templates = deps.templates.list();
      const family = templates.some(inheritsFamily)
        ? await familyClientCreds()
        : null;
      return templates.map((t) => {
        const creds =
          family && inheritsFamily(t) ? family.get(t.credentialFamily!) : null;
        const preset = creds
          ? { clientId: creds.clientId, hasSecret: !!creds.clientSecretRef }
          : undefined;
        const provider = providerView(t.id);
        return {
          ...templateToView(t, deps.oauthCallbackUrl, preset),
          ...(provider ? { provider } : {}),
        };
      });
    },

    async listConnections(): Promise<ConnectionView[]> {
      const conns = await deps.repo.listByOwner(deps.ownerId);
      const preferredId = conns.some((c) =>
        PROVIDER_TEMPLATE_IDS.has(c.templateId),
      )
        ? await preferredProviderId()
        : undefined;
      const views = conns.map((conn) => toView(conn, preferredId));
      await Promise.all(
        views.map(async (view, i) => {
          const conn = conns[i]!;
          if (isDamConnection(conn.templateId)) {
            if (!(await damKeyIsLive(conn))) view.status = "expired";
            return;
          }
          if (conn.templateId !== SHARED_KB_TEMPLATE_ID) return;
          if (conn.auth.kind !== "header") return;
          const remembered = rememberedInput(conn, SHARE_NAME_INPUT_KEY);
          if (remembered) view.name = remembered;
          const shareId = shareIdFromTokenHeader(conn.auth.headerName);
          if (!shareId) {
            view.status = "expired";
            return;
          }
          const presented = await deps.secretStore.getField(conn.auth.valueRef);
          const share = await deps.resolveKbShare(shareId, presented);
          if (!share?.reachable) {
            view.status = "expired";
            return;
          }
          if (!share.name) return;
          view.name = share.name;
          if (share.name !== remembered) rememberShareName(conn, share.name);
        }),
      );
      return views;
    },

    async getConnection(id: string): Promise<ConnectionView | null> {
      const conn = await deps.repo.get(id, deps.ownerId);
      if (!conn) return null;
      const view = PROVIDER_TEMPLATE_IDS.has(conn.templateId)
        ? toView(conn, await preferredProviderId())
        : toView(conn);
      if (isDamConnection(conn.templateId) && !(await damKeyIsLive(conn)))
        view.status = "expired";
      return view;
    },

    async validateProviderConnection(id: string): Promise<void> {
      const conn = await deps.repo.get(id, deps.ownerId);
      if (!conn) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "model-provider connection not found or not owned by caller",
        });
      }
      if (!PROVIDER_TEMPLATE_IDS.has(conn.templateId)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `connection '${conn.name}' is not a model provider`,
        });
      }
      const status = deriveStatus(conn);
      if (!PROVIDER_IS_ACTIVE[status]) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `model provider '${conn.name}' is ${status}; reconnect it before creating an agent`,
        });
      }
    },

    async defaultProviderConnections(fits, harness, upTo) {
      return (await firstProviderPerAlias(fits, harness, upTo)).map(
        (c) => c.id,
      );
    },

    async getProviderBalance(id: string): Promise<ProviderBalance | null> {
      const conn = await deps.repo.get(id, deps.ownerId);
      if (!conn) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "connection not found",
        });
      }
      const query = balanceQueryFor(conn);
      if (!query || conn.auth.kind !== "header") return null;
      try {
        const credential = await deps.secretStore.getField(conn.auth.valueRef);
        if (!credential) throw new Error("the stored credential is missing");
        return await deps.providerBalance.lookup(query, credential);
      } catch (err) {
        securityLog("warn", "connection.balance_lookup", {
          category: "credential",
          actor: deps.ownerId,
          actorKind: "user",
          target: conn.id,
          result: "failure",
          detail: {
            templateId: conn.templateId,
            error: err instanceof Error ? err.message : String(err),
          },
        });
        throw new TRPCError({
          code: "BAD_GATEWAY",
          message: "the provider did not report a balance",
        });
      }
    },

    async recheckProviderKeys(): Promise<ProviderKeyRecheck[]> {
      const providers = (await deps.repo.listByOwner(deps.ownerId)).filter(
        (c) => PROVIDER_TEMPLATE_IDS.has(c.templateId) && !isManaged(c),
      );
      return Promise.all(
        providers.map(async (conn) => ({
          connectionId: conn.id,
          check: await recheckProviderKey(conn),
        })),
      );
    },

    async checkCredential(id: string): Promise<CredentialCheck | null> {
      const conn = await deps.repo.get(id, deps.ownerId);
      if (!conn) throw new TRPCError({ code: "NOT_FOUND" });
      if (conn.auth.kind === "github-app") {
        const auth = conn.auth;
        const privateKeyPem = await deps.secretStore
          .getField(auth.privateKeyRef)
          .catch(() => null);
        const check = stampCheck(
          conn.templateId,
          conn.id,
          privateKeyPem
            ? await checkGitHubApp(deps.githubAppEngine, {
                connectionRef: `connection:${conn.id}:${conn.templateId}`,
                auth,
                privateKeyPem,
              })
            : {
                status: "unchecked",
                reason: "the stored private key could not be read",
              },
        );
        await deps.repo.mergeInputs(conn.id, {
          [CREDENTIAL_CHECK_INPUT_KEY]: check,
        });
        return check;
      }
      if (conn.auth.kind !== "header") return null;
      if (PROVIDER_TEMPLATE_IDS.has(conn.templateId)) {
        const keyCheck = await recheckProviderKey(conn);
        return keyCheck ? fromKeyCheck(keyCheck) : null;
      }
      const template = deps.templates.get(conn.templateId);
      if (template?.authKind !== "header" || !template.credentialCheck) {
        return null;
      }
      const auth = conn.auth;
      const stored = await Promise.all([
        deps.secretStore.getField(auth.valueRef),
        storedUpstreamCa(conn, auth),
      ]).catch(() => null);
      const check: CredentialCheck | null = stored?.[0]
        ? await checkHeaderCredential(
            conn.templateId,
            stored[0],
            conn.id,
            conn.contributions,
            stored[1],
          )
        : {
            status: "unchecked",
            reason: "the stored credential could not be read",
            at: new Date().toISOString(),
          };
      await deps.repo.mergeInputs(conn.id, {
        [CREDENTIAL_CHECK_INPUT_KEY]: check,
      });
      return check;
    },

    /* UNIT_BOUNDARY_DESCRIPTION: what a grant set must satisfy before anything is written for it — grantable, no unaddressable rival, and no Slack Connection unless a person signed in gives it. It runs before the Agent exists, so a create it refuses leaves no Agent, no registry Secret and no grant behind. The grant write checks the Slack rule again. */
    async validateGrantSet(connectionIds: string[]): Promise<void> {
      const wanted = new Set(connectionIds);
      const granted = (await deps.repo.listByOwner(deps.ownerId)).filter((c) =>
        wanted.has(c.id),
      );
      granted.forEach(assertGrantable);
      refuseSlackUnlessSignedIn(null, granted);
      assertNoUnaddressableRival(granted, granted);
    },

    startOAuth(
      connectionId: string,
      opts?: { returnTo?: string; popup?: boolean },
    ): Promise<{ authUrl: string }> {
      return deps.oauthFlow.startOAuth(connectionId, opts);
    },

    async finishOAuth(ticket: string): Promise<{ connectionId: string }> {
      const finished = await deps.oauthFlow.finishOAuth(ticket);
      return { connectionId: finished.connectionId };
    },

    async update(
      id: string,
      credential: ConnectionCredentialUpdate,
      policy?: CredentialCheckPolicy,
    ): Promise<void> {
      const conn = await deps.repo.get(id, deps.ownerId);
      if (!conn) throw new TRPCError({ code: "NOT_FOUND" });
      if (isDamConnection(conn.templateId)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: `The platform mints this Connection's credential, so it can be neither connected nor changed by hand.`,
        });
      }

      const configInputs =
        "configInputs" in credential ? credential.configInputs : null;
      const contributions = configInputs
        ? withConfigInputs(conn, configInputs)
        : null;
      if (contributions !== null)
        assertNotInstallHost(conn.templateId, contributions);

      let credentialWritten = false;
      switch (conn.auth.kind) {
        case "header": {
          const value =
            "accessKeyId" in credential
              ? singleValueOf(credential)
              : credential.value;
          if (value) {
            const check = await assertProviderKeyAccepted(
              conn.templateId,
              value,
              conn.id,
              conn.contributions,
            );
            const credentialCheck = await checkHeaderCredential(
              conn.templateId,
              value,
              conn.id,
              conn.contributions,
              await storedUpstreamCa(conn, conn.auth),
            );
            holdUnlessPassed(credentialCheck, policy);
            await rotateHeaderValue(conn, conn.auth, value);
            credentialWritten = true;
            await deps.repo.mergeInputs(conn.id, {
              [KEY_CHECK_INPUT_KEY]: check,
              [CREDENTIAL_CHECK_INPUT_KEY]: credentialCheck,
            });
          }
          if (contributions) {
            await deps.repo.updateContributions(conn.id, contributions);
            await deps.repo.mergeInputs(conn.id, { configInputs });
            const owned = await deps.repo.listByOwner(deps.ownerId);
            await fanOutToAgents(
              conn.id,
              await deps.repo.listAgentsForConnection(conn.id),
              new Set(owned.map((c) => c.id)),
              "connection.update.fanout_failed",
            );
          }
          break;
        }
        case "client-credentials":
          await rotateClientSecret(conn, conn.auth, singleValueOf(credential));
          credentialWritten = true;
          break;
        case "github-app":
          refuseOnChild(conn);
          if (conn.isParent) {
            await rotateInstallationKey(
              conn,
              conn.auth,
              singleValueOf(credential),
            );
          } else {
            await rotatePrivateKey(conn, conn.auth, singleValueOf(credential));
            credentialWritten = true;
          }
          break;
        case "oauth":
          refuseOnChild(conn);
          await rotateOAuthClientSecret(
            conn,
            conn.auth,
            singleValueOf(credential),
          );
          break;
        case "sigv4":
          await rotateSigv4Keys(conn, conn.auth, keyPairOf(credential));
          break;
        case "none":
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "This connection stores no credential to update.",
          });
      }

      securityLog("info", "connection.update", {
        category: "credential",
        actor: deps.ownerId,
        actorKind: "user",
        target: conn.id,
        result: "success",
        detail: { templateId: conn.templateId, authKind: conn.auth.kind },
      });
      if (credentialWritten) await readToolsAfterCredentialWrite(conn.id);
    },

    async deleteConnection(id: string): Promise<void> {
      const conn = await deps.repo.get(id, deps.ownerId);
      if (!conn) return;
      if (isDamConnection(conn.templateId) && deps.damKey) {
        await deps.connectionLock(`dam-key:${id}`, () =>
          deleteDamConnection(id),
        );
        return;
      }
      await removeConnection(conn);
    },

    async getAgentConnections(agentId: string): Promise<AgentConnections> {
      const [grants, library, granted, answers, origins] = await Promise.all([
        deps.repo.listAgentGrants(agentId),
        service.listConnections(),
        deps.repo.listConnectionsForAgent(agentId),
        deps.repo.listToolAnswers(agentId),
        deps.repo.listToolRuleOrigins(agentId),
      ]);
      const views = new Map(library.map((view) => [view.id, view]));
      const connections = new Map(granted.map((conn) => [conn.id, conn]));
      const emails = new Map(
        await Promise.all(
          [
            ...new Set([
              ...answers.map((answer) => answer.answeredBy),
              ...origins.flatMap((row) =>
                row.origin === "description" ? [] : [row.updatedBy],
              ),
            ]),
          ].map(
            async (sub) =>
              [
                sub,
                (await deps.resolveUserEmail?.(sub).catch(() => null)) ?? null,
              ] as const,
          ),
        ),
      );
      return {
        agentId,
        connections: grants.map((g) => {
          const view = views.get(g.connectionId);
          const conn = connections.get(g.connectionId);
          const toolAccess =
            conn && mcpServerOf(conn)
              ? grantAccessOf(
                  {
                    connection: conn,
                    toolAccess: g.toolAccess,
                    channels: g.channels,
                  },
                  deps.templates.get(conn.templateId),
                )
              : null;
          return {
            connectionId: g.connectionId,
            grantedAt: g.grantedAt.toISOString(),
            preferred: g.preferred,
            ...(toolAccess
              ? {
                  toolAccess,
                  toolAnswers: shownAnswersOf(answers, g.connectionId, emails),
                  toolOrigins: shownOriginsOf(origins, g.connectionId, emails),
                }
              : {}),
            ...(g.channels === null ? {} : { channels: [...g.channels] }),
            ...(g.scope ? { scope: g.scope } : {}),
            ...(conn && tokenRefused(conn, g.derivedKey)
              ? { tokenRefused: true as const }
              : {}),
            ...(view ? { connection: view } : {}),
          };
        }),
      };
    },

    async setAgentConnections(agentId, connectionIds, opts): Promise<void> {
      await applyGrants(agentId, () => connectionIds, opts ?? {});
    },

    async grantNewAgent(agentId, connectionIds, opts) {
      await applyGrants(agentId, () => connectionIds, {
        ...opts,
        forNewAgent: true,
      });
      const grants = new Map(
        (await deps.repo.listAgentGrants(agentId)).map((g) => [
          g.connectionId,
          g,
        ]),
      );
      const granted = [...new Set(connectionIds)].filter((id) =>
        grants.has(id),
      );
      return {
        grantedConnectionIds: granted,
        derivedCredentials: granted.flatMap((connectionId) => {
          const key = grants.get(connectionId)?.derivedKey;
          return key ? [{ connectionId, key }] : [];
        }),
      };
    },

    async ungrantNewAgent(agentId) {
      await applyGrants(agentId, () => [], { forNewAgent: true });
    },

    async childScopesOf(agentId, connectionIds) {
      const asked = new Set(connectionIds);
      return scopesForChild(
        (await deps.repo.listAgentGrants(agentId)).filter((g) =>
          asked.has(g.connectionId),
        ),
      );
    },

    async updateAgentConnections(agentId, change, opts): Promise<void> {
      const revoked = new Set(change.revoke);
      await applyGrants(
        agentId,
        (current) => [
          ...current.filter((id) => !revoked.has(id)),
          ...change.grant,
        ],
        opts ?? {},
      );
    },

    async setPreferredConnection(
      agentId: string,
      connectionId: string,
    ): Promise<void> {
      const conn = await deps.repo.get(connectionId, deps.ownerId);
      if (!conn) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "connection not found",
        });
      }
      await deps.connectionLock(agentGrantLockKey(agentId), async () => {
        const granted = await deps.repo.listConnectionsForAgent(agentId);
        if (!granted.some((c) => c.id === connectionId)) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "connection is not granted to this agent",
          });
        }
        const group = preferenceGroupOf(conn.contributions);
        const siblings = granted
          .filter(
            (c) =>
              c.id !== connectionId &&
              group !== undefined &&
              preferenceGroupOf(c.contributions) === group,
          )
          .map((c) => c.id);
        await deps.repo.setPreferred(agentId, connectionId, siblings);
        securityLog("info", "connection.preferred_set", {
          category: "authz-list",
          actor: deps.grantCheck.principal.id,
          actorKind: deps.grantCheck.principal.kind,
          agentId,
          target: connectionId,
          result: "success",
          detail: { group, cleared: siblings },
        });
        const owned = await deps.repo.listByOwner(deps.ownerId);
        await deps.fanOut.apply({
          agentId,
          ownerId: deps.ownerId,
          grantedConnections: granted,
          allOwnerConnectionIds: new Set(owned.map((c) => c.id)),
        });
      });
    },

    async createFromTemplate(input, policy, platform): Promise<string> {
      const template = deps.templates.get(input.templateId);
      if (!template) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `unknown template ${input.templateId}`,
        });
      }
      if (isDamConnection(template.id) && platform === undefined) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: `The platform mints this Connection's credential, so it can be neither connected nor changed by hand.`,
        });
      }
      let sharedKbInputs: Record<string, string> = {};
      let connectionName = input.name;
      if (
        template.id === SHARED_KB_TEMPLATE_ID &&
        input.authKind === "header"
      ) {
        const parsed = parseKbShareString(input.value);
        if (!parsed) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "that does not look like a share link — expected a kbshare_… string",
          });
        }
        const share = await deps.resolveKbShare(parsed.shareId, parsed.secret);
        if (!share?.reachable) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message:
              "unknown or revoked share link — ask the knowledge base owner for a current one",
          });
        }
        sharedKbInputs = {
          [SHARE_AGENT_INPUT_KEY]: share.agentId,
          ...(share.name ? { [SHARE_NAME_INPUT_KEY]: share.name } : {}),
        };
        connectionName = `kb-${share.agentId}`;
        const sharedKb = (await deps.repo.listByOwner(deps.ownerId)).filter(
          (c) => c.templateId === SHARED_KB_TEMPLATE_ID,
        );
        const existing = sharedKb.find(
          (c) => rememberedInput(c, SHARE_AGENT_INPUT_KEY) === share.agentId,
        );
        if (existing) {
          const repointed = await repointSharedKb(
            existing,
            parsed,
            sharedKbInputs,
          );
          if (repointed) return existing.id;
        }
        if (sharedKb.length >= maxSharedKbConnections) {
          throw new TRPCError({
            code: "TOO_MANY_REQUESTS",
            message: `Maximum ${maxSharedKbConnections} shared knowledge bases per account — remove one first.`,
          });
        }
      }
      const effectiveInput = await applyFamilyCreds(template, input);
      const built = await rejectIfInvalid(() =>
        buildConnection(
          template,
          effectiveInput,
          (purpose) =>
            deps.secretStore.mintRef({ owner: deps.ownerId, purpose }),
          deps.oauthCallbackUrl,
          deps.brandName,
        ),
      );

      const isParent = splitsIntoParent(template.id, built.auth.kind);
      if (isParent && effectiveInput.authKind === "github-app")
        refuseScopeOnInstallation(effectiveInput);

      const id = input.id ?? `conn-${randomBytes(6).toString("hex")}`;
      const contributions = built.contributions.map((c): Contribution =>
        c.kind === "mcp-entry" ? { ...c, name: connectionName } : c,
      );
      assertNotInstallHost(template.id, contributions);
      const secretPath = connectionSecretPath(built.auth);

      let auth =
        isParent &&
        (built.auth.kind === "oauth" || built.auth.kind === "github-app")
          ? withoutScope(built.auth)
          : built.auth;
      if (input.toolMode !== undefined) {
        assertToolModeOffered(
          { name: connectionName, auth, contributions },
          input.toolMode,
        );
      }
      const toolAccess: ConnectionToolAccessRecord | null = isMcpConnection({
        contributions,
      })
        ? {
            mode: input.toolMode ?? template.defaultToolMode ?? "allow-all",
            tools: null,
            listedAt: null,
            listError: null,
          }
        : null;
      const mintFirstToken = async (
        current: TokenAuth,
        credential: {
          field: "client_secret" | "private_key";
          missing: string;
          grant: string;
        },
        mint: (
          secret: string,
        ) => Promise<{ accessToken: string; expiresAt?: number }>,
      ): Promise<TokenAuth> => {
        const secret = secretPath
          ? built.secrets.get(secretPath)?.[credential.field]
          : undefined;
        if (!secretPath || !secret) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `template ${template.id}: missing ${credential.missing}`,
          });
        }
        const minted = await rejectIfInvalid(() => mint(secret));
        const next: TokenAuth = {
          ...current,
          connectedAt: Math.floor(Date.now() / 1000),
          expiresAt: minted.expiresAt,
        };
        built.secrets.set(secretPath, {
          ...(built.secrets.get(secretPath) ?? {}),
          access_token: minted.accessToken,
          ...buildConnectionSdsFields(contributions, minted.accessToken),
        });
        securityLog("info", "oauth.token_mint", {
          category: "credential",
          actor: deps.ownerId,
          actorKind: "user",
          target: id,
          result: "success",
          detail: { templateId: template.id, grant: credential.grant },
        });
        return next;
      };

      if (auth.kind === "client-credentials") {
        const credentialsAuth = auth;
        auth = await mintFirstToken(
          credentialsAuth,
          {
            field: "client_secret",
            missing: "clientSecret",
            grant: "client_credentials",
          },
          (clientSecret) =>
            mintClientCredentialsToken(deps.oauthEngine, {
              connectionRef: `connection:${id}:${template.id}`,
              auth: credentialsAuth,
              clientSecret,
            }),
        );
      }

      let appCheck: CredentialCheck | null = null;
      if (auth.kind === "github-app" && isParent) {
        const appAuth = auth;
        const privateKeyPem = secretPath
          ? built.secrets.get(secretPath)?.["private_key"]
          : undefined;
        if (!privateKeyPem) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `template ${template.id}: missing privateKey`,
          });
        }
        const connectionRef = `connection:${id}:${template.id}`;
        const minted = await rejectIfInvalid(() =>
          mintGitHubAppToken(deps.githubAppEngine, {
            connectionRef,
            auth: appAuth,
            privateKeyPem,
          }),
        );
        try {
          appCheck = stampCheck(
            template.id,
            id,
            await describeGitHubAppToken(deps.githubAppEngine, {
              connectionRef,
              auth: appAuth,
              privateKeyPem,
              accessToken: minted.accessToken,
            }),
          );
        } finally {
          await deps.githubAppEngine.revokeInstallationToken({
            apiBaseUrl: appAuth.apiBaseUrl,
            accessToken: minted.accessToken,
          });
        }
        auth = { ...appAuth, connectedAt: Math.floor(Date.now() / 1000) };
      } else if (auth.kind === "github-app") {
        const appAuth = auth;
        let minted: { privateKeyPem: string; accessToken: string } | undefined;
        auth = await mintFirstToken(
          appAuth,
          {
            field: "private_key",
            missing: "privateKey",
            grant: "github_app_installation",
          },
          async (privateKeyPem) => {
            const token = await mintGitHubAppToken(deps.githubAppEngine, {
              connectionRef: `connection:${id}:${template.id}`,
              auth: appAuth,
              privateKeyPem,
            });
            minted = { privateKeyPem, accessToken: token.accessToken };
            return token;
          },
        );
        if (minted) {
          appCheck = stampCheck(
            template.id,
            id,
            await describeGitHubAppToken(deps.githubAppEngine, {
              connectionRef: `connection:${id}:${template.id}`,
              auth: appAuth,
              ...minted,
            }),
          );
        }
      }

      if (effectiveInput.authKind === "sigv4" && auth.kind === "sigv4") {
        await assertS3KeysAccepted(
          sigv4KeyPair(effectiveInput),
          {
            endpoint: s3EndpointOrigin(
              parseS3Endpoint(effectiveInput.endpoint),
            ),
            region: auth.region,
            ...(effectiveInput.bucket ? { bucket: effectiveInput.bucket } : {}),
          },
          id,
        );
      }

      const headerSecret =
        auth.kind === "header" && secretPath
          ? built.secrets.get(secretPath)
          : undefined;
      const headerValue = headerSecret?.["value"];
      const keyCheck = headerValue
        ? await assertProviderKeyAccepted(
            template.id,
            headerValue,
            id,
            contributions,
          )
        : null;
      const credentialCheck = headerValue
        ? await checkHeaderCredential(
            template.id,
            headerValue,
            id,
            contributions,
            headerSecret?.[UPSTREAM_CA_SECRET_FIELD],
          )
        : null;
      holdUnlessPassed(credentialCheck, policy);

      if (secretPath) {
        const injected = isParent ? [] : contributions;
        const placeholderSds = buildConnectionSdsFields(
          injected,
          CONNECTION_TOKEN_PLACEHOLDER,
        );
        await putConnectionSecret(
          { id, templateId: template.id, auth },
          secretPath,
          { ...placeholderSds, ...(built.secrets.get(secretPath) ?? {}) },
          injected,
        );
      }

      const record: Connection = {
        id,
        ownerId: deps.ownerId,
        templateId: template.id,
        name: connectionName,
        inputs: {
          ...(isParent
            ? withoutScopeInputs(recordedInputsOf(input))
            : recordedInputsOf(input)),
          ...sharedKbInputs,
          ...platform?.rememberedInputs,
          ...(keyCheck ? { [KEY_CHECK_INPUT_KEY]: keyCheck } : {}),
          ...(credentialCheck
            ? { [CREDENTIAL_CHECK_INPUT_KEY]: credentialCheck }
            : appCheck
              ? { [CREDENTIAL_CHECK_INPUT_KEY]: appCheck }
              : {}),
        },
        auth,
        contributions,
        ...(isParent ? { isParent: true as const } : {}),
        ...(toolAccess ? { toolAccess } : {}),
      };
      try {
        await deps.repo.insert(record);
      } catch (err) {
        if (secretPath) {
          await deps.secretStore.delete({ path: secretPath }).catch(() => {});
        }
        if (isUniqueViolation(err)) {
          throw new TRPCError({
            code: "CONFLICT",
            message:
              template.id === SHARED_KB_TEMPLATE_ID
                ? "This knowledge base is already connected."
                : `A connection named "${connectionName}" already exists. Names must be unique per user.`,
          });
        }
        throw err;
      }
      securityLog("info", "connection.create", {
        category: "credential",
        actor: deps.ownerId,
        actorKind: "user",
        target: id,
        result: "success",
        detail: { templateId: template.id, authKind: built.auth.kind },
      });
      if (built.auth.kind !== "oauth") {
        emit({
          type: EventType.ConnectionCreated,
          actorSub: deps.ownerId,
          connectionKey: id,
          templateId: template.id,
          kind: template.category === "mcp" ? "mcp" : "oauth_app",
        });
      }
      if (headerValue) {
        await recordAccountLabel(record, headerValue, deps);
      }
      if (record.auth.kind !== "oauth") await readToolsAfterConnect(record);
      return id;
    },

    async ensureDamConnection(): Promise<string | null> {
      const template = deps.templates.get(DAM_TEMPLATE_ID);
      if (!template || !deps.damKey) return null;
      const damKey = deps.damKey;
      return deps.connectionLock(
        `${DAM_TEMPLATE_ID}:${deps.ownerId}`,
        async () => {
          const owned = await deps.repo.listByOwner(deps.ownerId);
          const held = owned.find((c) => isDamConnection(c.templateId));
          if (held) return held.id;
          const name = firstFreeName(
            template.name,
            new Set(owned.map((c) => c.name)),
          );
          let minted: { id: string; plaintext: string };
          try {
            minted = await damKey.mint();
          } catch (err) {
            securityLog("warn", "connection.dam_key_mint_failed", {
              category: "credential",
              actor: deps.ownerId,
              actorKind: "user",
              result: "failure",
              reason: err instanceof Error ? err.message : "unknown",
            });
            return null;
          }
          const connectionId = `conn-${randomBytes(6).toString("hex")}`;
          if (!(await queueDamKey(minted.id, connectionId)))
            throw new TRPCError({
              code: "INTERNAL_SERVER_ERROR",
              message: `The key this Connection needs could not be recorded, so nothing was made: try again in a moment.`,
            });
          try {
            const created = await service.createFromTemplate(
              {
                id: connectionId,
                templateId: DAM_TEMPLATE_ID,
                name,
                authKind: "header",
                value: minted.plaintext,
              },
              undefined,
              { rememberedInputs: { [DAM_KEY_INPUT]: minted.id } },
            );
            await damKey.ledger.settle(minted.id).catch(() => {});
            return created;
          } catch (err) {
            await settleQueuedDamKey(minted.id);
            throw withoutKeyMaterial(err, minted.plaintext);
          }
        },
      );
    },

    async rotateDamConnection(id: string): Promise<void> {
      const conn = await deps.repo.get(id, deps.ownerId);
      if (!conn) throw new TRPCError({ code: "NOT_FOUND" });
      if (!isDamConnection(conn.templateId) || conn.auth.kind !== "header") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Only this install's own Connection is rotated this way.",
        });
      }
      const damKey = deps.damKey;
      if (!damKey) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "This api-server cannot mint the key this Connection uses.",
        });
      }
      await deps.connectionLock(`dam-key:${id}`, async () => {
        const current = await deps.repo.get(id, deps.ownerId);
        if (!current || current.auth.kind !== "header") {
          throw new TRPCError({ code: "NOT_FOUND" });
        }
        const previous = rememberedInput(current, DAM_KEY_INPUT);
        const previousValue = await deps.secretStore
          .getField(current.auth.valueRef)
          .catch(() => null);
        const minted = await damKey.mint();
        if (!(await queueDamKey(minted.id, current.id)))
          throw new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: `The new key could not be recorded, so the old one is still in use: try again in a moment.`,
          });
        try {
          await rotateHeaderValue(current, current.auth, minted.plaintext);
          await deps.repo.adoptDamKey({
            id: current.id,
            ownerSub: deps.ownerId,
            keyId: minted.id,
            previousKeyId: previous,
          });
        } catch (err) {
          /* UNIT_BOUNDARY_DESCRIPTION: the Secret may already hold the new key, so it is put back before that key is revoked: a failed rotation leaves the Connection working on the key it had, never holding one that no longer authenticates. A restore that fails is reported rather than hidden — the Connection is then broken until it is rotated again. */
          if (previousValue !== null) {
            await rotateHeaderValue(current, current.auth, previousValue).catch(
              (restoreErr: unknown) => {
                securityLog("warn", "connection.dam_key_restore_failed", {
                  category: "credential",
                  actor: deps.ownerId,
                  actorKind: "user",
                  target: current.id,
                  result: "failure",
                  reason:
                    restoreErr instanceof Error
                      ? restoreErr.message
                      : "unknown",
                });
              },
            );
          }
          await settleQueuedDamKey(minted.id);
          throw withoutKeyMaterial(err, minted.plaintext);
        }
        await damKey.ledger.settle(minted.id).catch(() => {});
        if (previous !== null) await settleQueuedDamKey(previous);
      });
      securityLog("info", "connection.dam_key_rotated", {
        category: "credential",
        actor: deps.ownerId,
        actorKind: "user",
        target: id,
        result: "success",
        detail: { templateId: DAM_TEMPLATE_ID },
      });
    },

    async discoverMcp(input): Promise<{ auth: "oauth" | "none" }> {
      const url = new URL(input.url);
      if (url.username !== "" || url.password !== "") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "MCP URL must not contain embedded credentials",
        });
      }
      try {
        const meta = await discoverMcpAuth(url);
        return {
          auth:
            meta && oauthClientSource(meta, deps.oauthCallbackUrl)
              ? "oauth"
              : "none",
        };
      } catch (err) {
        if (err instanceof DiscoveryEndpointCredentialsError) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: err.message,
          });
        }
        return { auth: "none" };
      }
    },

    probeClusterCa(input) {
      return probeClusterCa(input.host);
    },

    async probeGitHubAppInstallation(input) {
      const template = deps.templates.get(input.templateId);
      if (!template || template.authKind !== "github-app") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This template does not use a GitHub App installation.",
        });
      }
      return rejectIfInvalid(async () => {
        const { apiBaseUrl } = gitHubAppApiBase(template, input.host);
        const privateKeyPem = normalizePrivateKeyPem(input.privateKey);
        return deps.githubAppEngine.readInstallation({
          id: `template:${template.id}`,
          appId: input.appId,
          installationId: input.installationId,
          privateKeyPem,
          apiBaseUrl,
        });
      });
    },

    async probeGitHubAppInstallationForConnection(input) {
      const { conn, auth } = await requireGitHubAppConnection(
        input.connectionId,
      );
      const privateKeyPem = await readPrivateKey(auth);
      return rejectIfInvalid(() =>
        deps.githubAppEngine.readInstallation({
          id: `connection:${conn.id}:${conn.templateId}`,
          appId: auth.appId,
          installationId: auth.installationId,
          privateKeyPem,
          apiBaseUrl: auth.apiBaseUrl,
        }),
      );
    },

    async moveToHost(input) {
      const conn = await deps.repo.get(input.id, deps.ownerId);
      if (!conn) throw new TRPCError({ code: "NOT_FOUND" });
      const template = deps.templates.get(conn.templateId);
      if (
        conn.templateId !== "github-enterprise" ||
        conn.auth.kind !== "oauth" ||
        template?.authKind !== "oauth"
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Only a GitHub Enterprise sign-in moves to another host.",
        });
      }
      if (conn.parentId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "This connection follows the GitHub sign-in it was made from. Move the sign-in.",
        });
      }
      const to = hostnameOf(input.host);
      if (!isHostChoice(template, to)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `${to} is not a GitHub Enterprise host this platform offers.`,
        });
      }
      const app = operatorAppFor(template, to);
      if (!app.clientId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `No GitHub app is registered for ${to}.`,
        });
      }
      const clientId = app.clientId;
      const { children, rehosted, from } = await deps.connectionLock(
        connectionRefreshLockKey(conn.id),
        async () => {
          const fresh = await deps.repo.get(conn.id, deps.ownerId);
          if (fresh?.auth.kind !== "oauth") {
            return { children: [], rehosted: 0, from: undefined };
          }
          const kids = fresh.isParent
            ? await deps.repo.listChildren(fresh.id)
            : [];
          let count = 0;
          for (const c of [fresh, ...kids]) {
            if (
              c.auth.kind !== "oauth" ||
              (c.auth.host && hostnameOf(c.auth.host) === to)
            ) {
              continue;
            }
            await rehost(c, c.auth, to, { ...app, clientId }, template);
            count++;
          }
          return { children: kids, rehosted: count, from: fresh.auth.host };
        },
      );
      if (rehosted === 0) return;

      const moved = [conn, ...children];
      const agents = [
        ...new Set(
          (
            await Promise.all(
              moved.map((c) => deps.repo.listAgentsForConnection(c.id)),
            )
          ).flat(),
        ),
      ];
      if (agents.length > 0) {
        const owned = await deps.repo.listByOwner(deps.ownerId);
        await fanOutToAgents(
          conn.id,
          agents,
          new Set(owned.map((c) => c.id)),
          "connection.move_host.fanout_failed",
        );
      }
      securityLog("info", "connection.move_host", {
        category: "credential",
        actor: deps.ownerId,
        actorKind: "user",
        target: conn.id,
        result: "success",
        detail: {
          templateId: conn.templateId,
          from: from ?? null,
          to,
          connectionsMoved: rehosted,
        },
      });
    },

    async probeGitHubUserTokenForConnection(input) {
      const opts = await userInstallationsReadOf(input.connectionId);
      return rejectIfInvalid(() =>
        deps.githubAppEngine.readUserInstallations(opts),
      );
    },

    async listGitHubAppInstallations(input) {
      const opts = await userInstallationsReadOf(input.connectionId);
      return rejectIfInvalid(() =>
        deps.githubAppEngine.listUserInstallationAccounts(opts),
      );
    },

    async setToolMode(input) {
      const conn = await deps.repo.get(input.id, deps.ownerId);
      if (!conn) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "connection not found",
        });
      }
      await setToolMode(conn, input.mode);
    },

    async resetToolAnswer(input) {
      const conn = await deps.repo.get(input.connectionId, deps.ownerId);
      if (!conn) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "connection not found",
        });
      }
      const held = (await deps.repo.listAgentGrants(input.agentId)).some(
        (g) => g.connectionId === conn.id,
      );
      if (!held) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "connection is not granted to this agent",
        });
      }
      const reset = await deps.repo.resetToolAnswer(
        conn.id,
        input.agentId,
        input.rule,
      );
      if (!reset) return;
      securityLog("info", "connection.tool_answer_reset", {
        category: "authz-list",
        actor: deps.ownerId,
        actorKind: "user",
        agentId: input.agentId,
        target: conn.id,
        result: "success",
        reason: "ask-again",
        detail: loggedAnswer(reset),
      });
    },

    async setGrantToolAccess(input) {
      const conn = await deps.repo.get(input.connectionId, deps.ownerId);
      if (!conn) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "connection not found",
        });
      }
      if (!mcpServerOf(conn)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `The connection "${conn.name}" has no MCP server whose requests the platform reads, so it has no tool access to set: only an MCP server connected with a credential has one.`,
        });
      }
      const long = Object.keys(input.access.overrides).find(
        (tool) => tool.length === 0 || tool.length > MAX_TOOL_NAME_LENGTH,
      );
      if (long !== undefined) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `A tool name in the tool access must have 1 to ${MAX_TOOL_NAME_LENGTH} characters.`,
        });
      }
      const template = deps.templates.get(conn.templateId);
      const operations = toolOperationsOf(template);
      const unknown = operationRulesOf(input.access).find(
        ({ tool, operation }) =>
          !operations.operationsOfTool(tool).includes(operation),
      );
      if (unknown !== undefined) {
        const known = operations.operationsOfTool(unknown.tool);
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            known.length === 0
              ? `The tool "${unknown.tool.slice(0, MAX_TOOL_NAME_LENGTH)}" has no operations to set a rule for.`
              : `The tool "${unknown.tool}" has no operation "${unknown.operation.slice(0, MAX_TOOL_NAME_LENGTH)}"; its operations are ${known.join(", ")}.`,
        });
      }
      const access = normalizedAccess(input.access);
      const overCap = (a: GrantToolAccess) =>
        Object.keys(a.overrides).length + operationRulesOf(a).length >
        MAX_TOOL_ACCESS_OVERRIDES;
      if (
        overCap(access) ||
        (input.startedFrom && overCap(input.startedFrom))
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `The tool access can name at most ${MAX_TOOL_ACCESS_OVERRIDES} tools and operations with a rule of their own.`,
        });
      }
      const notGranted = () =>
        new TRPCError({
          code: "BAD_REQUEST",
          message: "connection is not granted to this agent",
        });
      const held = (await deps.repo.listAgentGrants(input.agentId)).find(
        (g) => g.connectionId === conn.id,
      );
      if (!held) throw notGranted();
      if (limitsToolCalls(access)) await restampBeforeLimiting(conn.id);
      const answeredBefore = (
        await deps.repo.listToolAnswers(input.agentId)
      ).filter((answer) => answer.connectionId === conn.id);
      const written = await deps.repo.setGrantToolAccess(
        conn.id,
        input.agentId,
        access,
        deps.ownerId,
        readToolsOf(conn, template),
        {
          chosen: input.chosen ?? [],
          resetToDescription: input.resetToDescription ?? [],
        },
        input.startedFrom,
      );
      if (written === "not-granted") throw notGranted();
      if (written === "changed") {
        throw new TRPCError({
          code: "CONFLICT",
          message:
            "The tool access changed since you opened it. Review it and save again.",
        });
      }
      const answeredAfter = new Set(
        (await deps.repo.listToolAnswers(input.agentId)).map(
          (answer) => answer.ruleId,
        ),
      );
      for (const cleared of answeredBefore) {
        if (answeredAfter.has(cleared.ruleId)) continue;
        securityLog("info", "connection.tool_answer_reset", {
          category: "authz-list",
          actor: deps.ownerId,
          actorKind: "user",
          agentId: input.agentId,
          target: conn.id,
          result: "success",
          reason: "mode-changed",
          detail: loggedAnswer(cleared),
        });
      }
      securityLog("info", "connection.grant_access_update", {
        category: "authz-list",
        actor: deps.ownerId,
        actorKind: "user",
        agentId: input.agentId,
        target: conn.id,
        result: "success",
        detail: {
          templateId: conn.templateId,
          from: loggedAccess(
            grantAccessOf(
              { connection: conn, toolAccess: held.toolAccess, channels: null },
              template,
            ),
          ),
          to: loggedAccess(access),
        },
      });
    },

    async setGrantChannels(input) {
      if (!(await deps.isOwnedAgent(input.agentId))) {
        securityLog("warn", "authz.owner_mismatch", {
          category: "authz",
          actor: deps.ownerId,
          actorKind: "user",
          agentId: input.agentId,
          decision: "deny",
          reason: "agent-not-owned",
          detail: { surface: "connection.grant_channels_set" },
        });
        throw new TRPCError({ code: "NOT_FOUND", message: "agent not found" });
      }
      const conn = await deps.repo.get(input.connectionId, deps.ownerId);
      if (!conn) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "connection not found",
        });
      }
      if (!deps.templates.get(conn.templateId)?.toolAccess?.channelReads) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `The connection "${conn.name}" cannot be limited to some Slack channels: only a Slack Account can be, because only it names the tools that read one channel and the argument that names it.`,
        });
      }
      if (!mcpServerOf(conn)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `The connection "${conn.name}" has no MCP server whose requests the platform reads, so it cannot be limited to some Slack channels.`,
        });
      }
      const channels =
        input.channels === null ? null : [...new Set(input.channels)];
      if (channels !== null) {
        const listed = await slackChannelsOf(conn);
        const known = new Set(listed.channels.map((channel) => channel.id));
        const missing = channels.filter((id) => !known.has(id)).length;
        if (missing > 0) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: `The connection "${conn.name}" cannot read ${missing} of the ${channels.length} channels picked, so nothing was changed. Pick them again from the channel list.`,
          });
        }
      }
      const notGranted = () =>
        new TRPCError({
          code: "BAD_REQUEST",
          message: "connection is not granted to this agent",
        });
      /*
       * UNIT_BOUNDARY_DESCRIPTION: the Secret asks for request bodies before the grant lock is taken, since the restamp takes the Connection's refresh lock and no two locks are held at once on this path; a restamp whose write is then refused costs nothing. The grant and the limit are then written under the Agent's grant lock, the one a revoke takes, so a revoke cannot slip between the read that finds no grant and the write that creates it.
       */
      if (channels !== null) await restampBeforeLimiting(conn.id);
      const starting =
        channels === null
          ? new Map<string, GrantToolAccess | null>()
          : await initialAccessFor(
              await deps.repo.listByOwner(deps.ownerId),
              input.agentId,
              null,
            );
      const boundary = await grantBoundary(
        deps.grantCheck,
        deps.signedIn,
        input.agentId,
      );
      await deps.connectionLock(agentGrantLockKey(input.agentId), async () => {
        const held = (await deps.repo.listAgentGrants(input.agentId)).find(
          (g) => g.connectionId === conn.id,
        );
        if (!held && channels === null) throw notGranted();
        if (!held) {
          await writeGrantSet({
            agentId: input.agentId,
            desiredFrom: (current) => [...current, conn.id],
            scopes: new Map(),
            asOwner: undefined,
            issued: new Map(),
            touched: new Set(),
            starting,
            channels: new Map([[conn.id, channels!]]),
            boundary,
            project: true,
          });
        }
        if (
          !(await deps.repo.setGrantChannels(conn.id, input.agentId, channels))
        )
          throw notGranted();
        securityLog("info", "connection.grant_channels_update", {
          category: "authz-list",
          actor: deps.ownerId,
          actorKind: "user",
          agentId: input.agentId,
          target: conn.id,
          result: "success",
          detail: {
            templateId: conn.templateId,
            from: held?.channels?.length ?? null,
            to: channels === null ? null : channels.length,
          },
        });
      });
    },

    async listSlackChannels(input): Promise<SlackChannelChoices> {
      const conn = await deps.repo.get(input.connectionId, deps.ownerId);
      if (!conn) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "connection not found",
        });
      }
      return slackChannelsOf(conn);
    },

    async setGrantScope(input) {
      const conn = await deps.repo.get(input.connectionId, deps.ownerId);
      if (!conn) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "connection not found",
        });
      }
      assertScopable(conn, input.scope);
      if (
        input.scope === null &&
        isDamConnection(conn.templateId) &&
        (await deps.parentOf(input.agentId)) !== null
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "A sub-agent, and an agent that took its connections from another agent, always acts as itself on this install.",
        });
      }
      const scope = await describedScope(conn, input.scope);
      const held = (await deps.repo.listAgentGrants(input.agentId)).find(
        (g) => g.connectionId === conn.id,
      );
      if (!held) {
        if (scope === null) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "connection is not granted to this agent",
          });
        }
        await applyGrants(input.agentId, (current) => [...current, conn.id], {
          scopes: new Map([[conn.id, scope]]),
        });
        securityLog("info", "connection.grant_scope_update", {
          category: "authz-list",
          actor: deps.ownerId,
          actorKind: "user",
          agentId: input.agentId,
          target: conn.id,
          result: "success",
          detail: { from: "not granted", to: scope },
        });
        return;
      }
      const owned = new Set(
        (await deps.repo.listByOwner(deps.ownerId)).map((c) => c.id),
      );
      await scopeGrant(conn, input.agentId, scope, owned);
      securityLog("info", "connection.grant_scope_update", {
        category: "authz-list",
        actor: deps.ownerId,
        actorKind: "user",
        agentId: input.agentId,
        target: conn.id,
        result: "success",
        detail: { from: held.scope, to: scope },
      });
    },

    async refreshTools(input) {
      const conn = await deps.repo.get(input.id, deps.ownerId);
      if (!conn) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "connection not found",
        });
      }
      const stored = await toolList.read(conn);
      const view = stored
        ? toolAccessView(
            { ...conn, toolAccess: stored },
            deps.templates.get(conn.templateId),
          )
        : null;
      if (!view) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `The connection "${conn.name}" has no MCP server whose tools the platform reads: only an MCP server connected with a credential has one.`,
        });
      }
      return view;
    },
  };

  const managedProviders: readonly ManagedProvider[] = [
    {
      templateId: CURVE_BENDER_DEPLOYMENT_TEMPLATE_ID,
      name: displayNameForTemplate(CURVE_BENDER_DEPLOYMENT_TEMPLATE_ID)!,
      key: deps.curveBenderDeploymentKey ?? null,
      refusal:
        "This provider is managed by the deployment, so it can be neither connected nor changed by hand.",
    },
    ...REMOVED_PROVIDER_TEMPLATE_IDS.map((templateId): ManagedProvider => ({
      templateId,
      name: templateId,
      key: null,
      refusal:
        "This provider is no longer part of the platform, so it can be neither connected nor changed by hand.",
    })),
  ];

  const isManaged = (c: Connection) =>
    managedProviders.some((p) => p.templateId === c.templateId);

  async function managedState(provider: ManagedProvider) {
    const template = deps.templates.get(provider.templateId);
    const { key } = provider;
    const wanted = template !== null && key !== null;
    const owned = await deps.repo.listByOwner(deps.ownerId);
    const held = owned.filter((c) => c.templateId === provider.templateId);
    const [keep] = wanted ? held.filter((c) => c.auth.kind === "header") : [];
    const remove = held.filter((c) => c !== keep);
    const name = managedConnectionName(
      provider.name,
      new Set(
        owned
          .filter((c) => c.templateId !== provider.templateId)
          .map((c) => c.name),
      ),
    );
    const stored =
      keep?.auth.kind === "header"
        ? await deps.secretStore.get(keep.auth.valueRef)
        : null;
    const rotated =
      keep?.auth.kind === "header" &&
      stored?.[keep.auth.valueRef.field] !== key;
    const stale =
      keep !== undefined &&
      (keep.name !== name ||
        rotated ||
        !isDeepStrictEqual(keep.contributions, template?.contributions));
    return {
      owned,
      template: wanted ? template : null,
      key,
      keep,
      remove,
      name,
      rotated,
      settled: !remove.length && (!wanted || (keep !== undefined && !stale)),
    };
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: a deployment-owned provider is one Connection
   * per user: it exists while the deployment configures it, follows the
   * deployment's current key and name, and is removed otherwise, never
   * through the user's own create or delete. A listing and the boot sweep can
   * reconcile at once, on any replica, so the key and the user's Connections
   * are read only under one per-owner lock: whichever runs last sees the last
   * key. Its Secret holds a copy of the deployment's key and is rewritten
   * whole when the key changes or when the template's Contributions move,
   * since those name the hosts the gateway injects on.
   */
  async function reconcileManagedProvider(
    provider: ManagedProvider,
  ): Promise<void> {
    await deps.connectionLock(
      `${provider.templateId}:${deps.ownerId}`,
      async () => {
        const { owned, template, key, keep, remove, name, rotated } =
          await managedState(provider);
        for (const conn of remove) await service.deleteConnection(conn.id);
        if (!template || key === null) return;
        if (!keep) {
          await service.createFromTemplate({
            templateId: provider.templateId,
            name,
            authKind: "header",
            value: key,
          });
          return;
        }
        if (keep.name !== name) await deps.repo.updateName(keep.id, name);
        const moved = !isDeepStrictEqual(
          keep.contributions,
          template.contributions,
        );
        if ((moved || rotated) && keep.auth.kind === "header") {
          await putConnectionSecret(
            keep,
            keep.auth.valueRef.path,
            {
              value: key,
              ...buildConnectionSdsFields(template.contributions, key),
            },
            template.contributions,
          );
          if (moved) {
            await deps.repo.updateContributions(
              keep.id,
              template.contributions,
            );
          }
          await fanOutToAgents(
            keep.id,
            await deps.repo.listAgentsForConnection(keep.id),
            new Set(owned.map((c) => c.id)),
            "connection.update.fanout_failed",
          );
          if (providerTypeForTemplateId(keep.templateId) !== null)
            await relistOnAgents(keep.id);
        }
      },
    );
  }

  async function reconcileManagedConnections(): Promise<void> {
    for (const provider of managedProviders)
      await reconcileManagedProvider(provider);
  }

  async function toolRuleTargets(agentId: string): Promise<ToolRuleTarget[]> {
    const [granted, origins] = await Promise.all([
      deps.repo.listGrantedConnections(agentId),
      deps.repo.listToolRuleOrigins(agentId),
    ]);
    return granted.flatMap(({ connection }) => {
      const server = mcpServerOf(connection);
      if (!server) return [];
      const tools = connection.toolAccess?.tools ?? null;
      const ofConnection = toolOperationsOf(
        deps.templates.get(connection.templateId),
      );
      const operations = Object.fromEntries(
        (tools ?? []).flatMap((tool) => {
          const ops = ofConnection.operationsOfTool(tool.name);
          return ops.length > 0 ? [[tool.name, ops] as const] : [];
        }),
      );
      return [
        {
          connection: connection.id,
          name: connection.name,
          template: connection.templateId,
          host: server.host,
          tools: tools
            ? tools.map(({ name, readOnly, description }) => ({
                name,
                readOnly,
                ...(description !== undefined ? { description } : {}),
              }))
            : null,
          operations,
          rules: origins.flatMap((row) =>
            row.connectionId === connection.id && row.rule && "tool" in row.rule
              ? [
                  {
                    tool: row.rule.tool,
                    operation:
                      "operation" in row.rule ? row.rule.operation : null,
                    mode: row.mode,
                    origin: row.origin,
                    reason: row.reason,
                  },
                ]
              : [],
          ),
        },
      ];
    });
  }

  async function setDescriptionToolRules(input: {
    agentId: string;
    connectionId: string;
    rules: readonly DescriptionToolRule[];
  }): Promise<DescriptionRulesWrite> {
    const conn = await deps.repo.get(input.connectionId, deps.ownerId);
    if (!conn)
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "connection not found",
      });
    if (!mcpServerOf(conn))
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `The connection "${conn.name}" has no MCP server whose requests the platform reads, so it has no tool rules to set.`,
      });
    if (input.rules.length > MAX_TOOL_ACCESS_OVERRIDES)
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: `A description can set at most ${MAX_TOOL_ACCESS_OVERRIDES} tool rules of one Connection.`,
      });
    const template = deps.templates.get(conn.templateId);
    const operations = toolOperationsOf(template);
    const seen = new Set<string>();
    for (const rule of input.rules) {
      if (rule.tool.length === 0 || rule.tool.length > MAX_TOOL_NAME_LENGTH)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `A tool name in the tool rules must have 1 to ${MAX_TOOL_NAME_LENGTH} characters.`,
        });
      if (
        rule.reason.trim().length === 0 ||
        rule.reason.length > MAX_DESCRIPTION_REASON_LENGTH
      )
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `The reason of the rule of "${rule.tool}" must have 1 to ${MAX_DESCRIPTION_REASON_LENGTH} characters.`,
        });
      const known = operations.operationsOfTool(rule.tool);
      if (rule.operation !== null && !known.includes(rule.operation))
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            known.length === 0
              ? `The tool "${rule.tool}" has no operations to set a rule for.`
              : `The tool "${rule.tool}" has no operation "${rule.operation.slice(0, MAX_TOOL_NAME_LENGTH)}"; its operations are ${known.join(", ")}.`,
        });
      const scope = `${rule.tool}\n${rule.operation ?? ""}`;
      if (seen.has(scope))
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `The tool rules name ${rule.operation === null ? `the tool "${rule.tool}"` : `the ${rule.operation} operation of the tool "${rule.tool}"`} twice.`,
        });
      seen.add(scope);
    }
    const notGranted = () =>
      new TRPCError({
        code: "NOT_FOUND",
        message: "connection is not granted to this agent",
      });
    const held = (await deps.repo.listAgentGrants(input.agentId)).find(
      (g) => g.connectionId === conn.id,
    );
    if (!held) throw notGranted();
    const before = grantAccessOf(
      { connection: conn, toolAccess: held.toolAccess, channels: null },
      template,
    );
    await restampBeforeLimiting(conn.id);
    const answeredBefore = (
      await deps.repo.listToolAnswers(input.agentId)
    ).filter((answer) => answer.connectionId === conn.id);
    const written = await deps.repo.writeDescriptionToolRules(
      conn.id,
      input.agentId,
      input.rules,
      {
        actor: DESCRIPTION_RULES_ACTOR,
        ...descriptionGroupsOf(conn, template),
      },
    );
    if (!written) throw notGranted();
    const answeredAfter = new Set(
      (await deps.repo.listToolAnswers(input.agentId)).map(
        (answer) => answer.ruleId,
      ),
    );
    for (const cleared of answeredBefore) {
      if (answeredAfter.has(cleared.ruleId)) continue;
      securityLog("info", "connection.tool_answer_reset", {
        category: "authz-list",
        actor: DESCRIPTION_RULES_ACTOR,
        actorKind: "system",
        agentId: input.agentId,
        target: conn.id,
        result: "success",
        reason: "description-changed",
        detail: loggedAnswer(cleared),
      });
    }
    const after =
      (await deps.repo.listAgentGrants(input.agentId)).find(
        (g) => g.connectionId === conn.id,
      )?.toolAccess ?? before;
    securityLog("info", "connection.grant_access_update", {
      category: "authz-list",
      actor: DESCRIPTION_RULES_ACTOR,
      actorKind: "system",
      agentId: input.agentId,
      target: conn.id,
      result: "success",
      reason: "from-description",
      detail: {
        templateId: conn.templateId,
        from: loggedAccess(before),
        to: loggedAccess(after),
        written: written.written,
        reworded: written.reworded,
        unchanged: written.unchanged,
        removed: written.removed,
        skipped: written.skipped.length,
      },
    });
    return written;
  }

  const refuseUserManaged = (templateId: string) =>
    new TRPCError({
      code: "FORBIDDEN",
      message: managedProviders.find((p) => p.templateId === templateId)!
        .refusal,
    });

  return {
    ...service,
    toolRuleTargets,
    setDescriptionToolRules,
    async listAndReconcileConnections() {
      try {
        for (const provider of managedProviders) {
          if ((await managedState(provider)).settled) continue;
          await reconcileManagedConnections();
          break;
        }
      } catch (err) {
        securityLog("warn", "connection.managed_provider_reconcile_failed", {
          category: "credential",
          actor: deps.ownerId,
          actorKind: "user",
          result: "failure",
          reason: err instanceof Error ? err.message : "unknown",
        });
      }
      return service.listConnections();
    },
    async createFromTemplate(input, policy) {
      if (managedProviders.some((p) => p.templateId === input.templateId)) {
        throw refuseUserManaged(input.templateId);
      }
      return service.createFromTemplate(input, policy);
    },
    async deleteConnection(id) {
      const conn = await deps.repo.get(id, deps.ownerId);
      if (conn && isManaged(conn)) {
        throw refuseUserManaged(conn.templateId);
      }
      return service.deleteConnection(id);
    },
    async update(id, credential, policy) {
      const conn = await deps.repo.get(id, deps.ownerId);
      if (conn && isManaged(conn)) {
        throw refuseUserManaged(conn.templateId);
      }
      return service.update(id, credential, policy);
    },
    reconcileManagedConnections,
    async askForRequestBodies(agentIds) {
      const held = new Set<string>();
      for (const agentId of agentIds)
        for (const grant of await deps.repo.listAgentGrants(agentId))
          held.add(grant.connectionId);
      for (const id of held) {
        const conn = await deps.repo.get(id, deps.ownerId);
        if (conn && mcpServerOf(conn) !== null) await restampBeforeLimiting(id);
      }
    },
    async grantPlatformDefaults(agentIds, environmentIds = []) {
      const id = await service.ensureDamConnection();
      const conn = id === null ? null : await deps.repo.get(id, deps.ownerId);
      if (!conn) return null;
      const grant = rememberedInput(conn, PLATFORM_DEFAULTS_INPUT) === null;
      const narrow =
        rememberedInput(conn, PLATFORM_CHILDREN_NARROWED_INPUT) === null;
      if (!grant && !narrow) return null;
      const owned = new Set(
        (await deps.repo.listByOwner(deps.ownerId)).map((c) => c.id),
      );
      const environments = new Set(environmentIds);
      let granted = 0;
      let narrowed = 0;
      let failed = 0;
      for (const agentId of [...agentIds, ...environmentIds]) {
        try {
          const held = (await deps.repo.listAgentGrants(agentId)).find(
            (g) => g.connectionId === conn.id,
          );
          if (held) {
            if (
              !narrow ||
              held.scope ||
              (await deps.parentOf(agentId)) === null
            )
              continue;
            await scopeGrant(conn, agentId, PLATFORM_OWN_SCOPE, owned);
            narrowed += 1;
            continue;
          }
          if (!grant || environments.has(agentId)) continue;
          /* UNIT_BOUNDARY_DESCRIPTION: a sub-agent gets no platform Connection by default: it holds one only when its parent did when it was made, or when someone granted it one by name. */
          if ((await deps.grantCheck.parentOf(agentId)) !== null) continue;
          await applyGrants(agentId, (current) => [...current, conn.id]);
          granted += 1;
        } catch (err) {
          failed += 1;
          getLogger().warn(
            { err, agentId, connectionId: conn.id },
            "connections: an agent did not get the platform connection as itself",
          );
        }
      }
      if (failed === 0) {
        const at = new Date().toISOString();
        await deps.repo.mergeInputs(conn.id, {
          ...(grant ? { [PLATFORM_DEFAULTS_INPUT]: at } : {}),
          ...(narrow ? { [PLATFORM_CHILDREN_NARROWED_INPUT]: at } : {}),
        });
      }
      return { granted, narrowed, failed };
    },

    async convertChildConnections() {
      const total: ChildConversionResult = {
        grants: 0,
        removed: 0,
        dropped: 0,
        unconvertible: 0,
      };
      for (const account of await deps.repo.listByOwner(deps.ownerId)) {
        if (!isGitHubParent(account)) continue;
        const lockKey =
          account.auth.kind === "github-app"
            ? gitHubAppMintLockKey(account.id)
            : connectionRefreshLockKey(account.id);
        const done = await deps.connectionLock(lockKey, () =>
          convertAccountChildren(account.id),
        );
        total.grants += done.grants;
        total.removed += done.removed;
        total.dropped += done.dropped;
        total.unconvertible += done.unconvertible;
      }
      return total;
    },

    async forgetAgentDerived(agentId, connectionIds) {
      for (const id of connectionIds) await releaseDerivedFor(id, agentId);
    },
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: whether GitHub refused to renew the derived credential a grant names, read from the mark on its record. */
function tokenRefused(conn: Connection, derivedKey: string | null): boolean {
  if (derivedKey === null || !("derived" in conn.auth)) return false;
  return (conn.auth.derived ?? []).some(
    (d) => d.key === derivedKey && d.inputs.refusedAt !== undefined,
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: the Secrets of the derived credentials recorded with a Connection, which go with it. */
function derivedSecretPathsOf(auth: Connection["auth"]): string[] {
  return "derived" in auth && auth.derived
    ? auth.derived.map((d) => d.valueRef.path)
    : [];
}

/* UNIT_BOUNDARY_DESCRIPTION: the scopes a set of grants holds, by Connection; a grant with no scope of its own is absent. */
function scopesOfGrants(
  grants: readonly { connectionId: string; scope: GrantScope | null }[],
): Map<string, GrantScope> {
  return new Map(
    grants.flatMap((g) =>
      g.scope ? [[g.connectionId, g.scope] as const] : [],
    ),
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: the Connections a set of grants holds with no scope of its own, so with the Connection's own credential. */
function unscopedOf(
  grants: readonly { connectionId: string; scope: GrantScope | null }[],
): Set<string> {
  return new Set(grants.filter((g) => !g.scope).map((g) => g.connectionId));
}

const PLATFORM_OWN_SCOPE: GrantScope = platformOwnScope();

/* UNIT_BOUNDARY_DESCRIPTION: the switches a scope grants the Agent's own key of the platform Connection, by id: none for any other scope. */
function keySwitchesOfScope(scope: GrantScope | null): readonly string[] {
  return scope?.kind === "platform" ? scope.switches : [];
}

function sameScope(a: GrantScope | null, b: GrantScope | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/* UNIT_BOUNDARY_DESCRIPTION: an error a failed mint or create is reported with, with the plaintext key taken out of it. Nothing on these paths should carry it, and the one that did would otherwise print it into the log the caller reports. */
function withoutKeyMaterial(err: unknown, secret: string): unknown {
  if (!(err instanceof Error) || secret.length === 0) return err;
  const redact = (text: string) => text.split(secret).join("[redacted]");
  if (err.message.includes(secret)) err.message = redact(err.message);
  if (typeof err.stack === "string") err.stack = redact(err.stack);
  return err;
}

function firstFreeName(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) if (!taken.has(`${base} ${n}`)) return `${base} ${n}`;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Connection names are unique per user, so a user
 * who already named a Connection after a deployment-owned provider would
 * block it forever; it takes the first free name of the provider, then the
 * provider followed by "LLM", then that numbered from 2, so every replica
 * picks the same.
 */
function managedConnectionName(base: string, taken: Set<string>): string {
  if (!taken.has(base)) return base;
  for (let n = 1; ; n++) {
    const name = n === 1 ? `${base} LLM` : `${base} LLM ${n}`;
    if (!taken.has(name)) return name;
  }
}

function githubAppScopeView(
  auth: Extract<Connection["auth"], { kind: "github-app" }>,
): { githubAppScope?: NonNullable<ConnectionView["githubAppScope"]> } {
  const scope = {
    ...(auth.repositories ? { repositories: auth.repositories } : {}),
    ...(auth.repositoryIds ? { repositoryIds: auth.repositoryIds } : {}),
    ...(auth.permissions ? { permissions: auth.permissions } : {}),
  };
  return Object.keys(scope).length > 0 ? { githubAppScope: scope } : {};
}

function reviveFailureReason(err: unknown): string {
  const rejection = tokenRejectionOf(err);
  if (rejection) {
    const code =
      rejection.oauthError && rejection.oauthError !== UNRECOGNIZED_OAUTH_ERROR
        ? rejection.oauthError
        : undefined;
    return code ?? `token endpoint status ${rejection.status ?? "unknown"}`;
  }
  return err instanceof Error ? err.name : "unknown";
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: a consumer's connection identifies the knowledge
 * base it reaches, not the share link it was pasted from — unsharing retires a
 * share id and re-sharing mints a fresh one, so keying on the link would leave
 * one dead row per re-share beside the live one. The knowledge base's agent is
 * therefore remembered on the connection and a link for a knowledge base
 * already connected re-points that same row. Its display name is remembered
 * the same way, because the owner's public name is only readable while the
 * share resolves and a row that stopped working must still say which knowledge
 * base it was, and it is refreshed only while the share is reachable, since
 * the public name is readable to the holder of a working secret and to nobody
 * else. Neither is the connection's own name: that is an internal slug the
 * view replaces with the public name whenever one is known and falls back to
 * otherwise. It is derived from the same agent, so it survives a re-share, and
 * being unique per owner it makes one connection per knowledge base a
 * constraint the store enforces rather than a rule the flow must remember. A
 * public name could not do that job: two owners may publish the same one, and
 * every rename would have to rewrite it.
 *
 * The agent is recorded by the same lookup that authorizes the create, so a
 * connection cannot exist without it — there is no later occasion to learn it,
 * because a share that stopped resolving never answers again.
 */
const SHARE_NAME_INPUT_KEY = "sharedKbName";
const SHARE_AGENT_INPUT_KEY = "sharedKbAgentId";

function rememberedInput(conn: Connection, key: string): string | null {
  const value = conn.inputs[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

const SCOPE_INPUT_KEYS = [
  "repositories",
  "repositoryIds",
  "permissions",
  "fullAccess",
];

function withoutScopeInputs(
  inputs: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(inputs).filter(([k]) => !SCOPE_INPUT_KEYS.includes(k)),
  );
}

function recordedInputsOf(input: {
  authKind: ConnectionCreateInput["authKind"];
  [k: string]: unknown;
}): Record<string, unknown> {
  const UNRECORDED_KEYS = [
    "value",
    "clientSecret",
    "privateKey",
    "accessKeyId",
    "secretAccessKey",
    "toolMode",
  ];
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (UNRECORDED_KEYS.includes(k)) continue;
    if (k === "host" && typeof v === "string" && v.trim() !== "") {
      const { host, port } = parseClusterEndpoint(v);
      out[k] = port ? `${host}:${port}` : host;
      continue;
    }
    out[k] = v;
  }
  return out;
}

function deriveStatus(conn: Connection): ConnectionView["status"] {
  switch (conn.auth.kind) {
    case "oauth":
      if (!conn.auth.connectedAt && !conn.auth.expiresAt) return "pending";
      return isExpiredAuth(conn.auth) ? "expired" : "active";
    case "client-credentials":
      return isExpiredAuth(conn.auth) ? "expired" : "active";
    case "github-app":
      return isExpiredAuth(conn.auth) ? "expired" : "active";
    case "header":
      return "active";
    case "sigv4":
      return "active";
    case "none":
      return "active";
  }
}

function isExpiredAuth(auth: {
  expiresAt?: number;
  refreshFailedAt?: number;
}): boolean {
  if (auth.refreshFailedAt !== undefined) return true;
  return (
    auth.expiresAt !== undefined &&
    auth.expiresAt < Math.floor(Date.now() / 1000)
  );
}

function connectionSecretPath(auth: Connection["auth"]): string | null {
  switch (auth.kind) {
    case "oauth":
    case "client-credentials":
    case "github-app":
      return auth.accessTokenRef.path;
    case "header":
      return auth.valueRef.path;
    case "sigv4":
      return auth.accessKeyIdRef.path;
    case "none":
      return null;
  }
}

function singleValueOf(credential: ConnectionCredentialUpdate): string {
  if (!("value" in credential) || !credential.value) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "This connection stores a single credential value, not a key pair.",
    });
  }
  return credential.value;
}

function keyPairOf(credential: ConnectionCredentialUpdate): Sigv4KeyPair {
  if (!("accessKeyId" in credential)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "An Object Storage connection takes an access key ID and a secret access key.",
    });
  }
  return credential;
}

function s3ProbeFailureMessage(
  reason: S3CredentialProbeFailure,
  detail: string,
  bucket: string | undefined,
): string {
  switch (reason) {
    case "refused":
      return (
        `The endpoint refused these keys (${detail}). Check the access key ID and secret access key` +
        (bucket
          ? ` and that the key may reach bucket "${bucket}".`
          : ", or name a bucket the key may reach.")
      );
    case "no-such-bucket":
      return bucket
        ? `The endpoint has no bucket named "${bucket}" that these keys can see (${detail}).`
        : `The endpoint answered that nothing is there (${detail}) — check the endpoint URL.`;
    case "unreachable":
      return `Could not reach the endpoint (${detail}). Check the URL, and that the platform can reach it.`;
    case "failed":
      if (detail.startsWith("RequestTimeTooSkewed")) {
        return `The endpoint rejected the request because the server clock is out of sync (${detail}). Check the cluster node clock.`;
      }
      return `The endpoint did not accept the check request (${detail}).`;
  }
}

const AGENT_DERIVED_PREFIX = "agent-";

/* UNIT_BOUNDARY_DESCRIPTION: the key of the derived credential the platform Connection holds for one Agent. One per Agent, because the API key in it names its Agent. */
export function agentDerivedKey(agentId: string): string {
  return `${AGENT_DERIVED_PREFIX}${agentId}`;
}
