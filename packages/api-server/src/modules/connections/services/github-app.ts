import { createHash } from "node:crypto";
import type {
  Connection,
  ConnectionAuthConfig,
  DerivedCredential,
} from "api-server-api";
import type { CredentialProbeOutcome } from "../domain/credential-check.js";
import {
  isPermanentTokenRejection,
  REFRESH_SKEW_SECONDS,
  tokenRejectionOf,
} from "../domain/refresh-failure-marker.js";
import { refusalMarked } from "./github-children.js";
import { buildConnectionSdsFields } from "../domain/connection-sds.js";
import type { SecretStore } from "../../secret-store/index.js";
import { securityLog } from "../../../core/security-log.js";
import type { GitHubAppEngine } from "../infrastructure/github-app-engine.js";
import { stripControlChars } from "../infrastructure/github-identity.js";

export type GitHubAppAuth = Extract<
  ConnectionAuthConfig,
  { kind: "github-app" }
>;

export function gitHubAppMintLockKey(connectionId: string): string {
  return `github-app-mint:${connectionId}`;
}

export async function mintGitHubAppToken(
  engine: GitHubAppEngine,
  opts: {
    connectionRef: string;
    auth: GitHubAppAuth;
    privateKeyPem: string;
  },
): Promise<{ accessToken: string; expiresAt: number }> {
  return engine.mintInstallationToken({
    id: opts.connectionRef,
    appId: opts.auth.appId,
    installationId: opts.auth.installationId,
    privateKeyPem: opts.privateKeyPem,
    apiBaseUrl: opts.auth.apiBaseUrl,
    ...(opts.auth.repositories ? { repositories: opts.auth.repositories } : {}),
    ...(opts.auth.repositoryIds
      ? { repositoryIds: opts.auth.repositoryIds }
      : {}),
    ...(opts.auth.permissions ? { permissions: opts.auth.permissions } : {}),
  });
}

export async function describeGitHubAppToken(
  engine: GitHubAppEngine,
  opts: {
    connectionRef: string;
    auth: GitHubAppAuth;
    privateKeyPem: string;
    accessToken: string;
  },
): Promise<CredentialProbeOutcome> {
  const owner = await engine.describeInstallationToken({
    id: opts.connectionRef,
    appId: opts.auth.appId,
    installationId: opts.auth.installationId,
    privateKeyPem: opts.privateKeyPem,
    apiBaseUrl: opts.auth.apiBaseUrl,
    accessToken: opts.accessToken,
  });
  return {
    status: "passed",
    ...(owner.appSlug ? { account: `${owner.appSlug}[bot]` } : {}),
    ...(owner.accountLogin ? { installedOn: owner.accountLogin } : {}),
    ...(owner.repositories ? { repositories: owner.repositories } : {}),
    ...(owner.repositoriesTruncated ? { repositoriesTruncated: true } : {}),
  };
}

const REFUSED_STATUSES = new Set([401, 403, 404, 422]);

function mintFailure(err: unknown): CredentialProbeOutcome {
  const rejection = tokenRejectionOf(err);
  if (!rejection) {
    return err instanceof Error && err.message.includes("could not sign")
      ? { status: "failed", reason: "the stored private key cannot sign a JWT" }
      : { status: "unchecked", reason: "GitHub could not be reached" };
  }
  const status = rejection.status ?? 0;
  if (!REFUSED_STATUSES.has(status)) {
    return {
      status: "unchecked",
      reason: `GitHub answered HTTP ${status}, which says nothing about the app's credentials`,
    };
  }
  return {
    status: "failed",
    reason: stripControlChars(
      rejection.userMessage ??
        `GitHub refused to mint an installation token (HTTP ${status})`,
    ),
  };
}

// UNIT_BOUNDARY_DESCRIPTION: Checks a stored GitHub App connection the way its agents use it: it mints an installation token for the connection's scope, reads who the token acts as and which repositories it reaches, and revokes the token again, since the connection keeps its own. A 401, 403, 404 or 422, or a key that cannot sign, fails with the input GitHub rejected; any other answer or no answer leaves it unchecked.
export async function checkGitHubApp(
  engine: GitHubAppEngine,
  opts: {
    connectionRef: string;
    auth: GitHubAppAuth;
    privateKeyPem: string;
  },
): Promise<CredentialProbeOutcome> {
  let accessToken: string;
  try {
    ({ accessToken } = await mintGitHubAppToken(engine, opts));
  } catch (err) {
    return mintFailure(err);
  }
  try {
    return await describeGitHubAppToken(engine, { ...opts, accessToken });
  } finally {
    await engine.revokeInstallationToken({
      apiBaseUrl: opts.auth.apiBaseUrl,
      accessToken,
    });
  }
}

export interface GitHubAppGrantScope {
  repositories?: string[];
  repositoryIds?: number[];
  permissions?: Record<string, string>;
}

