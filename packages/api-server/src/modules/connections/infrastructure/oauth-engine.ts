import crypto from "node:crypto";
import type { TtlStore } from "../../../core/ttl-store.js";
import { outboundFetch } from "./outbound-fetch.js";

export interface OAuthProvider {
  id: string;
  authorizationUrl?: string;
  tokenEndpoint: string;
  clientId: string;
  clientSecret?: string;
  scopes?: string[];
  resource?: string;
  tokenEndpointAcceptJson?: boolean;
  extraAuthParams?: Record<string, string>;
}

export class OAuthTokenEndpointError extends Error {
  readonly status: number | undefined;
  readonly oauthError: string | undefined;
  readonly oauthShapedBody: boolean;
  readonly userMessage: string | undefined;

  constructor(
    message: string,
    opts: {
      status?: number;
      oauthError?: string;
      oauthShapedBody?: boolean;
      userMessage?: string;
    } = {},
  ) {
    super(message);
    this.name = "OAuthTokenEndpointError";
    this.status = opts.status;
    this.oauthError = opts.oauthError;
    this.oauthShapedBody = opts.oauthShapedBody ?? false;
    this.userMessage = opts.userMessage;
  }
}

/* UNIT_BOUNDARY_DESCRIPTION: the token-endpoint error codes this adapter
 * recognizes and reports: RFC 6749 codes plus provider diagnostic codes
 * (GitHub, Keycloak) and codes classified for refresh backoff. Any other
 * non-empty error string becomes the fixed `unrecognized` marker for
 * classification only and is never displayed. */
const RECOGNIZED_OAUTH_ERRORS = new Set([
  "invalid_request",
  "invalid_client",
  "invalid_grant",
  "unauthorized_client",
  "unsupported_grant_type",
  "invalid_scope",
  "access_denied",
  "server_error",
  "temporarily_unavailable",
  "bad_refresh_token",
  "redirect_uri_mismatch",
  "incorrect_client_credentials",
  "invalid_target",
]);

export const UNRECOGNIZED_OAUTH_ERROR = "unrecognized";

interface ParsedOAuthError {
  oauthError: string | undefined;
  reportedError: string | undefined;
  oauthShapedBody: boolean;
}

function parseTokenError(body: string, contentType: string): ParsedOAuthError {
  const isOAuthCt =
    contentType.includes("application/json") ||
    contentType.includes("application/x-www-form-urlencoded");
  let parsed: unknown;
  let isJson = false;
  try {
    parsed = JSON.parse(body);
    isJson = true;
  } catch {}
  if (isJson) {
    const raw =
      parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as { error?: unknown }).error
        : undefined;
    if (typeof raw !== "string") {
      return {
        oauthError: undefined,
        reportedError: undefined,
        oauthShapedBody: isOAuthCt,
      };
    }
    if (raw === "") {
      return {
        oauthError: undefined,
        reportedError: undefined,
        oauthShapedBody: true,
      };
    }
    return RECOGNIZED_OAUTH_ERRORS.has(raw)
      ? { oauthError: raw, reportedError: raw, oauthShapedBody: true }
      : {
          oauthError: UNRECOGNIZED_OAUTH_ERROR,
          reportedError: undefined,
          oauthShapedBody: true,
        };
  }
  const formError = new URLSearchParams(body).get("error");
  if (formError === null) {
    return {
      oauthError: undefined,
      reportedError: undefined,
      oauthShapedBody: isOAuthCt,
    };
  }
  if (formError === "") {
    return {
      oauthError: undefined,
      reportedError: undefined,
      oauthShapedBody: true,
    };
  }
  return RECOGNIZED_OAUTH_ERRORS.has(formError)
    ? { oauthError: formError, reportedError: formError, oauthShapedBody: true }
    : {
        oauthError: UNRECOGNIZED_OAUTH_ERROR,
        reportedError: undefined,
        oauthShapedBody: true,
      };
}

export interface PendingFlow<Ctx = unknown> {
  provider: OAuthProvider;
  ctx: Ctx;
  codeVerifier: string;
  redirectUri: string;
  state: string;
  createdAt: number;
  code?: string;
}

export interface TokenSet {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  scopes?: string[];
}

