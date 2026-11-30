import { createHash } from "node:crypto";
import type {
  Connection,
  ConnectionAuthConfig,
  DerivedCredential,
  GitHubUserTokenScope,
} from "api-server-api";
import type { GitHubAppEngine } from "../infrastructure/github-app-engine.js";
import type { ConnectionsRepository } from "../infrastructure/connections-repository.js";
import type { SecretStore } from "../../secret-store/index.js";
import { buildConnectionSdsFields } from "../domain/connection-sds.js";
import {
  earliestExpiry,
  gitHubUserTokenApiBase,
} from "../domain/github-user-token-scope.js";
import {
  isPermanentTokenRejection,
  nextRefreshBackoff,
  REFRESH_SKEW_SECONDS,
  tokenRejectionOf,
  withoutRefreshFailureMarker,
} from "../domain/refresh-failure-marker.js";
import { scopeGitHubUserToken, type OAuthClient } from "./github-user-token.js";
import { securityLog } from "../../../core/security-log.js";

// UNIT_BOUNDARY_DESCRIPTION: the connections made from a GitHub sign-in hold no token of their own to renew: each one injects the sign-in's user token for full access, or the token GitHub derives from it for its scope. After the sign-in's user token changes, under the sign-in's refresh lock, every one of them gets a token from the new one. A connection whose scope GitHub refuses reads expired and the others are still renewed, so one connection's narrowing never costs its siblings their access. A connection whose token GitHub fails to give without refusing it — a 5xx, no answer — is retried on a widening backoff held on it, and the sign-in's next renewal moves up to that retry, so one transient error costs minutes rather than the user token's lifetime.
type OAuthAuth = Extract<ConnectionAuthConfig, { kind: "oauth" }>;

export interface ChildTokenDeps {
  repo: Pick<ConnectionsRepository, "listChildren" | "updateAuth">;
  secretStore: SecretStore;
  githubAppEngine: GitHubAppEngine;
}

export interface UserToken {
  accessToken: string;
  expiresAt?: number | undefined;
}

export async function childUserToken(
  deps: Pick<ChildTokenDeps, "githubAppEngine">,
  child: Pick<Connection, "id" | "templateId">,
  auth: OAuthAuth,
  userToken: UserToken,
  client: OAuthClient,
): Promise<{ accessToken: string; expiresAt?: number; accountLogin?: string }> {
  const scope = auth.githubUserTokenScope;
  if (!scope) {
    if (!auth.fullAccess) {
      throw new Error(
        `connection ${child.id} names neither a scope nor full access`,
      );
    }
    return {
      accessToken: userToken.accessToken,
      ...(userToken.expiresAt !== undefined
        ? { expiresAt: userToken.expiresAt }
        : {}),
    };
  }
  const scoped = await scopeGitHubUserToken(deps.githubAppEngine, {
    connectionRef: `connection:${child.id}:${child.templateId}`,
    auth,
    scope,
    client,
    accessToken: userToken.accessToken,
  });
  const expiresAt = earliestExpiry(userToken.expiresAt, scoped.expiresAt);
  return {
    accessToken: scoped.accessToken,
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    ...(scoped.accountLogin ? { accountLogin: scoped.accountLogin } : {}),
  };
}

export async function writeChildToken(
  secretStore: SecretStore,
  child: Pick<Connection, "contributions">,
  auth: OAuthAuth,
  token: string,
): Promise<void> {
  await secretStore.putFields(auth.accessTokenRef, {
    [auth.accessTokenRef.field]: token,
    ...buildConnectionSdsFields(child.contributions, token),
  });
}

