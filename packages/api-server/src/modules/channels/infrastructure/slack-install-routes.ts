import crypto from "node:crypto";
import { escapeHtml } from "../../../core/escape-html.js";
import { Hono, type Context, type Next } from "hono";
import type { ApiVariables } from "../../../apps/api-server/deps.js";
import type { TtlStore } from "../../../core/ttl-store.js";
import type { SlackInstallService } from "../services/slack-install-service.js";
import { securityLog } from "../../../core/security-log.js";
import {
  recognizedSlackRefusal,
  rotatingTokenFrom,
} from "./slack-token-rotation.js";

const EXCHANGE_TIMEOUT_MS = 10_000;

const SLACK_TEAM_ID = /^T[A-Z0-9]+$/;

/* UNIT_BOUNDARY_DESCRIPTION: the workspace id is the key every later Slack read
 * goes by, so it is taken only in the shape Slack mints. Anything else the
 * handshake names is not a workspace this platform can record. */
function slackTeamIdOf(value: unknown): string | null {
  return typeof value === "string" && SLACK_TEAM_ID.test(value) ? value : null;
}

export const SLACK_INSTALL_BOT_SCOPES = [
  "commands",
  "chat:write",
  "assistant:write",
  "reactions:write",
  "reactions:read",
  "channels:read",
  "groups:read",
  "mpim:read",
  "im:read",
  "im:write",
  "users:read",
  "users:read.email",
  "app_mentions:read",
  "files:read",
  "files:write",
  "channels:history",
  "groups:history",
  "im:history",
  "mpim:history",
];

type AppEnv = { Variables: ApiVariables };

export interface SlackInstallPending {
  createdAt: number;
  startedBy: string;
}

export interface SlackInstallOAuthConfig {
  clientId: string;
  clientSecret: string;
  callbackUrl: string;
  scopes: string[];
  enterpriseId: string;
}

export interface SlackInstallRoutesDeps {
  pendingInstalls: TtlStore<SlackInstallPending>;
  installs: SlackInstallService;
  oauth: SlackInstallOAuthConfig;
  brandName: string;
  installerRole: string;
}

interface SlackOAuthAccessResponse {
  ok?: boolean;
  error?: string;
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  team?: { id?: string; name?: string };
  enterprise?: { id?: string; name?: string } | null;
}

async function exchangeInstallCode(
  oauth: SlackInstallOAuthConfig,
  code: string,
): Promise<SlackOAuthAccessResponse> {
  try {
    const res = await fetch("https://slack.com/api/oauth.v2.access", {
      method: "POST",
      signal: AbortSignal.timeout(EXCHANGE_TIMEOUT_MS),
      redirect: "error",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: oauth.clientId,
        client_secret: oauth.clientSecret,
        redirect_uri: oauth.callbackUrl,
      }),
    });
    return ((await res.json()) ?? {}) as SlackOAuthAccessResponse;
  } catch {
    return { ok: false };
  }
}

async function revokeToken(token: string): Promise<string | null> {
  try {
    const res = await fetch("https://slack.com/api/auth.revoke", {
      method: "POST",
      signal: AbortSignal.timeout(EXCHANGE_TIMEOUT_MS),
      redirect: "error",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        authorization: `Bearer ${token}`,
      },
      body: new URLSearchParams({ token }),
    });
    const body = (await res.json()) as { revoked?: boolean; error?: unknown };
    if (body?.revoked === true) return null;
    return recognizedSlackRefusal(body?.error) ?? `http-${res.status}`;
  } catch {
    return "revoke-failed";
  }
}

