import { z } from "zod";
import { contribution } from "agent-runtime-api";
import { DEFAULT_KEY_SWITCH_IDS } from "../access/key-switches.js";
import { secretRef, type SecretRef } from "../secret-store/types.js";
import type { ProviderPresetType } from "./providers.js";
import type { OwnerModelCatalogView } from "../model-catalog/types.js";
import type {
  ConnectionCreateInput,
  ConnectionCredentialUpdate,
  ConnectionRequestSecretInput,
  SecretRequestSubmitInput,
} from "./schemas.js";

export const connectionCategory = z.enum(["app", "mcp", "other"]);
export type ConnectionCategory = z.infer<typeof connectionCategory>;

export const refreshBackoff = z.object({
  failures: z.number().int(),
  nextAttempt: z.number().int(),
});

export const githubUserTokenScope = z.object({
  targetId: z.number().int(),
  targetLogin: z.string().min(1).optional(),
  repositoryIds: z.array(z.number().int()).nonempty().optional(),
  repositoryNames: z.array(z.string().min(1)).optional(),
  permissions: z.record(z.string(), z.string()).optional(),
});
export type GitHubUserTokenScope = z.infer<typeof githubUserTokenScope>;

// UNIT_BOUNDARY_DESCRIPTION: a credential a Connection made from its own for a scope its grants hold, recorded with the Connection: the platform's for one Agent, a GitHub sign-in's or installation's for every grant with the same scope. `key` is what a scoped grant names, `valueRef` the Secret holding the value, `inputs` what it holds, such as the API key's id and the Agent it belongs to. It belongs to its Connection and is never a Connection of its own.
export const derivedCredential = z.object({
  key: z.string().min(1),
  valueRef: secretRef,
  inputs: z.record(z.string(), z.string()),
});
export type DerivedCredential = z.infer<typeof derivedCredential>;

export const oauthAuth = z.object({
  kind: z.literal("oauth"),
  clientId: z.string(),
  refreshTokenRef: secretRef.optional(),
  accessTokenRef: secretRef,
  scopes: z.array(z.string()).default([]),
  tokenUrl: z.string().url(),
  authorizationUrl: z.string().url(),
  resource: z.string().url().optional(),
  requestedScopes: z.array(z.string()).optional(),
  clientSecretRef: secretRef.optional(),
  expiresAt: z.number().int().optional(),
  connectedAt: z.number().int().optional(),
  refreshFailedAt: z.number().int().optional(),
  refreshBackoff: refreshBackoff.optional(),
  tokenEndpointAcceptJson: z.boolean().optional(),
  extraAuthParams: z.record(z.string(), z.string()).optional(),
  host: z.string().min(1).optional(),
  appSlug: z.string().min(1).optional(),
  githubUserTokenScope: githubUserTokenScope.optional(),
  fullAccess: z.literal(true).optional(),
  derived: z.array(derivedCredential).optional(),
});

export const clientCredentialsAuth = z.object({
  kind: z.literal("client-credentials"),
  clientId: z.string(),
  clientSecretRef: secretRef,
  accessTokenRef: secretRef,
  issuerUrl: z.string().url(),
  tokenUrl: z.string().url(),
  scopes: z.array(z.string()).default([]),
  audience: z.string().min(1).optional(),
  expiresAt: z.number().int().optional(),
  connectedAt: z.number().int().optional(),
  refreshFailedAt: z.number().int().optional(),
  refreshBackoff: refreshBackoff.optional(),
  tokenEndpointAcceptJson: z.boolean().optional(),
  host: z.string().min(1).optional(),
});

export const githubAppAuth = z.object({
  kind: z.literal("github-app"),
  appId: z.string().min(1),
  installationId: z.string().min(1),
  privateKeyRef: secretRef,
  accessTokenRef: secretRef,
  apiBaseUrl: z.string().url(),
  expiresAt: z.number().int().optional(),
  connectedAt: z.number().int().optional(),
  refreshFailedAt: z.number().int().optional(),
  refreshBackoff: refreshBackoff.optional(),
  host: z.string().min(1).optional(),
  repositories: z.array(z.string().min(1)).nonempty().optional(),
  permissions: z.record(z.string(), z.string()).optional(),
  repositoryIds: z.array(z.number().int()).nonempty().optional(),
  fullAccess: z.literal(true).optional(),
  derived: z.array(derivedCredential).optional(),
});

