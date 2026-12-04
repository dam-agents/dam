import type { IncomingMessage } from "node:http";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { match } from "ts-pattern";
import { JOSEError, JWKSInvalid, JWKSTimeout } from "jose/errors";
import type { Context } from "hono";
import { actingAgentOf, type UserIdentity } from "api-server-api";
import type { Result } from "../../../core/result.js";
import {
  securityLog,
  type ActorKind,
  type SecurityCategory,
} from "../../../core/security-log.js";
import { emit, EventType } from "../../../events.js";
import {
  isApiKeyToken,
  type ApiKeyValidationFailure,
  type OwnerActiveState,
  type ValidatedApiKey,
} from "../../../modules/api-keys/index.js";

class ForbiddenError extends Error {
  constructor(
    public readonly requiredRole: string,
    public readonly sub: string,
  ) {
    super(`Missing required role: ${requiredRole}`);
  }
}

export function clientIp(c: Context): string | undefined {
  const fwd = c.req.header("x-forwarded-for");
  if (fwd) return fwd.split(",")[0]!.trim();
  return c.req.header("x-real-ip") ?? undefined;
}

export function upgradeSourceIp(req: IncomingMessage): string | undefined {
  const fwd = req.headers["x-forwarded-for"];
  return (
    (typeof fwd === "string" ? fwd.split(",")[0]!.trim() : undefined) ??
    req.socket.remoteAddress ??
    undefined
  );
}

class UnauthorizedError extends Error {
  constructor(public readonly reason: string) {
    super(`Unauthorized: ${reason}`);
    this.name = "UnauthorizedError";
  }
}

/* UNIT_BOUNDARY_DESCRIPTION: the identity provider could not say whether a key's owner may still act. It is refused as retryable rather than admitted, because an API key outlives the sign-in that made it. */
class OwnerDirectoryUnavailableError extends Error {
  constructor(cause: unknown) {
    super("Authentication unavailable: the owner directory did not answer", {
      cause,
    });
    this.name = "OwnerDirectoryUnavailableError";
  }
}

class AuthUnavailableError extends Error {
  constructor(cause: unknown) {
    super("Authentication unavailable: JWKS could not be retrieved", {
      cause,
    });
    this.name = "AuthUnavailableError";
  }
}

function isJwksRetrievalFailure(err: unknown): boolean {
  return (
    err instanceof JWKSTimeout ||
    err instanceof JWKSInvalid ||
    (err instanceof TypeError && err.cause != null) ||
    (err instanceof JOSEError && err.code === "ERR_JOSE_GENERIC")
  );
}

function describeJwksFailure(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const code = (err.cause as { code?: unknown } | undefined)?.code;
  return typeof code === "string" ? `${err.name}: ${code}` : err.name;
}

export interface AuthConfig {
  issuers: string[];
  jwksUrl: string;
  audience?: string;
  requiredRole?: string;
  operatorRole?: string;
}

export interface AuthDeps {
  verifyApiKey?: (
    token: string,
  ) => Promise<Result<ValidatedApiKey, ApiKeyValidationFailure>>;
  verifyOwnerActive?: (sub: string) => Promise<OwnerActiveState>;
}

export interface VerifiedPrincipal {
  user: UserIdentity;
  azp: string;
  roles: string[];
  expiresAt?: Date;
}

export function createAuth(config: AuthConfig, deps: AuthDeps = {}) {
  const JWKS = createRemoteJWKSet(new URL(config.jwksUrl));

  async function verifyJwt(token: string): Promise<VerifiedPrincipal> {
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, JWKS, {
        issuer: config.issuers,
        audience: config.audience,
        algorithms: ["RS256"],
      }));
    } catch (err) {
      if (isJwksRetrievalFailure(err)) throw new AuthUnavailableError(err);
      throw err;
    }

    const claims = payload as Record<string, unknown>;
    const realmAccess = claims.realm_access as { roles?: string[] } | undefined;
    const roles = realmAccess?.roles ?? [];

    if (config.requiredRole && !roles.includes(config.requiredRole)) {
      throw new ForbiddenError(config.requiredRole, payload.sub!);
    }

    return {
      user: {
        sub: payload.sub!,
        preferredUsername:
          (claims.preferred_username as string) ?? payload.sub!,
        holder: { kind: "person" },
        agentIds: "*",
        isOperator:
          !!config.operatorRole && roles.includes(config.operatorRole),
        ...(typeof claims.email === "string"
          ? {
              email: claims.email,
              emailVerified: claims.email_verified === true,
            }
          : {}),
      },
      azp: typeof claims.azp === "string" ? claims.azp : "",
      roles,
      expiresAt:
        payload.exp !== undefined ? new Date(payload.exp * 1000) : undefined,
    };
  }

  async function verifyApiKey(token: string): Promise<VerifiedPrincipal> {
    if (!deps.verifyApiKey) {
      throw new UnauthorizedError("api keys not enabled");
    }
    const result = await deps.verifyApiKey(token);
    if (!result.ok) throw new UnauthorizedError(result.error);

    const key = result.value;
    if (deps.verifyOwnerActive) {
      const active = await deps.verifyOwnerActive(key.ownerSub);
      if (active === "unknown")
        throw new OwnerDirectoryUnavailableError("owner directory");
      if (active === "inactive") throw new UnauthorizedError("owner inactive");
    }

    return {
      user: {
        sub: key.ownerSub,
        preferredUsername: key.ownerSub,
        keyId: key.id,
        ...(key.agentId === undefined
          ? { holder: { kind: "ownerKey", scopes: key.scopes }, agentIds: "*" }
          : {
              holder: {
                kind: "agentKey",
                agentId: key.agentId,
                itself: key.scopes,
                subAgents: key.subAgentScopes ?? [],
              },
              agentIds: [key.agentId],
            }),
      },
      azp: "",
      roles: [],
    };
  }

  async function verify(token: string): Promise<VerifiedPrincipal> {
    return isApiKeyToken(token) ? verifyApiKey(token) : verifyJwt(token);
  }

  return { verify, warmJwks: () => JWKS.reload() };
}

