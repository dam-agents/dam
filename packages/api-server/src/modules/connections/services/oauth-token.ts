import type {
  DerivedCredential,
  Connection,
  ConnectionAuthConfig,
  GitHubUserTokenScope,
} from "api-server-api";
import { TRPCError } from "@trpc/server";
import type { XactLock } from "../../../core/xact-lock.js";
import type { SecretStore } from "../../secret-store/index.js";
import type { ConnectionsRepository } from "../infrastructure/connections-repository.js";
import type {
  OAuthEngine,
  OAuthProvider,
} from "../infrastructure/oauth-engine.js";
import type { GitHubAppEngine } from "../infrastructure/github-app-engine.js";
import {
  oauthClientIdFor,
  operatorAppFor,
  type ConnectionTemplateRegistry,
} from "../domain/connection-template.js";
import { discoverMcpAuth } from "../infrastructure/mcp-discovery.js";
import { buildConnectionSdsFields } from "../domain/connection-sds.js";
import { earliestExpiry } from "../domain/github-user-token-scope.js";
import { scopeGitHubUserToken, type OAuthClient } from "./github-user-token.js";
import {
  rederiveGitHubChildren,
  rederiveGitHubGrantTokens,
  type ChildTokenDeps,
} from "./github-children.js";
import { mintUnderLock, renewedAuth } from "./credential-writer.js";
import { withoutParentScope } from "../domain/github-parent.js";

export type OAuthAuth = Extract<ConnectionAuthConfig, { kind: "oauth" }>;

const EXPIRY_SKEW_SECONDS = 60;

/* UNIT_BOUNDARY_DESCRIPTION: the access token of a Connection's OAuth credential, refreshed under the Connection's refresh lock first when it is about to expire, so a request the platform sends as the owner does not fail on an expired token. `lockKey` is the Connection's refresh lock, which the caller knows without this module reaching the refresh loop. Null when its Secret holds no token. */
export async function oauthAccessToken(opts: {
  conn: Connection;
  auth: OAuthAuth;
  repo: Pick<ConnectionsRepository, "getById" | "updateAuth">;
  secretStore: SecretStore;
  connectionLock: XactLock;
  lockKey: string;
  engine: OAuthEngine;
  githubAppEngine: GitHubAppEngine;
  templates: ConnectionTemplateRegistry;
  children: ChildTokenDeps["repo"];
  now?: () => number;
}): Promise<string | null> {
  const { conn, auth, secretStore } = opts;
  const expiring =
    auth.expiresAt !== undefined &&
    auth.expiresAt <= (opts.now?.() ?? Date.now()) / 1000 + EXPIRY_SKEW_SECONDS;
  if (expiring && auth.refreshTokenRef) {
    await mintUnderLock(
      conn,
      auth,
      {
        repo: opts.repo,
        secretStore,
        connectionLock: opts.connectionLock,
        lockKey: opts.lockKey,
      },
      async (fresh, freshAuth) => {
        const next = await refreshOAuthAccessToken({
          conn: fresh,
          auth: freshAuth,
          engine: opts.engine,
          githubAppEngine: opts.githubAppEngine,
          templates: opts.templates,
          secretStore,
          children: opts.children,
        });
        return renewedAuth(
          withoutParentScope(fresh, freshAuth),
          next.expiresAt,
        );
      },
    );
  }
  return secretStore.getField(auth.accessTokenRef);
}

export async function resolveOAuthClientSecret(opts: {
  conn: Connection;
  auth: OAuthAuth;
  templates: ConnectionTemplateRegistry;
  secretStore: SecretStore;
}): Promise<string | undefined> {
  const template = opts.templates.get(opts.conn.templateId);
  if (opts.auth.clientSecretRef) {
    const stored = await opts.secretStore.getField(opts.auth.clientSecretRef);
    if (stored) return stored;
  }
  if (template?.authKind !== "oauth") return undefined;
  const app = operatorAppFor(template, opts.auth.host);
  if (
    template.hostApps &&
    opts.auth.host &&
    !opts.auth.clientSecretRef &&
    !app.clientId
  ) {
    throw new Error(
      `No GitHub app is registered for ${opts.auth.host} any more. Move this sign-in to another host, or connect it again with your own app.`,
    );
  }
  return app.clientSecret;
}

export async function resolveOAuthClient(opts: {
  conn: Connection;
  auth: OAuthAuth;
  templates: ConnectionTemplateRegistry;
  secretStore: SecretStore;
}): Promise<OAuthClient> {
  const clientSecret = await resolveOAuthClientSecret(opts);
  return {
    clientId: oauthClientIdFor(
      opts.templates.get(opts.conn.templateId),
      opts.auth,
    ),
    ...(clientSecret ? { clientSecret } : {}),
  };
}

export async function oauthProviderFor(opts: {
  conn: Connection;
  auth: OAuthAuth;
  templates: ConnectionTemplateRegistry;
  secretStore: SecretStore;
}): Promise<OAuthProvider> {
  const { conn, auth } = opts;
  const template = opts.templates.get(conn.templateId);
  const templateScopes =
    template?.authKind === "oauth" && template.scopes?.length
      ? template.scopes
      : undefined;
  const dynamicMcp =
    template?.authKind === "oauth" && template.dynamicRegistration === true;
  const scopes = dynamicMcp
    ? (auth.requestedScopes ?? auth.scopes)
    : (templateScopes ?? auth.scopes);
  const { clientId, clientSecret } = await resolveOAuthClient(opts);
  return {
    id: `connection:${conn.id}:${conn.templateId}`,
    authorizationUrl: auth.authorizationUrl,
    tokenEndpoint: auth.tokenUrl,
    clientId,
    ...(clientSecret ? { clientSecret } : {}),
    scopes,
    ...(auth.resource ? { resource: auth.resource } : {}),
    ...(auth.tokenEndpointAcceptJson ? { tokenEndpointAcceptJson: true } : {}),
    ...(auth.extraAuthParams ? { extraAuthParams: auth.extraAuthParams } : {}),
  };
}

