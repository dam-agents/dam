import { ZodError } from "zod";
import { TRPCError } from "@trpc/server";
import {
  providerTypeForTemplateId,
  type Connection,
  type ConnectionAuthConfig,
  type SecretRef,
} from "api-server-api";
import type { OAuthEngine } from "../infrastructure/oauth-engine.js";
import type { ConnectionsRepository } from "../infrastructure/connections-repository.js";
import {
  isRetiredHost,
  type ConnectionTemplateRegistry,
} from "../domain/connection-template.js";
import { buildConnectionSdsFields } from "../domain/connection-sds.js";
import { withoutRefreshFailureMarker } from "../domain/refresh-failure-marker.js";
import { applyCallbackAlias } from "../domain/oauth-callback-url.js";
import { upsertGitconfigContribution } from "../domain/gitconfig-contribution.js";
import { resolveGitHubIdentity } from "../infrastructure/github-identity.js";
import type { GitHubAppEngine } from "../infrastructure/github-app-engine.js";
import { earliestExpiry } from "../domain/github-user-token-scope.js";
import type { SecretStore } from "../../secret-store/index.js";
import type { RuntimeMutator } from "../../runtime-delivery/index.js";
import type { XactLock } from "../../../core/xact-lock.js";
import { connectionRefreshLockKey } from "./oauth-refresh.js";
import {
  oauthProviderForSignIn,
  resolveOAuthClientSecret,
} from "./oauth-token.js";
import { scopeGitHubUserToken, type OAuthClient } from "./github-user-token.js";
import {
  rederiveGitHubChildren,
  rederiveGitHubGrantTokens,
} from "./github-children.js";
import { withoutParentScope } from "../domain/github-parent.js";
import { recordAccountLabel } from "./account-label.js";
import { relistConnection } from "./contribution-fanout.js";
import { createMcpToolList } from "./mcp-tool-list.js";
import { mcpServerOf, type McpToolLister } from "../domain/tool-access.js";
import { emit, EventType } from "../../../events.js";
import { securityLog } from "../../../core/security-log.js";

export interface OAuthFlowService {
  startOAuth(
    connectionId: string,
    opts?: { returnTo?: string; popup?: boolean },
  ): Promise<{ authUrl: string }>;
  completeOAuth(
    state: string,
    code: string,
  ): Promise<{ ticket: string; connectionId: string }>;
  finishOAuth(
    ticket: string,
  ): Promise<{ connectionId: string; ownerId: string }>;
}

export interface OAuthFlowPendingCtx {
  connectionId: string;
  ownerId: string;
  host?: string;
  accessTokenRef: SecretRef;
  refreshTokenRef?: SecretRef;
  returnTo?: string;
  popup?: boolean;
}

