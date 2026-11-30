import { and, eq, sql, type Db, connections as connectionsTable } from "db";
import type {
  Connection,
  ConnectionAuthConfig,
  SecretRef,
} from "api-server-api";
import type { OAuthEngine } from "../infrastructure/oauth-engine.js";
import type { GitHubAppEngine } from "../infrastructure/github-app-engine.js";
import type { ConnectionTemplateRegistry } from "../domain/connection-template.js";
import {
  isPermanentTokenRejection,
  nextRefreshBackoff,
  REFRESH_BACKOFF_BASE_MS,
  REFRESH_BACKOFF_MAX_MS,
  REFRESH_SKEW_SECONDS,
  tokenRejectionOf,
} from "../domain/refresh-failure-marker.js";
import { securityLog } from "../../../core/security-log.js";
import type { SecretStore } from "../../secret-store/index.js";
import { mintClientCredentialsToken } from "./client-credentials.js";
import { refreshOAuthAccessToken } from "./oauth-token.js";
import {
  appAuthForScope,
  appGrantScopeOf,
  gitHubAppMintLockKey,
  mintGitHubAppToken,
} from "./github-app.js";
import { buildConnectionSdsFields } from "../domain/connection-sds.js";
import { createXactLock, type XactLock } from "../../../core/xact-lock.js";
import { createConnectionsRepository } from "../infrastructure/connections-repository.js";
import { withoutParentScope } from "../domain/github-parent.js";
import {
  mintUnderLock,
  renewedAuth,
  writeToken,
  type CredentialWriterDeps,
} from "./credential-writer.js";

export interface OAuthRefreshLoop {
  tickOnce(): Promise<{ refreshed: number; failed: number; skipped: number }>;
}

interface RefreshDeps {
  db: Db;
  engine: OAuthEngine;
  githubAppEngine: GitHubAppEngine;
  templates: ConnectionTemplateRegistry;
  secretStore: SecretStore;
  connectionLock?: XactLock;
  refreshSkewSeconds?: number;
  backoffBaseMs?: number;
  backoffMaxMs?: number;
  now?: () => number;
  log?: (msg: string) => void;
}

export function createOAuthRefreshLoop(deps: RefreshDeps): OAuthRefreshLoop {
  const skewSec = deps.refreshSkewSeconds ?? REFRESH_SKEW_SECONDS;
  const backoffBaseMs = deps.backoffBaseMs ?? REFRESH_BACKOFF_BASE_MS;
  const backoffMaxMs = deps.backoffMaxMs ?? REFRESH_BACKOFF_MAX_MS;
  const now = deps.now ?? (() => Date.now());
  const log =
    deps.log ?? ((m) => process.stderr.write(`[oauth-refresh] ${m}\n`));
  let running = false;

  async function tick(): Promise<{
    refreshed: number;
    failed: number;
    skipped: number;
  }> {
    if (running) return { refreshed: 0, failed: 0, skipped: 0 };
    running = true;
    let refreshed = 0;
    let failed = 0;
    let skipped = 0;
    const startedAt = now();
    try {
      const due = await createConnectionsRepository(deps.db).listDue(skewSec);
      for (const conn of due) {
        if (conn.auth.kind === "oauth" && !conn.auth.refreshTokenRef) continue;
        if (
          conn.auth.kind === "github-app" &&
          conn.isParent &&
          !conn.auth.derived?.length
        )
          continue;
        const state =
          "refreshBackoff" in conn.auth ? conn.auth.refreshBackoff : undefined;
        if (state && startedAt < state.nextAttempt * 1000) {
          skipped++;
          continue;
        }
        try {
          if (conn.auth.kind === "oauth") {
            await refreshOne(conn, conn.auth, deps);
          } else if (conn.auth.kind === "client-credentials") {
            await remintOne(conn, conn.auth, deps);
          } else if (conn.auth.kind === "github-app" && conn.isParent) {
            await remintGitHubAppGrantTokens(conn, conn.auth, deps);
          } else if (conn.auth.kind === "github-app") {
            await remintGitHubAppOne(conn, conn.auth, deps);
          } else {
            continue;
          }
          refreshed++;
        } catch (err) {
          failed++;
          if (
            isPermanentAuthFailure(err, conn.auth) &&
            (await markRefreshFailure(conn, err, deps, now(), log))
          ) {
            continue;
          }
          const backoff = nextRefreshBackoff(
            state,
            startedAt,
            backoffBaseMs,
            backoffMaxMs,
          );
          await recordBackoff(conn, backoff, deps);
          log(
            `connection ${conn.id} refresh failed (attempt ${backoff.failures}, ` +
              `retry in ${backoff.nextAttempt - Math.floor(startedAt / 1000)}s): ${(err as Error).message}`,
          );
        }
      }
    } finally {
      running = false;
    }
    return { refreshed, failed, skipped };
  }

  return { tickOnce: tick };
}