/* UNIT_BOUNDARY_DESCRIPTION: the key an App installation records the token for a grant's scope under. Grants with the same scope share it; a grant with no scope reaches the whole installation and shares the key for that. */
export function githubAppGrantKey(scope: GitHubAppGrantScope | null): string {
  if (scope === null) return "github-app-full";
  const canonical = JSON.stringify({
    repositories: [...(scope.repositories ?? [])].sort(),
    repositoryIds: [...(scope.repositoryIds ?? [])].sort((a, b) => a - b),
    permissions: Object.fromEntries(
      Object.entries(scope.permissions ?? {}).sort(([a], [b]) =>
        a < b ? -1 : a > b ? 1 : 0,
      ),
    ),
  });
  return `github-app-${createHash("sha256").update(canonical).digest("hex").slice(0, 16)}`;
}

/* UNIT_BOUNDARY_DESCRIPTION: the scope a grant token of an installation was made for, read back from its record: null for the token for the whole installation. */
export function appGrantScopeOf(
  entry: DerivedCredential,
): GitHubAppGrantScope | null {
  const raw = entry.inputs.scope;
  return raw === undefined || raw === "full"
    ? null
    : (JSON.parse(raw) as GitHubAppGrantScope);
}

/* UNIT_BOUNDARY_DESCRIPTION: an installation's auth narrowed to one grant scope, for minting that scope's token: the installation's own repositories and permissions give way to the scope's, and no scope mints for the whole installation. */
export function appAuthForScope(
  auth: GitHubAppAuth,
  scope: GitHubAppGrantScope | null,
): GitHubAppAuth {
  const next: GitHubAppAuth = { ...auth };
  delete next.repositories;
  delete next.repositoryIds;
  delete next.permissions;
  delete next.fullAccess;
  if (scope === null) return next;
  if (
    !scope.repositories?.length &&
    !scope.repositoryIds?.length &&
    Object.keys(scope.permissions ?? {}).length === 0
  )
    throw new Error("a scope names at least one repository or permission");
  return {
    ...next,
    ...(scope.repositories?.length
      ? { repositories: scope.repositories as [string, ...string[]] }
      : {}),
    ...(scope.repositoryIds?.length
      ? { repositoryIds: scope.repositoryIds as [number, ...number[]] }
      : {}),
    ...(scope.permissions ? { permissions: scope.permissions } : {}),
  };
}

const GRANT_TOKEN_RETRY_SEC = 300;

/* UNIT_BOUNDARY_DESCRIPTION: mints every grant token of an App installation again with the given key, each for its own scope, and writes it to its derived Secret. It answers when the installation is next due and the records to write back. The installation is due at the earliest new expiry, or a few minutes past the renewal's own lead time when GitHub failed to give a token, so that token is tried again then and not on the very next tick. A token GitHub refuses is marked on its record, for the owner to see, and is tried again with the others. A failure is logged and never thrown: one grant's token must not stop the others'. */
export async function mintAppGrantTokens(
  deps: { githubAppEngine: GitHubAppEngine; secretStore: SecretStore },
  conn: Pick<Connection, "id" | "templateId" | "contributions">,
  auth: GitHubAppAuth,
  privateKeyPem: string,
  actor: { actor: string; actorKind: "system" | "user" },
): Promise<{ due: number | undefined; derived: DerivedCredential[] }> {
  let due: number | undefined;
  const sooner = (at: number) => {
    due = due === undefined ? at : Math.min(due, at);
  };
  const derived: DerivedCredential[] = [];
  for (const entry of auth.derived ?? []) {
    try {
      const next = await mintGitHubAppToken(deps.githubAppEngine, {
        connectionRef: `connection:${conn.id}:${conn.templateId}`,
        auth: appAuthForScope(auth, appGrantScopeOf(entry)),
        privateKeyPem,
      });
      await deps.secretStore.putFields(entry.valueRef, {
        [entry.valueRef.field]: next.accessToken,
        ...buildConnectionSdsFields(conn.contributions, next.accessToken),
      });
      sooner(next.expiresAt);
      derived.push(refusalMarked(entry, null));
    } catch (err) {
      const rejection = tokenRejectionOf(err);
      const refused =
        rejection !== null &&
        isPermanentTokenRejection({ ...rejection, ownsClientSecret: true });
      const now = Math.floor(Date.now() / 1000);
      derived.push(refused ? refusalMarked(entry, now) : entry);
      securityLog("warn", "connection.grant_token_failed", {
        category: "credential",
        ...actor,
        target: conn.id,
        result: "failure",
        ...(refused ? { decision: "expired" } : {}),
        detail: {
          key: entry.key,
          error: err instanceof Error ? err.message : String(err),
        },
      });
      sooner(now + REFRESH_SKEW_SECONDS + GRANT_TOKEN_RETRY_SEC);
    }
  }
  return { due, derived };
}