export const headerAuth = z.object({
  kind: z.literal("header"),
  valueRef: secretRef,
  headerName: z.string().min(1),
  valueFormat: z.string().min(1),
  derived: z.array(derivedCredential).optional(),
});

export const sigv4Auth = z.object({
  kind: z.literal("sigv4"),
  accessKeyIdRef: secretRef,
  secretAccessKeyRef: secretRef,
  credentialsFileRef: secretRef,
  region: z.string().min(1),
  service: z.literal("s3"),
});

export const noneAuth = z.object({
  kind: z.literal("none"),
});

export const authConfig = z.discriminatedUnion("kind", [
  oauthAuth,
  clientCredentialsAuth,
  githubAppAuth,
  headerAuth,
  sigv4Auth,
  noneAuth,
]);
export type AuthConfig = z.infer<typeof authConfig>;
export type { SecretRef };

// UNIT_BOUNDARY_DESCRIPTION: what an Agent may do with the tools of an MCP Connection. `allow-all` lets every tool call through, `read-only` only the read tools, and `needs-approval` lets the read tools through and holds every other tool call until someone answers it.
export const toolMode = z.enum(["allow-all", "read-only", "needs-approval"]);
export type ToolMode = z.infer<typeof toolMode>;

/* UNIT_BOUNDARY_DESCRIPTION: the most characters of a tool's description, as its server gives it, that a Connection keeps. */
export const MAX_TOOL_DESCRIPTION_LENGTH = 2000;

// UNIT_BOUNDARY_DESCRIPTION: one tool an MCP server lists. `readOnly` is the server's `readOnlyHint`, or the Template's own read list where it declares one. `description` is the server's own description of the tool, trimmed and cut to 2,000 characters, and absent where the server gives none or the list was read before descriptions were kept.
export const connectionTool = z.object({
  name: z.string(),
  readOnly: z.boolean(),
  description: z.string().max(MAX_TOOL_DESCRIPTION_LENGTH).optional(),
});
export type ConnectionTool = z.infer<typeof connectionTool>;

// UNIT_BOUNDARY_DESCRIPTION: what an Agent may do with one tool of an MCP Connection: `allow` sends the call, `ask` (Ask always) holds every call until someone answers it, `ask_once` (Ask once) holds the first call and remembers its answer, which later calls follow without asking until someone resets it, and `block` refuses it.
export const toolRule = z.enum(["allow", "ask", "ask_once", "block"]);
export type ToolRule = z.infer<typeof toolRule>;

// UNIT_BOUNDARY_DESCRIPTION: which rule of a grant's tool access a remembered answer belongs to: the rule of the read tools (`group: "read"`), of every other tool (`group: "write"`), of one tool (`tool`), or of one operation of a tool (`tool` and `operation`).
export const toolAnswerRule = z.union([
  z.strictObject({ group: z.enum(["read", "write"]) }),
  z.strictObject({ tool: z.string().min(1) }),
  z.strictObject({ tool: z.string().min(1), operation: z.string().min(1) }),
]);
export type ToolAnswerRule = z.infer<typeof toolAnswerRule>;

// UNIT_BOUNDARY_DESCRIPTION: the remembered answer of an Ask once rule of a grant: the verdict someone gave when the rule asked, who gave it (their subject, and their email where the directory has one), and when. It covers exactly what its rule covers and holds until someone chooses Ask again or the rule's mode changes.
export const grantToolAnswer = z.object({
  rule: toolAnswerRule,
  verdict: z.enum(["allow", "deny"]),
  answeredBy: z.string(),
  answeredByEmail: z.string().optional(),
  answeredAt: z.string(),
});
export type GrantToolAnswer = z.infer<typeof grantToolAnswer>;

// UNIT_BOUNDARY_DESCRIPTION: where one rule of a grant's tool access came from: `description`, filled in from the Agent's description, with the description's own words as `reason`; `user`, set by a person (their subject, and their email where the directory has one), or `migrated`, copied from the tool access of the release before, with when it last changed (`setAt`). A rule someone changes becomes theirs; the description never overrides it. On a person's or a migrated rule, `described` is the rule the description gives the same scope, with its words, which the owner can reset to. `chosen` says whether a person chose the rule: false on the rules a new grant starts with, absent on a rule stored before the platform kept that.
export const grantToolOrigin = z.object({
  rule: toolAnswerRule,
  origin: z.enum(["description", "user", "migrated"]),
  reason: z.string().optional(),
  described: z.object({ rule: toolRule, reason: z.string() }).optional(),
  chosen: z.boolean().optional(),
  setBy: z.string(),
  setByEmail: z.string().optional(),
  setAt: z.string(),
});
export type GrantToolOrigin = z.infer<typeof grantToolOrigin>;