export function createSlackInstallRoutes(deps: SlackInstallRoutesDeps) {
  const routes = new Hono<AppEnv>();

  const installerOnly = async (c: Context<AppEnv>, next: Next) => {
    const roles = c.get("roles") ?? [];
    if (!roles.includes(deps.installerRole)) {
      securityLog("warn", "slack.install.denied", {
        category: "privileged",
        actor: c.get("caller")?.principal.id ?? null,
        actorKind: "user",
        surface: "slack",
        decision: "deny",
        reason: "missing-installer-role",
      });
      return c.json({ error: "forbidden" }, 403);
    }
    await next();
  };

  routes.get("/install/status", (c) =>
    c.json({ canInstall: (c.get("roles") ?? []).includes(deps.installerRole) }),
  );

  routes.use("/install/start", installerOnly);

  routes.get("/install/start", async (c) => {
    const state = crypto.randomUUID();
    await deps.pendingInstalls.set(state, {
      createdAt: Date.now(),
      startedBy: c.get("caller")?.principal.id ?? "",
    });
    const authorize = new URL("https://slack.com/oauth/v2/authorize");
    authorize.searchParams.set("client_id", deps.oauth.clientId);
    authorize.searchParams.set("scope", deps.oauth.scopes.join(","));
    authorize.searchParams.set("redirect_uri", deps.oauth.callbackUrl);
    authorize.searchParams.set("state", state);
    return c.json({ url: authorize.toString() });
  });

  routes.get("/install/callback", async (c) => {
    const code = c.req.query("code");
    const state = c.req.query("state");
    const error = c.req.query("error");

    if (error)
      return c.text(
        error === "access_denied"
          ? "The install was cancelled."
          : "Slack refused the install.",
        400,
      );
    if (!code || !state) return c.text("Missing parameters", 400);

    const pending = await deps.pendingInstalls.consume(state);
    if (!pending) {
      securityLog("warn", "slack.install.denied", {
        category: "channel",
        actor: null,
        actorKind: "external",
        surface: "slack",
        decision: "deny",
        reason: "invalid-state",
      });
      return c.text("Invalid or expired install link. Ask for a new one.", 400);
    }

    const result = await exchangeInstallCode(deps.oauth, code);
    if (!result.ok || !result.access_token) {
      securityLog("error", "slack.install.failed", {
        category: "credential",
        actor: pending.startedBy || null,
        actorKind: "user",
        surface: "slack",
        result: "failure",
        reason: recognizedSlackRefusal(result.error) ?? "exchange-failed",
      });
      return c.text("Could not complete the install. Try again.", 400);
    }

    /* UNIT_BOUNDARY_DESCRIPTION: the grant is minted before either check runs,
     * so neither of them may leave it standing: the organization is asked about
     * first, and a workspace this platform will not record gives its token back
     * as well. */
    const organization = deps.oauth.enterpriseId;
    const outsideOrganization =
      Boolean(organization) && result.enterprise?.id !== organization;
    const teamId = slackTeamIdOf(result.team?.id);
    if (outsideOrganization || !teamId) {
      const revokeError = await revokeToken(result.access_token);
      if (outsideOrganization) {
        securityLog(revokeError ? "error" : "warn", "slack.install.denied", {
          category: "credential",
          actor: pending.startedBy || null,
          actorKind: "user",
          surface: "slack",
          decision: "deny",
          reason: "outside-organization",
          detail: {
            grantWithdrawn: revokeError === null,
            ...(revokeError ? { revokeError } : {}),
          },
        });
        return c.text(
          "That workspace is outside the Slack organization this platform serves.",
          403,
        );
      }
      securityLog(revokeError ? "error" : "warn", "slack.install.failed", {
        category: "credential",
        actor: pending.startedBy || null,
        actorKind: "user",
        surface: "slack",
        result: "failure",
        reason: "workspace-id-unreadable",
        detail: {
          grantWithdrawn: revokeError === null,
          ...(revokeError ? { revokeError } : {}),
        },
      });
      return c.text("Could not complete the install. Try again.", 400);
    }

    const rotating = rotatingTokenFrom(result, Date.now());
    await deps.installs.record({
      teamId,
      teamName: result.team?.name ?? null,
      /* UNIT_BOUNDARY_DESCRIPTION: nothing means the handshake said this
       * workspace stands alone, which is a fact, so it is recorded as the empty
       * string; null stays reserved for an identity nothing recorded. */
      enterpriseId: result.enterprise?.id ?? "",
      botToken: result.access_token,
      rotation: rotating && {
        refreshToken: rotating.refreshToken,
        expiresAt: rotating.expiresAt,
      },
      installedBy: pending.startedBy || null,
    });

    securityLog("info", "slack.install", {
      category: "credential",
      actor: pending.startedBy || null,
      actorKind: "user",
      surface: "slack",
      result: "success",
      detail: { teamId },
    });

    return c.html(
      `<html><body><h2>${escapeHtml(deps.brandName)} is installed</h2>` +
        `<p>This workspace can now reach agents. You can close this window.</p>` +
        `</body></html>`,
    );
  });

  return routes;
}