async function recordBackoff(
  conn: Connection,
  backoff: { failures: number; nextAttempt: number },
  deps: { db: Db },
): Promise<void> {
  if (
    conn.auth.kind === "header" ||
    conn.auth.kind === "sigv4" ||
    conn.auth.kind === "none"
  ) {
    return;
  }
  const auth = conn.auth;
  try {
    await deps.db
      .update(connectionsTable)
      .set({
        auth: sql`jsonb_set(${connectionsTable.auth}, '{refreshBackoff}', ${JSON.stringify(backoff)}::jsonb)`,
      })
      .where(
        and(
          eq(connectionsTable.id, conn.id),
          sql`${connectionsTable.auth} ->> 'expiresAt' IS NOT DISTINCT FROM ${auth.expiresAt === undefined ? null : String(auth.expiresAt)}`,
          sql`${connectionsTable.auth} ->> 'connectedAt' IS NOT DISTINCT FROM ${auth.connectedAt === undefined ? null : String(auth.connectedAt)}`,
        ),
      );
  } catch {}
}

function isPermanentAuthFailure(
  err: unknown,
  auth: ConnectionAuthConfig,
): boolean {
  const rejection = tokenRejectionOf(err);
  if (!rejection) return false;
  return isPermanentTokenRejection({
    ...rejection,
    ownsClientSecret: ownsClientSecret(auth),
  });
}

function ownsClientSecret(auth: ConnectionAuthConfig): boolean {
  switch (auth.kind) {
    case "oauth":
      return auth.clientSecretRef !== undefined;
    case "client-credentials":
    case "github-app":
      return true;
    case "header":
    case "sigv4":
    case "none":
      return false;
  }
}

async function markRefreshFailure(
  conn: Connection,
  err: unknown,
  deps: { db: Db },
  nowMs: number,
  log: (msg: string) => void,
): Promise<boolean> {
  if (
    conn.auth.kind === "header" ||
    conn.auth.kind === "sigv4" ||
    conn.auth.kind === "none"
  ) {
    return false;
  }
  const auth = conn.auth;
  let markedRows: number;
  try {
    const result = await deps.db
      .update(connectionsTable)
      .set({
        auth: sql`jsonb_set(${connectionsTable.auth}, '{refreshFailedAt}', to_jsonb(${Math.floor(nowMs / 1000)}::bigint))`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(connectionsTable.id, conn.id),
          sql`${connectionsTable.auth} ->> 'expiresAt' IS NOT DISTINCT FROM ${auth.expiresAt === undefined ? null : String(auth.expiresAt)}`,
          sql`${connectionsTable.auth} ->> 'connectedAt' IS NOT DISTINCT FROM ${auth.connectedAt === undefined ? null : String(auth.connectedAt)}`,
        ),
      )
      .returning({ id: connectionsTable.id });
    markedRows = result.length;
  } catch (writeErr) {
    log(
      `connection ${conn.id} refresh-failure marker write failed: ` +
        `${(writeErr as Error).message}`,
    );
    return false;
  }
  if (markedRows === 0) return false;
  const rejection = tokenRejectionOf(err);
  securityLog("warn", "connection.refresh_permanent_failure", {
    category: "credential",
    actor: "system:oauth-refresh",
    actorKind: "system",
    target: conn.id,
    result: "failure",
    decision: "expired",
    detail: {
      templateId: conn.templateId,
      authKind: conn.auth.kind,
      ...(rejection
        ? {
            ...(rejection.oauthError
              ? { oauthError: rejection.oauthError }
              : {}),
            ...(rejection.status !== undefined
              ? { status: rejection.status }
              : {}),
          }
        : {}),
    },
  });
  return true;
}