// UNIT_BOUNDARY_DESCRIPTION: the tool access of one Agent on one MCP Connection, kept on the grant. `read` is the rule of the read tools and `write` the rule of every other tool, a tool the stored list does not name included. `overrides` names the tools with a rule of their own, also one equal to their group's. `operations` names, for a tool that does several things through its arguments, the operations with a rule of their own, also one equal to their tool's; an operation it leaves out follows its tool's rule. Absent is no rule for any operation.
export const grantToolAccess = z.object({
  read: toolRule,
  write: toolRule,
  overrides: z.record(z.string(), toolRule),
  operations: z.record(z.string(), z.record(z.string(), toolRule)).optional(),
});
export type GrantToolAccess = z.infer<typeof grantToolAccess>;

// UNIT_BOUNDARY_DESCRIPTION: an Agent's own scope on the platform Connection, kept on its grant. Its derived credential is an API key that belongs to the Agent. Reach `own` is the Agent itself. `switches` is the one list of what the owner granted that key, by switch id, as an OAuth grant lists its scopes: the key holds every read of its `agent` and `parentAgent` roles and the permissions of these switches. A grant written with no list gets the default switches, every one but making sub-agents and Apps; a switch added later reaches no grant until its owner grants it. The service refuses an id no switch has.
export const platformGrantScope = z.strictObject({
  kind: z.literal("platform"),
  reach: z.literal("own"),
  switches: z
    .array(z.string().min(1))
    .max(64)
    .default(() => [...DEFAULT_KEY_SWITCH_IDS]),
});

/* UNIT_BOUNDARY_DESCRIPTION: the scope a new grant of the platform Connection held as the Agent itself is written with: the default switches, every one but making sub-agents and Apps. */
export function platformOwnScope(): {
  kind: "platform";
  reach: "own";
  switches: string[];
} {
  return {
    kind: "platform",
    reach: "own",
    switches: [...DEFAULT_KEY_SWITCH_IDS],
  };
}

// UNIT_BOUNDARY_DESCRIPTION: an Agent's own scope on a Connection, kept on its grant, in the shape of the Connection's kind. A grant with none uses the Connection's own credential. MCP tool access is the scope of an MCP grant and keeps its own field.
// UNIT_BOUNDARY_DESCRIPTION: an Agent's own scope on its grant of a GitHub sign-in: the account, repositories and permissions its token reaches, the same scope a connection made from the sign-in holds. A grant of the sign-in with no scope reaches all the sign-in does. Either way the grant's token is one GitHub derives for that scope, shared by every grant with the same scope; the sign-in's own tokens never reach an Agent.
export const githubSignInGrantScope = z.strictObject({
  kind: z.literal("github-sign-in"),
  scope: githubUserTokenScope,
});

// UNIT_BOUNDARY_DESCRIPTION: an Agent's own scope on its grant of a GitHub App installation: the repositories and permissions its token reaches, the same scope a connection made from the installation holds. A grant with no scope reaches the whole installation, and a scope names at least one repository or permission, so an empty one never stands for the whole installation. Either way the grant's token is an installation token minted for that scope with the App's key, shared by every grant with the same scope; the key never reaches an Agent.
export const githubInstallationGrantScope = z.strictObject({
  kind: z.literal("github-installation"),
  scope: z
    .strictObject({
      repositories: z.array(z.string().min(1)).nonempty().optional(),
      repositoryIds: z.array(z.number().int()).nonempty().optional(),
      permissions: z.record(z.string(), z.string()).optional(),
    })
    .refine(
      (scope) =>
        scope.repositories !== undefined ||
        scope.repositoryIds !== undefined ||
        Object.keys(scope.permissions ?? {}).length > 0,
      "a scope names at least one repository or permission; a grant with no scope reaches the whole installation",
    ),
});

export const grantScope = z.discriminatedUnion("kind", [
  platformGrantScope,
  githubSignInGrantScope,
  githubInstallationGrantScope,
]);
export type GrantScope = z.infer<typeof grantScope>;