export function createOAuthFlowService(deps: {
  engine: OAuthEngine;
  githubAppEngine: GitHubAppEngine;
  repo: ConnectionsRepository;
  templates: ConnectionTemplateRegistry;
  secretStore: SecretStore;
  runtimeMutator: RuntimeMutator;
  ownerId: string;
  callbackUrl: string;
  connectionLock: XactLock;
  mcpToolLister: McpToolLister;
}): OAuthFlowService {
  const toolList = createMcpToolList({
    lister: deps.mcpToolLister,
    repo: deps.repo,
    templates: deps.templates,
    secretStore: deps.secretStore,
    connectionLock: deps.connectionLock,
    engine: deps.engine,
    githubAppEngine: deps.githubAppEngine,
  });
  return {
    async startOAuth(connectionId, opts): Promise<{ authUrl: string }> {
      const conn = await deps.repo.get(connectionId, deps.ownerId);
      if (!conn) throw new TRPCError({ code: "NOT_FOUND" });
      if (conn.auth.kind !== "oauth") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `connection auth kind is ${conn.auth.kind}; not OAuth`,
        });
      }
      if (conn.parentId) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "This connection is renewed by the GitHub sign-in it was made from. Sign in again on the sign-in.",
        });
      }
      const template = deps.templates.get(conn.templateId);
      if (template && isRetiredHost(template, conn.auth.host)) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `${conn.auth.host} is retired on this platform. Move this sign-in to another GitHub Enterprise host, then authorize it there.`,
        });
      }
      const provider = await oauthProviderForSignIn({
        ...deps,
        conn,
        auth: conn.auth,
      });
      const alias =
        template?.authKind === "oauth"
          ? template.localhostCallbackAlias
          : undefined;
      const { authUrl } = await deps.engine.start<OAuthFlowPendingCtx>({
        provider,
        redirectUri: applyCallbackAlias(deps.callbackUrl, alias),
        ctx: {
          connectionId,
          ownerId: deps.ownerId,
          host: conn.auth.host,
          accessTokenRef: conn.auth.accessTokenRef,
          ...(conn.auth.refreshTokenRef
            ? { refreshTokenRef: conn.auth.refreshTokenRef }
            : {}),
          ...(opts?.returnTo ? { returnTo: opts.returnTo } : {}),
          ...(opts?.popup ? { popup: true } : {}),
        },
      });
      return { authUrl };
    },

    async completeOAuth(state, code) {
      const parked = await deps.engine.peek<OAuthFlowPendingCtx>(state);
      const ticket = await deps.engine.park(state, code);
      if (!ticket || !parked) throw new Error("invalid or expired OAuth state");
      return { ticket, connectionId: parked.ctx.connectionId };
    },

    async finishOAuth(ticket) {
      const parked = await deps.engine.peek<OAuthFlowPendingCtx>(ticket);
      if (!parked?.code)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This sign-in has expired or was already finished.",
        });
      if (parked.ctx.ownerId !== deps.ownerId)
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "This sign-in was started by another account.",
        });
      const pending = await deps.engine.consume<OAuthFlowPendingCtx>(ticket);
      if (!pending?.code)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "This sign-in has expired or was already finished.",
        });
      const code = pending.code;
      const conn = await deps.repo.get(
        pending.ctx.connectionId,
        pending.ctx.ownerId,
      );
      if (!conn) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "That connection no longer exists.",
        });
      }
      if (conn.auth.kind !== "oauth") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "That connection is not an OAuth sign-in.",
        });
      }
      if (
        pending.ctx.host !== undefined &&
        conn.auth.host !== undefined &&
        pending.ctx.host !== conn.auth.host
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "This sign-in was started on another host of this connection.",
        });
      }
      const clientSecret = await resolveOAuthClientSecret({
        ...deps,
        conn,
        auth: conn.auth,
      });
      const provider = {
        ...pending.provider,
        ...(clientSecret ? { clientSecret } : {}),
      };
      const client: OAuthClient = {
        clientId: provider.clientId,
        ...(provider.clientSecret
          ? { clientSecret: provider.clientSecret }
          : {}),
      };
      const tokens = await deps.engine.exchange({ ...pending, provider }, code);

      const isReauth =
        conn.auth.kind === "oauth" &&
        (conn.auth.connectedAt !== undefined ||
          conn.auth.expiresAt !== undefined);

      await deps.connectionLock(connectionRefreshLockKey(conn.id), async () => {
        const fresh = await deps.repo.get(conn.id, pending.ctx.ownerId);
        if (!fresh || fresh.auth.kind !== "oauth")
          throw new TRPCError({
            code: "CONFLICT",
            message: "That connection changed while the sign-in finished.",
          });
        if (
          pending.ctx.host !== undefined &&
          fresh.auth.host !== undefined &&
          pending.ctx.host !== fresh.auth.host
        )
          throw new TRPCError({
            code: "CONFLICT",
            message:
              "That connection moved to another host while the sign-in finished.",
          });

        const fields: Record<string, string> = {
          access_token: tokens.accessToken,
        };
        if (tokens.refreshToken && fresh.auth.refreshTokenRef) {
          fields.refresh_token = tokens.refreshToken;
        }
        if (fresh.isParent) {
          await deps.secretStore.putFields(fresh.auth.accessTokenRef, fields);
          const childrenExpireAt = await rederiveGitHubChildren(
            {
              repo: deps.repo,
              secretStore: deps.secretStore,
              githubAppEngine: deps.githubAppEngine,
            },
            fresh,
            tokens,
            client,
          );
          const grants = await rederiveGitHubGrantTokens(
            {
              secretStore: deps.secretStore,
              githubAppEngine: deps.githubAppEngine,
            },
            fresh,
            tokens,
            client,
          );
          const expiresAt = earliestExpiry(childrenExpireAt, grants.expiresAt);
          await deps.repo.updateAuth(conn.id, {
            ...withoutParentScope(
              fresh,
              withoutRefreshFailureMarker(fresh.auth),
            ),
            connectedAt: Math.floor(Date.now() / 1000),
            scopes:
              tokens.scopes ?? pending.provider.scopes ?? fresh.auth.scopes,
            ...(expiresAt !== undefined ? { expiresAt } : {}),
            ...(grants.derived ? { derived: grants.derived } : {}),
          });
          return;
        }
        const scope = fresh.auth.githubUserTokenScope;
        await deps.secretStore.putFields(fresh.auth.accessTokenRef, {
          ...fields,
          ...(scope
            ? {}
            : buildConnectionSdsFields(
                fresh.contributions,
                tokens.accessToken,
              )),
        });
        const scoped = scope
          ? await scopeGitHubUserToken(deps.githubAppEngine, {
              connectionRef: provider.id,
              auth: fresh.auth,
              scope,
              client,
              accessToken: tokens.accessToken,
            })
          : undefined;
        if (scoped) {
          await deps.secretStore.putFields(
            fresh.auth.accessTokenRef,
            buildConnectionSdsFields(fresh.contributions, scoped.accessToken),
          );
        }

        const expiresAt = earliestExpiry(tokens.expiresAt, scoped?.expiresAt);
        const updatedAuth: ConnectionAuthConfig = {
          ...withoutRefreshFailureMarker(fresh.auth),
          ...(pending.provider.resource
            ? {
                resource: pending.provider.resource,
                requestedScopes: pending.provider.scopes ?? [],
              }
            : {}),
          connectedAt: Math.floor(Date.now() / 1000),
          scopes: tokens.scopes ?? pending.provider.scopes ?? fresh.auth.scopes,
          ...(expiresAt !== undefined ? { expiresAt } : {}),
        };
        await deps.repo.updateAuth(conn.id, updatedAuth);
      });

      const template = deps.templates.get(conn.templateId);
      securityLog("info", "oauth.token_mint", {
        category: "credential",
        actor: pending.ctx.ownerId,
        actorKind: "user",
        target: conn.id,
        result: "success",
        detail: {
          templateId: conn.templateId,
          hasRefresh: Boolean(
            tokens.refreshToken && pending.ctx.refreshTokenRef,
          ),
          reauth: isReauth,
        },
      });
      if (!isReauth) {
        emit({
          type: EventType.ConnectionCreated,
          actorSub: pending.ctx.ownerId,
          connectionKey: conn.id,
          templateId: conn.templateId,
          kind: template?.category === "mcp" ? "mcp" : "oauth_app",
        });
      }
      if (providerTypeForTemplateId(conn.templateId) !== null)
        await relistConnection(
          deps.runtimeMutator,
          await deps.repo.listAgentsForConnection(conn.id),
          conn.id,
        );

      const madeFrom = conn.isParent
        ? await deps.repo.listChildren(conn.id)
        : [];
      for (const each of [conn, ...madeFrom]) {
        if (template?.id === "github") {
          await applyGitHubIdentity(each, tokens.accessToken, deps);
        }
        await recordAccountLabel(each, tokens.accessToken, deps);
      }
      const connected =
        conn.isParent || !mcpServerOf(conn)
          ? null
          : await deps.repo.get(conn.id, pending.ctx.ownerId);
      if (connected) {
        await toolList.read(connected).catch((err: unknown) => {
          securityLog("warn", "connection.tools_list", {
            category: "credential",
            actor: pending.ctx.ownerId,
            actorKind: "user",
            target: conn.id,
            result: "failure",
            reason: err instanceof Error ? err.message : "unknown",
            detail: { templateId: conn.templateId },
          });
        });
      }

      return {
        connectionId: pending.ctx.connectionId,
        ownerId: pending.ctx.ownerId,
      };
    },
  };
}

async function applyGitHubIdentity(
  conn: Connection,
  accessToken: string,
  deps: {
    repo: ConnectionsRepository;
    runtimeMutator: RuntimeMutator;
  },
): Promise<void> {
  try {
    const identity = await resolveGitHubIdentity(accessToken);
    const next = upsertGitconfigContribution(conn.contributions, identity);
    await deps.repo.updateContributions(conn.id, next);

    const agentIds = await deps.repo.listAgentsForConnection(conn.id);
    for (const agentId of agentIds) {
      await deps.runtimeMutator.bump(agentId, []);
      await deps.runtimeMutator.enqueueAfterCommit(agentId);
    }
  } catch (err) {
    securityLog("warn", "oauth.github_identity", {
      category: "credential",
      actor: conn.ownerId,
      actorKind: "user",
      target: conn.id,
      result: "failure",
      detail: githubIdentityErrorDetail(err),
    });
  }
}

function githubIdentityErrorDetail(err: unknown): Record<string, unknown> {
  if (err instanceof ZodError) {
    return {
      error: "ZodError",
      fields: err.issues.map((i) => i.path.join(".")),
    };
  }
  if (err instanceof Error) return { error: err.name, message: err.message };
  return { error: String(err) };
}