export function connectionRefreshLockKey(connectionId: string): string {
  return `connection:refresh:${connectionId}`;
}

async function refreshOne(
  conn: Connection,
  auth: Extract<ConnectionAuthConfig, { kind: "oauth" }>,
  deps: {
    engine: OAuthEngine;
    githubAppEngine: GitHubAppEngine;
    templates: ConnectionTemplateRegistry;
    secretStore: SecretStore;
    db: Db;
    connectionLock?: XactLock;
  },
): Promise<void> {
  await mintUnderLock(
    conn,
    auth,
    writerDeps(deps, connectionRefreshLockKey(conn.id)),
    async (fresh, freshAuth) => {
      const next = await refreshOAuthAccessToken({
        conn: fresh,
        auth: freshAuth,
        engine: deps.engine,
        githubAppEngine: deps.githubAppEngine,
        templates: deps.templates,
        secretStore: deps.secretStore,
        children: createConnectionsRepository(deps.db),
      });
      return renewedAuth(withoutParentScope(fresh, freshAuth), next.expiresAt);
    },
  );
}

export async function remintOne(
  conn: Connection,
  auth: Extract<ConnectionAuthConfig, { kind: "client-credentials" }>,
  deps: {
    engine: OAuthEngine;
    secretStore: SecretStore;
    db: Db;
    connectionLock?: XactLock;
  },
): Promise<void> {
  await mintUnderLock(
    conn,
    auth,
    writerDeps(deps, connectionRefreshLockKey(conn.id)),
    async (fresh, freshAuth) => {
      const clientSecret = await deps.secretStore.getField(
        freshAuth.clientSecretRef,
      );
      if (!clientSecret) {
        throw new Error(
          `client secret missing at ${freshAuth.clientSecretRef.path}`,
        );
      }
      const next = await mintClientCredentialsToken(deps.engine, {
        connectionRef: `connection:${conn.id}:${conn.templateId}`,
        auth: freshAuth,
        clientSecret,
      });
      await writeToken(deps.secretStore, fresh, freshAuth, next.accessToken);
      return renewedAuth(freshAuth, next.expiresAt);
    },
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: an App installation's grant tokens renew together, minted again with the App's key under the installation's mint lock, and the installation's renewal date moves to the earliest new expiry. A token GitHub fails to give is logged and tried again in a few minutes; it never marks the installation failed, since that would stop the renewal of every other grant's token. */
export async function remintGitHubAppGrantTokens(
  conn: Connection,
  auth: Extract<ConnectionAuthConfig, { kind: "github-app" }>,
  deps: {
    githubAppEngine: GitHubAppEngine;
    secretStore: SecretStore;
    db: Db;
    connectionLock?: XactLock;
  },
): Promise<void> {
  await mintUnderLock(
    conn,
    auth,
    writerDeps(deps, gitHubAppMintLockKey(conn.id)),
    async (fresh, freshAuth) => {
      const privateKeyPem = await deps.secretStore.getField(
        freshAuth.privateKeyRef,
      );
      if (!privateKeyPem)
        throw new Error(
          `private key missing at ${freshAuth.privateKeyRef.path}`,
        );
      let earliest: number | undefined;
      for (const entry of freshAuth.derived ?? []) {
        try {
          const next = await mintGitHubAppToken(deps.githubAppEngine, {
            connectionRef: `connection:${fresh.id}:${fresh.templateId}`,
            auth: appAuthForScope(freshAuth, appGrantScopeOf(entry)),
            privateKeyPem,
          });
          await deps.secretStore.putFields(entry.valueRef, {
            [entry.valueRef.field]: next.accessToken,
            ...buildConnectionSdsFields(fresh.contributions, next.accessToken),
          });
          earliest =
            earliest === undefined
              ? next.expiresAt
              : Math.min(earliest, next.expiresAt);
        } catch (err) {
          securityLog("warn", "connection.grant_token_failed", {
            category: "credential",
            actor: "system:oauth-refresh",
            actorKind: "system",
            target: fresh.id,
            result: "failure",
            detail: {
              key: entry.key,
              error: err instanceof Error ? err.message : String(err),
            },
          });
          const retryAt = Math.floor(Date.now() / 1000) + GRANT_TOKEN_RETRY_SEC;
          earliest =
            earliest === undefined ? retryAt : Math.min(earliest, retryAt);
        }
      }
      return {
        ...freshAuth,
        ...(earliest !== undefined ? { expiresAt: earliest } : {}),
      };
    },
  );
}

const GRANT_TOKEN_RETRY_SEC = 300;

export async function remintGitHubAppOne(
  conn: Connection,
  auth: Extract<ConnectionAuthConfig, { kind: "github-app" }>,
  deps: {
    githubAppEngine: GitHubAppEngine;
    secretStore: SecretStore;
    db: Db;
    connectionLock?: XactLock;
  },
): Promise<void> {
  let refusedKey: { ref: SecretRef; pem: string } | undefined;
  try {
    await mintUnderLock(
      conn,
      auth,
      writerDeps(deps, gitHubAppMintLockKey(conn.id)),
      async (fresh, freshAuth) => {
        const privateKeyPem = await deps.secretStore.getField(
          freshAuth.privateKeyRef,
        );
        if (!privateKeyPem) {
          throw new Error(
            `private key missing at ${freshAuth.privateKeyRef.path}`,
          );
        }
        const next = await mintGitHubAppToken(deps.githubAppEngine, {
          connectionRef: `connection:${conn.id}:${conn.templateId}`,
          auth: freshAuth,
          privateKeyPem,
        }).catch((err: unknown) => {
          if (tokenRejectionOf(err)?.status === 401)
            refusedKey = { ref: freshAuth.privateKeyRef, pem: privateKeyPem };
          throw err;
        });
        await writeToken(deps.secretStore, fresh, freshAuth, next.accessToken);
        return renewedAuth(freshAuth, next.expiresAt);
      },
    );
  } catch (err) {
    if (conn.parentId && refusedKey)
      await markInstallationKeyRefused(conn, conn.parentId, refusedKey, deps);
    throw err;
  }
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: a connection made from a GitHub App installation
 * mints with the installation's key, and the installation itself mints nothing
 * in the refresh loop. So when GitHub answers 401 to that key, the
 * installation is marked expired here: it then says its key needs replacing,
 * and adding a new key clears the mark and mints every connection made from
 * it again. A 404 (the installation is gone) or a refused scope marks only the
 * connection. Under the installation's mint lock, the mark is written only
 * while the stored key is still the one GitHub refused, so a key replaced in
 * the meantime is never marked. A failed write is logged and never hides the
 * mint's own error.
 */
async function markInstallationKeyRefused(
  child: Connection,
  parentId: string,
  refused: { ref: SecretRef; pem: string },
  deps: { db: Db; secretStore: SecretStore; connectionLock?: XactLock },
): Promise<void> {
  const lock = deps.connectionLock ?? createXactLock(deps.db);
  try {
    const marked = await lock(gitHubAppMintLockKey(parentId), async () => {
      const current = await deps.secretStore.getField(refused.ref);
      if (current !== refused.pem) return false;
      const result = await deps.db
        .update(connectionsTable)
        .set({
          auth: sql`jsonb_set(${connectionsTable.auth}, '{refreshFailedAt}', to_jsonb(${Math.floor(Date.now() / 1000)}::bigint))`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(connectionsTable.id, parentId),
            sql`${connectionsTable.auth} ->> 'kind' = 'github-app'`,
            sql`(${connectionsTable.auth} -> 'refreshFailedAt') IS NULL`,
          ),
        )
        .returning({ id: connectionsTable.id });
      return result.length > 0;
    });
    if (!marked) return;
    securityLog("warn", "connection.installation_key_refused", {
      category: "credential",
      actor: "system:oauth-refresh",
      actorKind: "system",
      target: parentId,
      result: "failure",
      decision: "expired",
      detail: { childId: child.id, templateId: child.templateId, status: 401 },
    });
  } catch (writeErr) {
    process.stderr.write(
      `[oauth-refresh] installation ${parentId} key-refused marker write failed: ${(writeErr as Error).message}\n`,
    );
  }
}

function writerDeps(
  deps: { db: Db; secretStore: SecretStore; connectionLock?: XactLock },
  lockKey: string,
): CredentialWriterDeps {
  return {
    repo: createConnectionsRepository(deps.db),
    secretStore: deps.secretStore,
    connectionLock: deps.connectionLock ?? createXactLock(deps.db),
    lockKey,
  };
}