// UNIT_BOUNDARY_DESCRIPTION: the tool mode an MCP Connection stores, with the tools the api-server last read from its server. `mode` is absent on a Connection that stores none, which takes its Template's default. `tools` is null until the first read succeeded, and `listError` says why the last read failed.
export const connectionToolAccessRecord = z.object({
  mode: toolMode.optional(),
  tools: z.array(connectionTool).nullable(),
  listedAt: z.string().nullable(),
  listError: z.string().nullable(),
});
export type ConnectionToolAccessRecord = z.infer<
  typeof connectionToolAccessRecord
>;

export const connection = z.object({
  id: z.string().min(1),
  ownerId: z.string().min(1),
  templateId: z.string().min(1),
  name: z.string().min(1),
  inputs: z.record(z.string(), z.unknown()),
  auth: authConfig,
  contributions: z.array(contribution),
  parentId: z.string().min(1).optional(),
  isParent: z.literal(true).optional(),
  toolAccess: connectionToolAccessRecord.optional(),
});
export type Connection = z.infer<typeof connection>;

export const connectionStatus = z.enum([
  "active",
  "expired",
  "pending",
  "disconnected",
]);
export type ConnectionStatus = z.infer<typeof connectionStatus>;

export const authKind = z.enum([
  "oauth",
  "client-credentials",
  "github-app",
  "header",
  "sigv4",
  "none",
]);
export type AuthKind = z.infer<typeof authKind>;

export const providerKeyCheck = z.object({
  result: z.enum(["ok", "refused", "unverified"]),
  account: z.string().optional(),
  detail: z.string().optional(),
  checkedAt: z.string(),
});
export type ProviderKeyCheck = z.infer<typeof providerKeyCheck>;

export const credentialCheck = z.object({
  status: z.enum(["passed", "failed", "unchecked"]),
  account: z.string().optional(),
  expiresAt: z.string().optional(),
  scopes: z.array(z.string()).optional(),
  installedOn: z.string().optional(),
  repositories: z.array(z.string()).optional(),
  repositoriesTruncated: z.boolean().optional(),
  reason: z.string().optional(),
  at: z.string(),
});
export type CredentialCheck = z.infer<typeof credentialCheck>;

export interface CredentialCheckPolicy {
  holdUnlessPassed?: boolean;
}

export interface ProviderKeyRecheck {
  connectionId: string;
  check: ProviderKeyCheck | null;
}

// UNIT_BOUNDARY_DESCRIPTION: the tool mode of an MCP Connection as its owner sees it, with the modes it offers: only `allow-all` where the gateway cannot read the Connection's requests. `defaultMode` is its Template's default, `read-only` for a Slack Account, so a client can mark a Connection that allows more than its Template does. `operations` are the operations of each tool that does several things through its arguments, as this Connection reads its calls: the shipped ones with its Template's own over them, in the order the tool access screen shows them; a tool it does not name does one thing.
export const connectionToolAccess = connectionToolAccessRecord.extend({
  mode: toolMode,
  modes: z.array(toolMode).readonly(),
  defaultMode: toolMode,
  tools: z.array(connectionTool).readonly().nullable(),
  operations: z.record(z.string(), z.array(z.string()).readonly()),
});
export type ConnectionToolAccess = z.infer<typeof connectionToolAccess>;

// UNIT_BOUNDARY_DESCRIPTION: the tool modes a Template that makes an MCP Connection offers at connect, and the one a new Connection gets when the create names none. A Template whose MCP server has no auth offers `allow-all` alone.
export const connectionTemplateToolAccess = z.object({
  defaultMode: toolMode,
  modes: z.array(toolMode).readonly(),
});
export type ConnectionTemplateToolAccess = z.infer<
  typeof connectionTemplateToolAccess
>;

export const connectionProviderView = z.object({
  alias: z.string(),
  harnesses: z.array(z.string()),
});
export type ConnectionProviderView = z.infer<typeof connectionProviderView>;

export const connectionView = z.object({
  id: z.string(),
  ownerId: z.string(),
  templateId: z.string(),
  category: connectionCategory,
  name: z.string(),
  status: connectionStatus,
  retiredHost: z.string().min(1).optional(),
  authKind: authKind,
  contributions: z.array(contribution),
  connectedAt: z.string().optional(),
  hosts: z.array(z.string()),
  host: z.string().min(1).optional(),
  accountLabel: z.string().min(1).optional(),
  keyCheck: providerKeyCheck.optional(),
  check: credentialCheck.optional(),
  appSlug: z.string().min(1).optional(),
  hasClientSecret: z.boolean().optional(),
  githubAppScope: z
    .object({
      repositories: z.array(z.string()).optional(),
      repositoryIds: z.array(z.number().int()).optional(),
      permissions: z.record(z.string(), z.string()).optional(),
    })
    .optional(),
  githubUserToken: z
    .object({ scope: githubUserTokenScope.optional() })
    .optional(),
  parentId: z.string().optional(),
  isParent: z.literal(true).optional(),
  fullAccess: z.literal(true).optional(),
  toolAccess: connectionToolAccess.optional(),
  provider: connectionProviderView
    .extend({ preferred: z.boolean() })
    .optional(),
});
export type ConnectionView = z.infer<typeof connectionView>;

