import { jwtVerify, type JWTVerifyGetKey } from "jose";

import { err, ok } from "../../../core/result.js";
import type { ShareIdentityProvider } from "../services/share-auth-service.js";

const RECOGNIZED_JWT_ERROR_CODES = new Set([
  "ERR_JWS_INVALID",
  "ERR_JWS_SIGNATURE_VERIFICATION_FAILED",
  "ERR_JWT_EXPIRED",
  "ERR_JWT_CLAIM_VALIDATION_FAILED",
  "ERR_JWT_INVALID",
  "ERR_JWKS_NO_MATCHING_KEY",
  "ERR_JWKS_TIMEOUT",
  "ERR_JWKS_MULTIPLE_MATCHING_KEYS",
  "ERR_JOSE_ALG_NOT_ALLOWED",
  "ERR_JOSE_NOT_SUPPORTED",
]);

export interface KeycloakShareIdentityConfig {
  keycloakExternalUrl: string;
  keycloakUrl: string;
  realm: string;
  clientId: string;
  callbackUrl: string;
}

export function keycloakShareJwksUrl(cfg: {
  keycloakUrl: string;
  realm: string;
}): URL {
  return new URL(
    `${cfg.keycloakUrl}/realms/${cfg.realm}/protocol/openid-connect/certs`,
  );
}

export function createKeycloakShareIdentity(
  cfg: KeycloakShareIdentityConfig,
  deps: { fetch: typeof fetch; idTokenKey: JWTVerifyGetKey },
): ShareIdentityProvider {
  const externalRealm = `${cfg.keycloakExternalUrl}/realms/${cfg.realm}`;
  const internalRealm = `${cfg.keycloakUrl}/realms/${cfg.realm}`;
  const { idTokenKey } = deps;

  return {
    authorizeUrl({ state, nonce, codeChallenge }) {
      const url = new URL(`${externalRealm}/protocol/openid-connect/auth`);
      url.search = new URLSearchParams({
        response_type: "code",
        client_id: cfg.clientId,
        redirect_uri: cfg.callbackUrl,
        scope: "openid email",
        state,
        nonce,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
      }).toString();
      return url.href;
    },

    async redeemCode({ code, codeVerifier }) {
      let res: Response;
      try {
        res = await deps.fetch(
          `${internalRealm}/protocol/openid-connect/token`,
          {
            method: "POST",
            redirect: "error",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
              grant_type: "authorization_code",
              code,
              redirect_uri: cfg.callbackUrl,
              client_id: cfg.clientId,
              code_verifier: codeVerifier,
            }),
          },
        );
      } catch {
        return err("token exchange could not reach Keycloak");
      }
      if (!res.ok) {
        await res.body?.cancel();
        return err(`token exchange failed: ${res.status}`);
      }
      const tokens = (await res.json().catch(() => null)) as {
        id_token?: unknown;
      } | null;
      if (!tokens || typeof tokens.id_token !== "string")
        return err("token response has no id_token");
      try {
        const { payload } = await jwtVerify(tokens.id_token, idTokenKey, {
          issuer: externalRealm,
          audience: cfg.clientId,
        });
        if (typeof payload.sub !== "string") return err("id_token has no sub");
        return ok({
          sub: payload.sub,
          email: typeof payload.email === "string" ? payload.email : null,
          emailVerified: payload.email_verified === true,
          nonce: typeof payload.nonce === "string" ? payload.nonce : null,
        });
      } catch (e) {
        const code =
          e instanceof Error &&
          "code" in e &&
          typeof e.code === "string" &&
          RECOGNIZED_JWT_ERROR_CODES.has(e.code)
            ? e.code
            : undefined;
        return err(`id_token verification failed${code ? ` (${code})` : ""}`);
      }
    },

    endSessionUrl({ postLogoutRedirectUri }) {
      const url = new URL(`${externalRealm}/protocol/openid-connect/logout`);
      url.search = new URLSearchParams({
        client_id: cfg.clientId,
        post_logout_redirect_uri: postLogoutRedirectUri,
      }).toString();
      return url.href;
    },
  };
}
