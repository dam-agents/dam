import type { IncomingMessage } from "node:http";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { match } from "ts-pattern";
import { JOSEError, JWKSInvalid, JWKSTimeout } from "jose/errors";
import type { Context } from "hono";
import {
  accessOf,
  allowsOnAgent,
  ALL_SCOPES,
  holdsAction,
  narrowestReach,
  type AccessNeed,
  type AgentPermission,
  type UserIdentity,
} from "api-server-api";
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
        scopes: ALL_SCOPES,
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
        scopes: key.scopes,
        agentIds:
          key.access === undefined ? key.agentIds : narrowestReach(key.access),
        ...(key.access === undefined ? {} : { access: key.access }),
        keyId: key.id,
        ...(key.agentId === undefined ? {} : { actingAgent: key.agentId }),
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

const OPERATE_AGENTS: AccessNeed = { area: "agents", action: "operate" };

export function operatesAgents(user: UserIdentity): boolean {
  return holdsAction(accessOf(user), OPERATE_AGENTS);
}

/* UNIT_BOUNDARY_DESCRIPTION: whether a caller operates one Agent. Asked with no permission, only an entry that operates the Agent whole answers. A relay or a route whose calls all need one Agent Permission asks with it, and an entry that names that permission then answers too. */
export function operatesAgent(
  user: UserIdentity,
  agentId: string,
  permission?: AgentPermission,
): boolean {
  return allowsOnAgent(
    accessOf(user),
    OPERATE_AGENTS,
    agentId,
    permission === undefined ? undefined : { permission },
  );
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
  "This key belongs to an agent, and an agent's own key calls only the platform's API and the agents it may reach, not this address.";

const AGENT_KEY_PATHS = [
  /^\/api\/trpc\//,
  /^\/api\/agents\/[^/]+\/(trpc\/|files\/upload$|import$)/,
];

/* UNIT_BOUNDARY_DESCRIPTION: whether a site answers an Agent's own key by rule. The API's procedures each declare their rule, and the sockets and routes to one Agent ask whether the key operates that Agent; every socket is one of those two. Any other address, such as a sign-in flow, an upload of the owner's or a report, decides by its owner alone, so an Agent's key is refused there. */
export function answersAgentKeys(site: AuthSite): boolean {
  return (
    site.edge === "ws" || AGENT_KEY_PATHS.some((path) => path.test(site.target))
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

export function clientSurface(
  principal: VerifiedPrincipal,
  attribution: SurfaceAttribution,
): string {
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
  if (principal.user.actingAgent !== undefined) return;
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

  /* UNIT_BOUNDARY_DESCRIPTION: a key that belongs to an Agent passes this door, which every request and every socket passes, only to a site that answers it by rule; what it may do there is its access entries. An Agent that acts as its owner calls with its owner's key, which belongs to no Agent and passes everywhere. */
  if (principal.user.actingAgent !== undefined && !answersAgentKeys(site)) {
    logDenial(site, "agent-key", { actor: principal.user.actingAgent });
    return { ok: false, kind: "agent-key" };
  }

  return { ok: true, principal };
}

/* UNIT_BOUNDARY_DESCRIPTION: who a security log record names for a call. A call made with a key that belongs to an Agent is that Agent's call, so the record names the Agent, not the owner whose things it reaches. */
export function actorOf(user: Pick<UserIdentity, "sub" | "actingAgent">): {
  actor: string;
  actorKind: ActorKind;
} {
  return user.actingAgent === undefined
    ? { actor: user.sub, actorKind: "user" }
    : { actor: user.actingAgent, actorKind: "agent" };
}

export function logWsAttach(
  user: Pick<UserIdentity, "sub" | "actingAgent">,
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