export const templateInputState = z.enum([
  "required",
  "overridable",
  "optional",
]);

export const templateInput = z.object({
  name: z.string(),
  state: templateInputState,
  presetValue: z.string().optional(),
  secret: z.boolean().optional(),
  multiline: z.boolean().optional(),
  configInput: z.boolean().optional(),
  label: z.string().optional(),
  hint: z.string().optional(),
  pattern: z.string().optional(),
  patternHint: z.string().optional(),
  enumValues: z.array(z.string()).optional(),
});
export type TemplateInput = z.infer<typeof templateInput>;

export const connectionFamilyView = z.object({
  id: z.string(),
  title: z.string(),
});

export const connectionTemplateView = z.object({
  id: z.string(),
  name: z.string(),
  category: connectionCategory,
  isCustom: z.boolean(),
  family: connectionFamilyView.optional(),
  description: z.string().optional(),
  iconSlug: z.string().optional(),
  authKind: authKind,
  inputs: z.array(templateInput),
  extras: z.record(z.string(), z.unknown()).optional(),
  toolAccess: connectionTemplateToolAccess.optional(),
  provider: connectionProviderView.optional(),
});
export type ConnectionTemplateView = z.infer<typeof connectionTemplateView>;

export const agentConnections = z.object({
  agentId: z.string(),
  connections: z.array(
    z.object({
      connectionId: z.string(),
      grantedAt: z.string(),
      preferred: z.boolean(),
      toolAccess: grantToolAccess.optional(),
      /* UNIT_BOUNDARY_DESCRIPTION: the Slack channel ids the owner let this Agent read through the grant. Absent when the grant has no channel limit, which lets the grant's tool access decide alone. */
      channels: z.array(z.string()).optional(),
      /* UNIT_BOUNDARY_DESCRIPTION: the remembered answers of the grant's Ask once rules. Absent where the grant has no tool access. */
      toolAnswers: z.array(grantToolAnswer).optional(),
      /* UNIT_BOUNDARY_DESCRIPTION: where each rule the grant stores came from. Absent where the grant has no tool access. */
      toolOrigins: z.array(grantToolOrigin).optional(),
      scope: grantScope.optional(),
      /* UNIT_BOUNDARY_DESCRIPTION: GitHub refused to renew the token this grant names for its scope, so the Agent's access through it has run out or soon will; the owner changes the scope or repairs the account. Absent while the token renews. */
      tokenRefused: z.literal(true).optional(),
      connection: connectionView.optional(),
    }),
  ),
});
export type AgentConnections = z.infer<typeof agentConnections>;

export interface ClusterCaProbe {
  reachable: boolean;
  trusted: boolean;
  error?: string;
}

export interface GitHubAppInstallationProbe {
  permissions: Record<string, string>;
  repositories: { id: number; name: string }[];
  repositorySelection: "all" | "selected";
  accountLogin?: string;
  repositoriesUnavailable?: string;
  repositoriesTruncated?: boolean;
}

export interface GitHubUserTokenInstallation extends GitHubAppInstallationProbe {
  installationId: number;
  targetId: number;
  accountLogin: string;
}

export interface GitHubUserTokenProbe {
  installations: GitHubUserTokenInstallation[];
  installationsTruncated?: boolean;
}

export interface GitHubAppInstallationAccount {
  login: string;
  targetId: number;
  kind: "organization" | "user";
  repositorySelection: "all" | "selected";
  avatarUrl?: string;
  suspended?: true;
}

export interface GitHubAppInstallations {
  accounts: GitHubAppInstallationAccount[];
  truncated?: true;
}

export interface ProviderBalance {
  unit: "bobcoins" | "usd";
  used: number;
  limit: number | null;
  resetsAt: string | null;
}

export interface SlackChannelChoice {
  id: string;
  name: string;
  isPrivate: boolean;
  memberCount?: number;
}