export async function describedUserTokenScope(
  engine: GitHubAppEngine,
  connectionRef: string,
  auth: OAuthAuth,
  scope: GitHubUserTokenScope,
  userToken: string,
  accountLogin: string | undefined,
): Promise<GitHubUserTokenScope> {
  const described: GitHubUserTokenScope = {
    ...scope,
    ...(accountLogin ? { targetLogin: accountLogin } : {}),
  };
  delete described.repositoryNames;
  const ids = scope.repositoryIds;
  if (!ids) return described;
  try {
    const probe = await engine.readUserInstallations({
      id: connectionRef,
      apiBaseUrl: gitHubUserTokenApiBase(auth.host),
      accessToken: userToken,
    });
    const names = new Map(
      (
        probe.installations.find((i) => i.targetId === scope.targetId)
          ?.repositories ?? []
      ).map((r) => [r.id, r.name] as const),
    );
    const repositoryNames = ids.flatMap((id) => {
      const name = names.get(id);
      return name ? [name] : [];
    });
    return repositoryNames.length === ids.length
      ? { ...described, repositoryNames }
      : described;
  } catch {
    return described;
  }
}

export async function rederiveGitHubChildren(
  deps: ChildTokenDeps,
  parent: Connection,
  userToken: UserToken,
  client: OAuthClient,
): Promise<number | undefined> {
  let earliest = userToken.expiresAt;
  for (const child of await deps.repo.listChildren(parent.id)) {
    if (child.auth.kind !== "oauth") continue;
    const auth = child.auth;
    try {
      const next = await childUserToken(deps, child, auth, userToken, client);
      await writeChildToken(deps.secretStore, child, auth, next.accessToken);
      const renewed: OAuthAuth = { ...withoutRefreshFailureMarker(auth) };
      delete renewed.expiresAt;
      await deps.repo.updateAuth(child.id, {
        ...renewed,
        connectedAt: auth.connectedAt ?? Math.floor(Date.now() / 1000),
        ...(next.expiresAt !== undefined ? { expiresAt: next.expiresAt } : {}),
      });
      earliest = earliestExpiry(earliest, next.expiresAt);
    } catch (err) {
      const nowMs = Date.now();
      const unmarked = withoutRefreshFailureMarker(auth);
      const permanent = isRefusal(err, parent);
      const backoff = permanent
        ? undefined
        : nextRefreshBackoff(auth.refreshBackoff, nowMs);
      await deps.repo.updateAuth(
        child.id,
        backoff
          ? { ...unmarked, refreshBackoff: backoff }
          : { ...unmarked, refreshFailedAt: Math.floor(nowMs / 1000) },
      );
      if (backoff) {
        earliest = earliestExpiry(
          earliest,
          backoff.nextAttempt + REFRESH_SKEW_SECONDS,
        );
      }
      securityLog("warn", "connection.child_token_failed", {
        category: "credential",
        actor: "system:oauth-refresh",
        actorKind: "system",
        target: child.id,
        result: "failure",
        ...(permanent ? { decision: "expired" } : {}),
        detail: {
          parentId: parent.id,
          error: err instanceof Error ? err.message : String(err),
          ...(backoff
            ? { attempt: backoff.failures, retryAt: backoff.nextAttempt }
            : {}),
        },
      });
    }
  }
  return earliest;
}

function isRefusal(err: unknown, parent: Connection): boolean {
  const rejection = tokenRejectionOf(err);
  if (!rejection) return false;
  return isPermanentTokenRejection({
    ...rejection,
    ownsClientSecret:
      parent.auth.kind === "oauth" && parent.auth.clientSecretRef !== undefined,
  });
}

/* UNIT_BOUNDARY_DESCRIPTION: the key a GitHub sign-in records the token for a grant's scope under. Grants with the same scope share it, so the same scope always gives the same key; a grant with no scope reaches all the sign-in does and shares the key for that. */
export function githubGrantKey(scope: GitHubUserTokenScope | null): string {
  if (scope === null) return "github-full";
  const canonical = JSON.stringify({
    targetId: scope.targetId,
    repositoryIds: [...(scope.repositoryIds ?? [])].sort((a, b) => a - b),
    permissions: Object.fromEntries(
      Object.entries(scope.permissions ?? {}).sort(([a], [b]) =>
        a < b ? -1 : a > b ? 1 : 0,
      ),
    ),
  });
  return `github-${createHash("sha256").update(canonical).digest("hex").slice(0, 16)}`;
}