export function hasAgentBinding(user: UserIdentity, agentId: string): boolean {
  return user.agentIds === "*" || user.agentIds.includes(agentId);
}

export type AuthSite =
  | { edge: "http"; target: string; sourceIp?: string }
  | {
      edge: "ws";
      relay: string;
      agentId?: string;
      sourceIp?: string;
    };

export type WsAuthSite = Extract<AuthSite, { edge: "ws" }>;

export type AuthDenialKind =
  | "missing-token"
  | "auth-unavailable"
  | "unauthorized"
  | "forbidden"
  | "agent-key";

/* UNIT_BOUNDARY_DESCRIPTION: what a caller reads when its key belongs to an Agent and the address it called is not one an Agent's key may call. The `dam` CLI inside an Agent prints it, so the Agent can tell its user why the command did nothing. */
export const AGENT_KEY_REFUSAL =
  "This key belongs to an agent, and an agent's key calls only the platform's API, not this address.";

const AGENT_KEY_PATHS = [/^\/api\/trpc\//];

/* UNIT_BOUNDARY_DESCRIPTION: whether a site answers an Agent key by the scopes the key holds. The procedures of the API do: each one that such a key may call names the scope it needs and where, and every other one refuses the key. Any other address, such as a socket, a sign-in flow, an upload or a report, decides by its owner alone, so an Agent key is refused there. */
export function answersAgentKeys(site: AuthSite): boolean {
  return (
    site.edge === "http" &&
    AGENT_KEY_PATHS.some((path) => path.test(site.target))
  );
}

export type AuthenticateResult =
  | { ok: true; principal: VerifiedPrincipal }
  | { ok: false; kind: AuthDenialKind };

export type Authenticate = (
  token: string | null | undefined,
  site: AuthSite,
) => Promise<AuthenticateResult>;

export interface SurfaceAttribution {
  uiClientId: string;
  cliClientId: string;
  coreRole?: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: which client a request comes from, for what it may do there and for the record: the web app, the CLI signed in, or anything else. A request made with an API key of any kind is always "other", whatever its token claims, so the web app's own surfaces, such as the artifact Share dialog, never answer a key. */
export function clientSurface(
  principal: VerifiedPrincipal,
  attribution: SurfaceAttribution,
): string {
  if (principal.user.keyId !== undefined) return "other";
  return principal.azp === attribution.uiClientId
    ? "ui"
    : principal.azp === attribution.cliClientId
      ? "cli"
      : "other";
}

export function emitUserAuthenticated(
  principal: VerifiedPrincipal,
  attribution: SurfaceAttribution,
): void {
  if (actingAgentOf(principal.user) !== undefined) return;
  const surface = clientSurface(principal, attribution);
  const isCore = attribution.coreRole
    ? principal.roles.includes(attribution.coreRole)
    : false;
  emit({
    type: EventType.UserAuthenticated,
    userSub: principal.user.sub,
    surface,
    isCore,
  });
}

function wsLogBase(site: WsAuthSite) {
  return {
    surface: "ws" as const,
    ...(site.agentId !== undefined ? { agentId: site.agentId } : {}),
    sourceIp: site.sourceIp,
    detail: { relay: site.relay },
  };
}

const DENIAL_LOG: Record<
  AuthDenialKind,
  {
    httpEvent: string;
    wsEvent: string;
    category: SecurityCategory;
    actorKind: ActorKind;
    reason: string | { http: string; ws: string };
    wsFields: { decision: "deny" } | { result: "failure" };
  }
> = {
  "missing-token": {
    httpEvent: "authn.deny",
    wsEvent: "ws.authn_deny",
    category: "authn",
    actorKind: "external",
    reason: { http: "missing-bearer", ws: "missing-token" },
    wsFields: { decision: "deny" },
  },
  "auth-unavailable": {
    httpEvent: "authn.unavailable",
    wsEvent: "ws.authn_unavailable",
    category: "authn",
    actorKind: "external",
    reason: "jwks-unavailable",
    wsFields: { result: "failure" },
  },
  unauthorized: {
    httpEvent: "authn.deny",
    wsEvent: "ws.authn_deny",
    category: "authn",
    actorKind: "external",
    reason: "verify-failed",
    wsFields: { decision: "deny" },
  },
  forbidden: {
    httpEvent: "authz.deny",
    wsEvent: "ws.authz_deny",
    category: "authz",
    actorKind: "user",
    reason: "missing-required-role",
    wsFields: { decision: "deny" },
  },
  "agent-key": {
    httpEvent: "authz.deny",
    wsEvent: "ws.authz_deny",
    category: "authz",
    actorKind: "agent",
    reason: "agent-key-not-here",
    wsFields: { decision: "deny" },
  },
};

function logDenial(
  site: AuthSite,
  kind: AuthDenialKind,
  fields: {
    actor: string | null;
    reason?: string;
    detail?: Record<string, unknown>;
  },
): void {
  const config = DENIAL_LOG[kind];
  const reason =
    fields.reason ??
    (typeof config.reason === "string"
      ? config.reason
      : config.reason[site.edge]);
  const { event, edgeFields } = match(site)
    .with({ edge: "http" }, (s) => ({
      event: config.httpEvent,
      edgeFields: {
        result: "failure" as const,
        reason,
        target: s.target,
        sourceIp: s.sourceIp,
        ...(fields.detail === undefined ? {} : { detail: fields.detail }),
      },
    }))
    .with({ edge: "ws" }, (s) => ({
      event: config.wsEvent,
      edgeFields: { ...config.wsFields, reason, ...wsLogBase(s) },
    }))
    .exhaustive();
  securityLog("warn", event, {
    category: config.category,
    actor: fields.actor,
    actorKind: config.actorKind,
    ...edgeFields,
  });
}

export async function authenticatePrincipal(
  verify: (token: string) => Promise<VerifiedPrincipal>,
  token: string | null | undefined,
  site: AuthSite,
): Promise<AuthenticateResult> {
  if (!token) {
    logDenial(site, "missing-token", { actor: null });
    return { ok: false, kind: "missing-token" };
  }

  let principal: VerifiedPrincipal;
  try {
    principal = await verify(token);
  } catch (err) {
    if (err instanceof OwnerDirectoryUnavailableError) {
      logDenial(site, "auth-unavailable", {
        actor: null,
        reason: "owner-directory-unavailable",
      });
      return { ok: false, kind: "auth-unavailable" };
    }
    if (err instanceof AuthUnavailableError) {
      logDenial(site, "auth-unavailable", {
        actor: null,
        detail: { cause: describeJwksFailure(err.cause) },
      });
      return { ok: false, kind: "auth-unavailable" };
    }
    if (err instanceof ForbiddenError) {
      logDenial(site, "forbidden", {
        actor: err.sub,
        detail: { requiredRole: err.requiredRole },
      });
      return { ok: false, kind: "forbidden" };
    }
    const reason =
      err instanceof UnauthorizedError
        ? err.reason
        : err instanceof Error
          ? err.name
          : "verify-failed";
    logDenial(site, "unauthorized", { actor: null, reason });
    return { ok: false, kind: "unauthorized" };
  }

  /* UNIT_BOUNDARY_DESCRIPTION: an Agent key passes this door, which every request and every socket passes, only to a site that answers it by the scopes it holds. An Agent that acts as its owner calls with its owner's key, which belongs to no Agent and passes everywhere. */
  if (actingAgentOf(principal.user) !== undefined && !answersAgentKeys(site)) {
    logDenial(site, "agent-key", { actor: actingAgentOf(principal.user)! });
    return { ok: false, kind: "agent-key" };
  }

  return { ok: true, principal };
}

/* UNIT_BOUNDARY_DESCRIPTION: who a security log record names for a call. A call made with a key that belongs to an Agent is that Agent's call, so the record names the Agent, not the owner whose things it reaches. */
export function actorOf(user: Pick<UserIdentity, "sub" | "holder">): {
  actor: string;
  actorKind: ActorKind;
} {
  const agent = actingAgentOf(user);
  return agent === undefined
    ? { actor: user.sub, actorKind: "user" }
    : { actor: agent, actorKind: "agent" };
}

export function logWsAttach(
  user: Pick<UserIdentity, "sub" | "holder">,
  site: WsAuthSite,
  sinceConnectMs?: number,
): void {
  securityLog("info", "relay.attach", {
    category: "privileged",
    ...actorOf(user),
    surface: "ws",
    ...(site.agentId !== undefined ? { agentId: site.agentId } : {}),
    result: "success",
    sourceIp: site.sourceIp,
    detail: {
      relay: site.relay,
      ...(sinceConnectMs !== undefined ? { sinceConnectMs } : {}),
    },
  });
}