export interface SlackChannelChoices {
  channels: SlackChannelChoice[];
  truncated?: true;
}

export interface ConnectionsService {
  listTemplates(): Promise<ConnectionTemplateView[]>;

  /** UNIT_BOUNDARY_DESCRIPTION: every provider Connection the owner holds, or with `agentId` only those granted to that agent. */
  modelCatalog(agentId?: string): Promise<OwnerModelCatalogView>;

  listConnections(): Promise<ConnectionView[]>;

  listAndReconcileConnections(): Promise<ConnectionView[]>;

  getConnection(id: string): Promise<ConnectionView | null>;

  validateProviderConnection(id: string): Promise<void>;

  defaultProviderConnections(
    fits: (type: ProviderPresetType, templateId: string) => boolean,
    harness?: string,
    upTo?: string,
  ): Promise<string[]>;
  getProviderBalance(id: string): Promise<ProviderBalance | null>;

  recheckProviderKeys(): Promise<ProviderKeyRecheck[]>;

  validateGrantSet(connectionIds: string[]): Promise<void>;

  createFromTemplate(
    input: ConnectionCreateInput & { id?: string },
    opts?: CredentialCheckPolicy,
    platform?: { rememberedInputs: Record<string, string> },
  ): Promise<string>;

  /* UNIT_BOUNDARY_DESCRIPTION: the Connection that lets an Agent drive this install as its owner, one per owner: minted with its key on first use, else the one the owner already holds; null where the install's own URL is not one a gateway can reach and inject on. */
  ensureDamConnection(): Promise<string | null>;

  /* UNIT_BOUNDARY_DESCRIPTION: mints a fresh key into that Connection, on the owner's word, keeping the Connection, its grants and every Agent's env as they are: the old key stops working at once, so this is also how a key the owner revoked in Settings is replaced. */
  rotateDamConnection(id: string): Promise<void>;

  discoverMcp(input: { url: string }): Promise<{
    auth: "oauth" | "none";
  }>;

  probeClusterCa(input: { host: string }): Promise<ClusterCaProbe>;

  probeGitHubAppInstallation(input: {
    appId: string;
    installationId: string;
    privateKey: string;
    host?: string;
    templateId: string;
  }): Promise<GitHubAppInstallationProbe>;

  probeGitHubAppInstallationForConnection(input: {
    connectionId: string;
  }): Promise<GitHubAppInstallationProbe>;

  probeGitHubUserTokenForConnection(input: {
    connectionId: string;
  }): Promise<GitHubUserTokenProbe>;

  /** UNIT_BOUNDARY_DESCRIPTION: the accounts — organizations and users — a GitHub sign-in's app is installed on, read with the sign-in's own user token; for a connection made from a sign-in, its sign-in's. */
  listGitHubAppInstallations(input: {
    connectionId: string;
  }): Promise<GitHubAppInstallations>;

  /** UNIT_BOUNDARY_DESCRIPTION: sets the tool mode of an MCP Connection, one of the modes it offers. The gateway reads the mode on every tool call, so it holds from the next call with no restart. */
  setToolMode(input: { id: string; mode: ToolMode }): Promise<void>;

  /** UNIT_BOUNDARY_DESCRIPTION: sets what one Agent may do with the tools of an MCP Connection granted to it. Only the Connection's owner sets it, and only on a Connection whose requests the gateway reads. The gateway reads it on every tool call, so it holds from the Agent's next call with no restart, and no other Agent's access changes. A rule the save changes becomes the person's, also one equal to the description's. Beside the access, `chosen` names the rules the person picked by hand, also one equal to the rule stored, which then becomes the person's, and `resetToDescription` the rules the person reset to the description's, which take the description's rule again. A save with neither leaves every rule it does not change as it was. `startedFrom` is the access the client read before the person changed it: where the grant's rules no longer store it, as after a write from the description, the save writes nothing and is refused as a conflict, so the person reviews the rules as they are now. A remembered answer given since is no change. */
  setGrantToolAccess(input: {
    agentId: string;
    connectionId: string;
    access: GrantToolAccess;
    chosen?: readonly ToolAnswerRule[];
    resetToDescription?: readonly ToolAnswerRule[];
    startedFrom?: GrantToolAccess;
  }): Promise<void>;

  /** UNIT_BOUNDARY_DESCRIPTION: Ask again: forgets the remembered answer of one Ask once rule of an Agent's grant, so the rule's next call asks again. A rule with no answer is left as it is. */
  resetToolAnswer(input: {
    agentId: string;
    connectionId: string;
    rule: ToolAnswerRule;
  }): Promise<void>;