export async function oauthProviderForSignIn(opts: {
  conn: Connection;
  auth: OAuthAuth;
  templates: ConnectionTemplateRegistry;
  secretStore: SecretStore;
}): Promise<OAuthProvider> {
  const provider = await oauthProviderFor(opts);
  const template = opts.templates.get(opts.conn.templateId);
  if (template?.authKind !== "oauth" || !template.dynamicRegistration)
    return provider;
  const url = template.mcpUrl ?? opts.conn.inputs.url;
  if (typeof url !== "string")
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "MCP connection has no endpoint to rediscover",
    });
  const metadata = await discoverMcpAuth(new URL(url));
  if (!metadata)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "MCP OAuth metadata could not be rediscovered; try signing in again later",
    });
  if (
    metadata.authorizationEndpoint !== provider.authorizationUrl ||
    metadata.tokenEndpoint !== provider.tokenEndpoint
  )
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "MCP authorization server changed; create a new connection to sign in",
    });
  if (metadata.source === "authorization-server")
    return opts.auth.resource
      ? provider
      : { ...provider, scopes: template.scopes ?? [] };
  if (opts.auth.resource && metadata.resource !== opts.auth.resource)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "MCP resource metadata changed; try signing in again later or create a new connection",
    });
  return {
    ...provider,
    scopes: metadata.scopes ?? template.scopes ?? [],
    resource: metadata.resource,
  };
}

export async function refreshOAuthAccessToken(opts: {
  conn: Connection;
  auth: OAuthAuth;
  engine: OAuthEngine;
  githubAppEngine: GitHubAppEngine;
  templates: ConnectionTemplateRegistry;
  secretStore: SecretStore;
  children: ChildTokenDeps["repo"];
}): Promise<{
  expiresAt: number | undefined;
  derived?: DerivedCredential[];
}> {
  const { conn, auth, secretStore } = opts;
  const connectionRef = `connection:${conn.id}:${conn.templateId}`;
  const provider = await oauthProviderFor(opts);
  const client: OAuthClient = {
    clientId: provider.clientId,
    ...(provider.clientSecret ? { clientSecret: provider.clientSecret } : {}),
  };
  const scope = auth.githubUserTokenScope;

  const refreshToken = auth.refreshTokenRef
    ? await secretStore.getField(auth.refreshTokenRef)
    : null;
  if (!refreshToken && scope) {
    const stored = await secretStore.getField(auth.accessTokenRef);
    if (!stored) {
      throw new Error(`access token missing at ${auth.accessTokenRef.path}`);
    }
    return injectScopedToken(
      { ...opts, connectionRef, client, scope },
      { accessToken: stored },
    );
  }
  if (!auth.refreshTokenRef) {
    throw new Error("no refresh token ref");
  }
  if (!refreshToken) {
    throw new Error(`refresh token missing at ${auth.refreshTokenRef.path}`);
  }

  const next = await opts.engine.refresh({ provider, refreshToken });

  const fields: Record<string, string> = { access_token: next.accessToken };
  if (next.refreshToken) fields.refresh_token = next.refreshToken;
  if (conn.isParent) {
    await secretStore.putFields(auth.accessTokenRef, fields);
    const childrenExpireAt = await rederiveGitHubChildren(
      {
        repo: opts.children,
        secretStore,
        githubAppEngine: opts.githubAppEngine,
      },
      conn,
      next,
      client,
    );
    const grants = await rederiveGitHubGrantTokens(
      { secretStore, githubAppEngine: opts.githubAppEngine },
      conn,
      next,
      client,
    );
    return {
      expiresAt: earliestExpiry(childrenExpireAt, grants.expiresAt),
      ...(grants.derived ? { derived: grants.derived } : {}),
    };
  }
  if (!scope) {
    await secretStore.putFields(auth.accessTokenRef, {
      ...fields,
      ...buildConnectionSdsFields(conn.contributions, next.accessToken),
    });
    return { expiresAt: next.expiresAt };
  }

  await secretStore.putFields(auth.accessTokenRef, fields);
  return injectScopedToken({ ...opts, connectionRef, client, scope }, next);
}

async function injectScopedToken(
  opts: {
    conn: Connection;
    auth: OAuthAuth;
    githubAppEngine: GitHubAppEngine;
    secretStore: SecretStore;
    connectionRef: string;
    client: OAuthClient;
    scope: GitHubUserTokenScope;
  },
  userToken: { accessToken: string; expiresAt?: number | undefined },
): Promise<{ expiresAt: number | undefined }> {
  const scoped = await scopeGitHubUserToken(opts.githubAppEngine, {
    connectionRef: opts.connectionRef,
    auth: opts.auth,
    scope: opts.scope,
    client: opts.client,
    accessToken: userToken.accessToken,
  });
  await opts.secretStore.putFields(
    opts.auth.accessTokenRef,
    buildConnectionSdsFields(opts.conn.contributions, scoped.accessToken),
  );
  return { expiresAt: earliestExpiry(userToken.expiresAt, scoped.expiresAt) };
}