export interface OAuthEngine {
  start<Ctx>(opts: {
    provider: OAuthProvider;
    redirectUri: string;
    ctx: Ctx;
  }): Promise<{ authUrl: string; state: string }>;
  peek<Ctx = unknown>(state: string): Promise<PendingFlow<Ctx> | null>;
  consume<Ctx = unknown>(state: string): Promise<PendingFlow<Ctx> | null>;
  park(state: string, code: string): Promise<string | null>;
  exchange(pending: PendingFlow, code: string): Promise<TokenSet>;
  refresh(opts: {
    provider: OAuthProvider;
    refreshToken: string;
  }): Promise<TokenSet>;
  clientCredentials(opts: {
    provider: OAuthProvider;
    audience?: string;
  }): Promise<TokenSet>;
}

interface TokenEndpointResponse {
  access_token: string;
  refresh_token?: string;
  token_type?: string;
  expires_in?: number;
  scope?: string;
  error?: string;
  error_description?: string;
}

export interface CreateOAuthEngineOptions {
  now?: () => number;
  fetchImpl?: typeof fetch;
  pendingStore: TtlStore<PendingFlow>;
}

export function createOAuthEngine(opts: CreateOAuthEngineOptions): OAuthEngine {
  const now = opts.now ?? (() => Date.now());
  const fetchImpl = opts.fetchImpl ?? outboundFetch;
  const pendingFlows = opts.pendingStore;

  async function postTokenEndpoint(
    provider: OAuthProvider,
    body: URLSearchParams,
  ): Promise<TokenSet> {
    const headers: Record<string, string> = {
      "Content-Type": "application/x-www-form-urlencoded",
    };
    if (provider.tokenEndpointAcceptJson)
      headers["Accept"] = "application/json";
    const res = await fetchImpl(provider.tokenEndpoint, {
      method: "POST",
      headers,
      body,
      redirect: "error",
    });
    if (!res.ok) {
      const txt = await res.text();
      const errCt = res.headers.get("content-type") ?? "";
      const { oauthError, reportedError, oauthShapedBody } = parseTokenError(
        txt,
        errCt,
      );
      /* UNIT_BOUNDARY_DESCRIPTION: the endpoint's own text stays out of the
       * message, because a token endpoint can echo a token in it and the
       * message reaches the log and the screen; the status and any recognized
       * OAuth error code say what happened. */
      throw new OAuthTokenEndpointError(
        `OAuth token endpoint ${provider.id}: ${res.status}${
          reportedError ? ` (${reportedError})` : ""
        }`,
        {
          status: res.status,
          ...(oauthError ? { oauthError } : {}),
          oauthShapedBody,
        },
      );
    }
    const ct = res.headers.get("content-type") ?? "";
    let data: Partial<TokenEndpointResponse>;
    if (ct.includes("application/json")) {
      const parsed = await res.json().catch(() => null);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error(
          `OAuth token endpoint ${provider.id} returned invalid JSON`,
        );
      }
      data = parsed as Partial<TokenEndpointResponse>;
    } else {
      const text = await res.text();
      const parsed = new URLSearchParams(text);
      data = {
        access_token: parsed.get("access_token") ?? undefined,
        refresh_token: parsed.get("refresh_token") ?? undefined,
        expires_in: parsed.get("expires_in")
          ? Number(parsed.get("expires_in"))
          : undefined,
        scope: parsed.get("scope") ?? undefined,
        error: parsed.get("error") ?? undefined,
        error_description: parsed.get("error_description") ?? undefined,
      };
      if (!data.access_token && !data.error) {
        throw new Error(
          `OAuth token endpoint ${provider.id} answered without an access_token`,
        );
      }
    }
    if (!data.access_token) {
      const nonEmptyError =
        typeof data.error === "string" && data.error.length > 0
          ? data.error
          : undefined;
      const recognized =
        nonEmptyError && RECOGNIZED_OAUTH_ERRORS.has(nonEmptyError)
          ? nonEmptyError
          : undefined;
      const oauthError =
        recognized ?? (nonEmptyError ? UNRECOGNIZED_OAUTH_ERROR : undefined);
      throw new OAuthTokenEndpointError(
        `OAuth ${provider.id} rejected the request${recognized ? ` (${recognized})` : ""}`,
        {
          status: res.status,
          ...(oauthError ? { oauthError } : {}),
          oauthShapedBody: true,
        },
      );
    }
    const tokens: TokenSet = { accessToken: data.access_token };
    if (data.refresh_token) tokens.refreshToken = data.refresh_token;
    if (data.expires_in)
      tokens.expiresAt = Math.floor(now() / 1000) + data.expires_in;
    const grantedScopes = data.scope?.split(/[\s,]+/).filter(Boolean) ?? [];
    if (grantedScopes.length > 0) tokens.scopes = grantedScopes;
    return tokens;
  }

  return {
    async start({ provider, redirectUri, ctx }) {
      if (!provider.authorizationUrl) {
        throw new Error(
          `OAuth provider ${provider.id} has no authorizationUrl`,
        );
      }
      const codeVerifier = crypto.randomBytes(32).toString("base64url");
      const codeChallenge = crypto
        .createHash("sha256")
        .update(codeVerifier)
        .digest("base64url");
      const state = crypto.randomBytes(16).toString("hex");
      const { clientSecret: _omitted, ...storedProvider } = provider;
      await pendingFlows.set(state, {
        provider: storedProvider,
        ctx,
        codeVerifier,
        redirectUri,
        state,
        createdAt: now(),
      });

      const authUrl = new URL(provider.authorizationUrl);
      authUrl.searchParams.set("response_type", "code");
      authUrl.searchParams.set("client_id", provider.clientId);
      authUrl.searchParams.set("redirect_uri", redirectUri);
      authUrl.searchParams.set("state", state);
      authUrl.searchParams.set("code_challenge", codeChallenge);
      authUrl.searchParams.set("code_challenge_method", "S256");
      if (provider.scopes?.length) {
        authUrl.searchParams.set("scope", provider.scopes.join(" "));
      }
      for (const [k, v] of Object.entries(provider.extraAuthParams ?? {})) {
        authUrl.searchParams.set(k, v);
      }
      if (provider.resource) {
        authUrl.searchParams.set("resource", provider.resource);
      }
      return { authUrl: authUrl.toString(), state };
    },

    async peek<Ctx = unknown>(state: string): Promise<PendingFlow<Ctx> | null> {
      return (await pendingFlows.peek(state)) as PendingFlow<Ctx> | null;
    },

    async consume<Ctx = unknown>(
      state: string,
    ): Promise<PendingFlow<Ctx> | null> {
      return (await pendingFlows.consume(state)) as PendingFlow<Ctx> | null;
    },

    async park(state, code) {
      const pending = await pendingFlows.consume(state);
      if (!pending) return null;
      const ticket = crypto.randomBytes(16).toString("hex");
      await pendingFlows.set(ticket, { ...pending, state: ticket, code });
      return ticket;
    },

    async exchange(pending, code) {
      const params = new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: pending.redirectUri,
        client_id: pending.provider.clientId,
        code_verifier: pending.codeVerifier,
      });
      if (pending.provider.clientSecret) {
        params.set("client_secret", pending.provider.clientSecret);
      }
      if (pending.provider.resource) {
        params.set("resource", pending.provider.resource);
      }
      return postTokenEndpoint(pending.provider, params);
    },

    async refresh({ provider, refreshToken }) {
      const params = new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: provider.clientId,
      });
      if (provider.clientSecret) {
        params.set("client_secret", provider.clientSecret);
      }
      if (provider.resource) {
        params.set("resource", provider.resource);
      }
      return postTokenEndpoint(provider, params);
    },

    async clientCredentials({ provider, audience }) {
      if (!provider.clientSecret) {
        throw new Error(
          `OAuth provider ${provider.id}: client_credentials requires a client secret`,
        );
      }
      const params = new URLSearchParams({
        grant_type: "client_credentials",
        client_id: provider.clientId,
        client_secret: provider.clientSecret,
      });
      if (provider.scopes?.length) {
        params.set("scope", provider.scopes.join(" "));
      }
      if (audience) params.set("audience", audience);
      return postTokenEndpoint(provider, params);
    },
  };
}