  /** UNIT_BOUNDARY_DESCRIPTION: sets an Agent's own scope on its grant of a Connection, or clears it with null so the grant uses the Connection's own credential again. An Agent that does not hold the Connection is granted it with that scope in one step, so it never holds the Connection without it. Only a signed-in owner sets it, never a key, so an Agent cannot change its own scope. For the platform Connection a scope gives the Agent an API key of its own, and clearing it revokes that key. */
  setGrantScope(input: {
    agentId: string;
    connectionId: string;
    scope: GrantScope | null;
  }): Promise<void>;

  /** UNIT_BOUNDARY_DESCRIPTION: sets the Slack channels an Agent may read through its grant of a Slack Account, or clears the limit with null so the grant's tool access decides alone. Only the Connection's owner sets it, signed in, and only on a Connection that accepts a channel limit. The gateway reads it on every tool call, so it holds from the Agent's next call with no restart. */
  setGrantChannels(input: {
    agentId: string;
    connectionId: string;
    channels: string[] | null;
  }): Promise<void>;

  /** UNIT_BOUNDARY_DESCRIPTION: the Slack channels the owner of a Slack Account can pick a limit from, read with the Connection's own user token. */
  listSlackChannels(input: {
    connectionId: string;
  }): Promise<SlackChannelChoices>;

  /** UNIT_BOUNDARY_DESCRIPTION: reads the tool list of an MCP Connection's server again, with the Connection's own credential, and returns its tool access. A list that came back replaces the stored tools and `listedAt`; a failure keeps the old tools and says why in `listError`. Only an MCP Connection with a credential has a list to read. */
  refreshTools(input: { id: string }): Promise<ConnectionToolAccess>;

  /** UNIT_BOUNDARY_DESCRIPTION: points a GitHub Enterprise sign-in, and every connection made from it, at another host the install offers. Names, grants and scopes stay; the tokens of the old host are dropped, so the sign-in reads expired until its owner authorizes it on the new host. */
  moveToHost(input: { id: string; host: string }): Promise<void>;

  startOAuth(
    connectionId: string,
    opts?: { returnTo?: string; popup?: boolean },
  ): Promise<{ authUrl: string }>;

  /** UNIT_BOUNDARY_DESCRIPTION: finishes the sign-in this person started, and only theirs. The ticket names the flow the provider just answered, and only the browser the provider returned to holds it; the caller's own credential must be the account that started the flow, so a link handed to someone else writes nothing. Single use. */
  finishOAuth(ticket: string): Promise<{ connectionId: string }>;

  update(
    id: string,
    credential: ConnectionCredentialUpdate,
    opts?: CredentialCheckPolicy,
  ): Promise<void>;

  checkCredential(id: string): Promise<CredentialCheck | null>;

  deleteConnection(id: string): Promise<void>;

  getAgentConnections(agentId: string): Promise<AgentConnections>;
  /** UNIT_BOUNDARY_DESCRIPTION: sets the Connections an Agent holds. With `scopes`, a Connection it names is held with that scope, new or held. A set never takes a scope away: a grant it does not name a scope for keeps the scope it has. A grant of the platform Connection that the set adds is held as the Agent itself, unless `asOwner` names it, which only the platform's own provisioning of the assistant's Agent passes; no API caller can, and it is ignored for an Agent that took its connections from another. */
  setAgentConnections(
    agentId: string,
    connectionIds: string[],
    opts?: {
      scopes?: ReadonlyMap<string, GrantScope>;
      asOwner?: ReadonlySet<string>;
    },
  ): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: writes a new Agent's first grants before the Agent is written, with every check a grant set makes and the credential of each scoped or account grant, so the Agent's first record already holds them and its gateway is built once. Only the create calls it, for the id it has just made for this owner, which is why it asks no one who owns that Agent; nothing is projected onto an Agent that does not exist yet, so the create sets the same Connections once the Agent exists, which writes nothing new and projects them. Answers the Connections granted and their derived credentials, in the order asked, for the Agent's first spec. */
  grantNewAgent(
    agentId: string,
    connectionIds: string[],
    opts?: {
      scopes?: ReadonlyMap<string, GrantScope>;
      asOwner?: ReadonlySet<string>;
    },
  ): Promise<{
    grantedConnectionIds: string[];
    derivedCredentials: { connectionId: string; key: string }[];
  }>;
  /** UNIT_BOUNDARY_DESCRIPTION: takes back what `grantNewAgent` wrote, for a create that did not write its Agent: every grant, and each credential no other grant names. */
  ungrantNewAgent(agentId: string): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: the scopes a child created from an Agent carries on its grants, by Connection, for the Connections asked about: the scope of each scoped grant of the Agent, so the child is held to what its parent reaches. The DAM Connection is always there with the child's own scope, also when the Agent holds it as its owner: owner access never passes to a child. A grant of any other Connection with no scope is absent. */
  childScopesOf(
    agentId: string,
    connectionIds: readonly string[],
  ): Promise<Map<string, GrantScope>>;