/* UNIT_BOUNDARY_DESCRIPTION: the scope a grant token of a sign-in was made for, read back from its record: null for the token that reaches all the sign-in does. */
export function grantTokenScopeOf(
  entry: DerivedCredential,
): GitHubUserTokenScope | null {
  const raw = entry.inputs.scope;
  return raw === undefined || raw === "full"
    ? null
    : (JSON.parse(raw) as GitHubUserTokenScope);
}

/* UNIT_BOUNDARY_DESCRIPTION: a token for one grant scope of a sign-in, from the sign-in's user token: the user token itself for a grant with no scope, otherwise the token GitHub derives for the scope, as for a connection made from the sign-in. */
export function grantUserToken(
  deps: Pick<ChildTokenDeps, "githubAppEngine">,
  parent: Pick<Connection, "id" | "templateId">,
  auth: OAuthAuth,
  scope: GitHubUserTokenScope | null,
  userToken: UserToken,
  client: OAuthClient,
): Promise<{ accessToken: string; expiresAt?: number; accountLogin?: string }> {
  const asChild: OAuthAuth = { ...auth };
  delete asChild.githubUserTokenScope;
  delete asChild.fullAccess;
  return childUserToken(
    deps,
    parent,
    scope === null
      ? { ...asChild, fullAccess: true }
      : { ...asChild, githubUserTokenScope: scope },
    userToken,
    client,
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: a derived credential's record with the mark that GitHub refused to renew it, or with that mark gone once it renews. The mark is what the owner is shown; the scope that was refused stays, so a repaired account renews it again. */
export function refusalMarked(
  entry: DerivedCredential,
  refusedAt: number | null,
): DerivedCredential {
  const inputs = { ...entry.inputs };
  delete inputs.refusedAt;
  return {
    ...entry,
    inputs:
      refusedAt === null ? inputs : { ...inputs, refusedAt: String(refusedAt) },
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: after a sign-in's user token changes, every grant token recorded with the sign-in gets a token from the new one, under the sign-in's refresh lock. A token GitHub fails to give is logged and the others are still renewed; one GitHub refuses is marked on its record, for the owner to see, and one that failed for another reason keeps its record as it was. It answers the earliest expiry and the records to write back. */
export async function rederiveGitHubGrantTokens(
  deps: Pick<ChildTokenDeps, "secretStore" | "githubAppEngine">,
  parent: Connection,
  userToken: UserToken,
  client: OAuthClient,
): Promise<{ expiresAt: number | undefined; derived?: DerivedCredential[] }> {
  if (parent.auth.kind !== "oauth" || !parent.auth.derived?.length)
    return { expiresAt: userToken.expiresAt };
  const auth = parent.auth;
  let earliest = userToken.expiresAt;
  const derived: DerivedCredential[] = [];
  for (const entry of auth.derived ?? []) {
    try {
      const next = await grantUserToken(
        deps,
        parent,
        auth,
        grantTokenScopeOf(entry),
        userToken,
        client,
      );
      await deps.secretStore.putFields(entry.valueRef, {
        [entry.valueRef.field]: next.accessToken,
        ...buildConnectionSdsFields(parent.contributions, next.accessToken),
      });
      earliest = earliestExpiry(earliest, next.expiresAt);
      derived.push(refusalMarked(entry, null));
    } catch (err) {
      const refused = isRefusal(err, parent);
      derived.push(
        refused ? refusalMarked(entry, Math.floor(Date.now() / 1000)) : entry,
      );
      securityLog("warn", "connection.grant_token_failed", {
        category: "credential",
        actor: "system:oauth-refresh",
        actorKind: "system",
        target: parent.id,
        result: "failure",
        ...(refused ? { decision: "expired" } : {}),
        detail: {
          key: entry.key,
          error: err instanceof Error ? err.message : String(err),
        },
      });
    }
  }
  return { expiresAt: earliest, derived };
}