  updateAgentConnections(
    agentId: string,
    change: { grant: string[]; revoke: string[] },
    opts?: { scopes?: ReadonlyMap<string, GrantScope> },
  ): Promise<void>;
  setPreferredConnection(agentId: string, connectionId: string): Promise<void>;
}

export const secretRequestStatus = z.enum([
  "pending",
  "saved",
  "cancelled",
  "expired",
]);
export type SecretRequestStatus = z.infer<typeof secretRequestStatus>;

export interface SecretRequestField {
  name: string;
  label: string;
  multiline?: boolean;
}

export interface SecretRequestDestination {
  host: string;
  port?: number;
  headerName?: string;
  valueFormat?: string;
  signed?: boolean;
}

export interface SecretRequestView {
  action: "create" | "update";
  connectionName: string;
  connectionId?: string;
  templateId: string;
  templateName: string;
  iconSlug?: string;
  authKind: AuthKind;
  destinations: SecretRequestDestination[];
  unexpectedHosts: string[];
  customDestination: boolean;
  tokenEndpoint?: { url: string } | { discoveredFrom: string };
  envNames: string[];
  isParent?: true;
  githubAppAccess?: {
    fullAccess?: true;
    repositories?: string[];
    repositoryIds?: number[];
    permissions?: Record<string, string>;
  };
  grantedAgents: { id: string; name: string }[];
  requestedBy?: { id: string; name: string };
  fields: SecretRequestField[];
  expiresAt: string;
}

export interface SecretRequestTicket {
  requestId: string;
  url: string;
  expiresAt: string;
}

export interface SecretRequestState {
  status: SecretRequestStatus;
  connectionId?: string;
  check?: CredentialCheck;
  granted?: boolean;
}

export type SecretRequestSubmitResult =
  | {
      status: "saved";
      connectionId: string;
      check?: CredentialCheck;
      granted?: boolean;
    }
  | { status: "check-not-passed"; check: CredentialCheck };

/* UNIT_BOUNDARY_DESCRIPTION: a template an Agent may ask its owner to make a Connection from: one whose secret goes only to the hosts it presets, with the inputs that are no secret. */
export interface AgentSecretTemplate {
  templateId: string;
  name: string;
  authKind: string;
  description?: string;
  hosts: string[];
  inputs?: AgentSecretInput[];
}

export interface AgentSecretInput {
  name: string;
  label: string;
  required?: true;
  hint?: string;
  values?: readonly string[];
}

/* UNIT_BOUNDARY_DESCRIPTION: a Connection granted to the Agent whose secret its owner may be asked to type again. */
export interface AgentSecretConnection {
  connectionId: string;
  name: string;
  templateId: string;
  authKind: string;
}

export interface AgentSecretOptions {
  templates: AgentSecretTemplate[];
  connections: AgentSecretConnection[];
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the Secret Requests made for one Agent, for its
 * owner to answer on the secret page: what may be asked, the one-time link of
 * a request, and the state of a request made for that Agent. Nothing here
 * carries a secret; only the owner types it, on the page.
 */
export interface AgentSecretRequestsService {
  options(agentId: string): Promise<AgentSecretOptions>;
  request(
    agentId: string,
    input:
      | { connectionId: string }
      | { templateId: string; name: string; inputs?: Record<string, string> },
  ): Promise<SecretRequestTicket>;
  status(agentId: string, requestId: string): Promise<SecretRequestState>;
}

export interface SecretRequestsService {
  request(input: ConnectionRequestSecretInput): Promise<SecretRequestTicket>;
  status(requestId: string): Promise<SecretRequestState>;
  get(requestId: string): Promise<SecretRequestView | null>;
  submit(input: SecretRequestSubmitInput): Promise<SecretRequestSubmitResult>;
  cancel(requestId: string): Promise<void>;
}
