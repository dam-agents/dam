import { randomUUID } from "node:crypto";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { Hono } from "hono";
import type { SlackOAuthPending } from "./slack.js";
import type { TtlStore } from "../../../core/ttl-store.js";
import type { SlackBindFlowStore } from "./slack-flows.js";
import type { IdentityLinkService } from "./../services/identity-link-service.js";
import {
  exchangeCodeForTokens,
  type KeycloakOAuthConfig,
} from "./identity-oauth.js";
import { securityLog } from "../../../core/security-log.js";

const FLOW_TTL_MS = 10 * 60 * 1000;

export const SLACK_LINK_COOKIE = "platform-slack-link";

/* UNIT_BOUNDARY_DESCRIPTION: what the person saw when they signed in, held
 * until they confirm the link. The Slack side names who wrote the command; the
 * platform side names the account that just signed in. Only the browser that
 * received the confirm page holds the token, and the link is written only by
 * the confirm it posts. */
export interface SlackLinkConfirm {
  slackUserId: string;
  teamId: string;
  channelId: string;
  intent: "login" | "bind" | "onboard";
  keycloakSub: string;
  platformName: string;
  browser: string;
  createdAt: number;
}

export function createSlackOAuthRoutes(deps: {
  pendingFlows: TtlStore<SlackOAuthPending>;
  bindFlows: SlackBindFlowStore;
  identityLinks: IdentityLinkService;
  oauthConfig: KeycloakOAuthConfig;
  uiBaseUrl: string;
  brandShort: string;
  brandName: string;
  confirms: TtlStore<SlackLinkConfirm>;
  cookieSecure: boolean;
}) {
  const routes = new Hono();
  const bindPage = `${deps.uiBaseUrl}/slack/bind`;

  routes.get("/oauth/callback", async (c) => {
    const code = c.req.query("code");
    const state = c.req.query("state");
    const error = c.req.query("error");

    if (error) {
      return c.text(
        error === "access_denied"
          ? `The sign-in was cancelled. Run \`/${deps.brandShort} login\` again.`
          : `The sign-in did not finish. Run \`/${deps.brandShort} login\` again.`,
        400,
      );
    }

    if (!code || !state) {
      return c.text("Missing parameters", 400);
    }

    const pending = await deps.pendingFlows.consume(state);
    if (!pending) {
      securityLog("warn", "identity.link.denied", {
        category: "channel",
        actor: null,
        actorKind: "external",
        surface: "slack",
        decision: "deny",
        reason: "invalid-state",
      });
      return c.text("Invalid or expired state", 400);
    }

    const isBind = pending.intent !== "login";

    if (Date.now() - pending.createdAt > FLOW_TTL_MS) {
      return isBind
        ? c.redirect(`${bindPage}?error=expired`)
        : c.text(
            `Login link expired. Run \`/${deps.brandShort} login\` again.`,
            400,
          );
    }

    const result = await exchangeCodeForTokens(
      deps.oauthConfig,
      code,
      pending.codeVerifier,
    );
    if ("error" in result) {
      process.stderr.write(`[slack-oauth] ${result.error}\n`);
      return isBind
        ? c.redirect(`${bindPage}?error=exchange_failed`)
        : c.text(
            `Token exchange failed. Run \`/${deps.brandShort} login\` again.`,
            400,
          );
    }

    const token = randomUUID();
    const browser = randomUUID();
    await deps.confirms.set(token, {
      slackUserId: pending.slackUserId,
      teamId: pending.teamId,
      channelId: pending.channelId,
      intent: pending.intent,
      keycloakSub: result.keycloakSub,
      platformName: result.preferredUsername ?? result.keycloakSub,
      browser,
      createdAt: Date.now(),
    });
    setCookie(c, SLACK_LINK_COOKIE, browser, {
      httpOnly: true,
      secure: deps.cookieSecure,
      sameSite: "Lax",
      path: "/api/slack",
      maxAge: Math.floor(FLOW_TTL_MS / 1000),
    });

    return c.html(
      renderConfirmPage({
        brandName: deps.brandName,
        slackUserId: pending.slackUserId,
        teamId: pending.teamId,
        platformName: result.preferredUsername ?? result.keycloakSub,
        platformSub: result.keycloakSub,
        token,
        verb: isBind ? "Connect" : "Link",
      }),
    );
  });

  routes.post("/oauth/link/confirm", async (c) => {
    const body = await c.req.parseBody();
    const token = typeof body.token === "string" ? body.token : "";
    const decision = typeof body.decision === "string" ? body.decision : "";
    const held = getCookie(c, SLACK_LINK_COOKIE);
    const parked = token ? await deps.confirms.peek(token) : null;
    /* UNIT_BOUNDARY_DESCRIPTION: an expired confirmation and a page opened in
     * another browser fail for different reasons, so each says its own: the
     * record is gone, or it names another browser. */
    if (!parked) {
      return c.html(
        renderNotice(
          deps.brandName,
          "That confirmation has expired, so nothing was linked. Run the command again in Slack.",
        ),
        400,
      );
    }
    const inThisBrowser = Boolean(held) && parked.browser === held;
    if (inThisBrowser)
      deleteCookie(c, SLACK_LINK_COOKIE, { path: "/api/slack" });

    if (!inThisBrowser) {
      securityLog("warn", "identity.link.denied", {
        category: "channel",
        actor: null,
        actorKind: "external",
        surface: "slack",
        decision: "deny",
        reason: "confirm-not-in-this-browser",
      });
      return c.html(
        renderNotice(
          deps.brandName,
          "This confirmation is not valid in this browser, so nothing was linked. Run the command again in Slack.",
        ),
        400,
      );
    }

    const confirm = await deps.confirms.consume(token);
    if (!confirm) {
      return c.html(
        renderNotice(
          deps.brandName,
          "That confirmation has expired, so nothing was linked. Run the command again in Slack.",
        ),
        400,
      );
    }

    if (decision !== "confirm") {
      return c.html(
        renderNotice(
          deps.brandName,
          "Nothing was linked. You can close this window.",
        ),
      );
    }

    await deps.identityLinks.link(
      "slack",
      confirm.slackUserId,
      confirm.keycloakSub,
      confirm.teamId,
    );
    securityLog("info", "identity.link", {
      category: "channel",
      actor: confirm.keycloakSub,
      actorKind: "user",
      surface: "slack",
      result: "success",
      detail: {
        externalUserId: confirm.slackUserId,
        confirmed: true,
      },
    });

    if (confirm.intent !== "login") {
      const flowId = await deps.bindFlows.create({
        slackChannelId: confirm.channelId,
        teamId: confirm.teamId,
        slackUserId: confirm.slackUserId,
        keycloakSub: confirm.keycloakSub,
        ...(confirm.intent === "onboard" ? { onboard: true } : {}),
      });
      return c.redirect(`${bindPage}?flow=${flowId}`, 303);
    }

    return c.html(
      renderNotice(
        deps.brandName,
        "Account linked. You can close this window and return to Slack.",
      ),
    );
  });

  return routes;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function page(body: string): string {
  return `<!doctype html>
<html>
  <head><meta charset="utf-8" /><title>Link account</title></head>
  <body style="font-family: system-ui, sans-serif; padding: 2rem; color: #333; max-width: 34rem;">
${body}
  </body>
</html>`;
}

function renderNotice(brandName: string, message: string): string {
  return page(
    `    <p>${escapeHtml(message)}</p>\n    <p style="color:#777">${escapeHtml(brandName)}</p>`,
  );
}

function renderConfirmPage(input: {
  brandName: string;
  slackUserId: string;
  teamId: string;
  platformName: string;
  platformSub: string;
  token: string;
  verb: string;
}): string {
  const slackSide = `Slack account ${input.slackUserId} in workspace ${input.teamId}`;
  const platformSide = `${input.platformName} (${input.platformSub})`;
  const token = escapeHtml(input.token);
  return page(
    `    <h2>${escapeHtml(input.verb)} this Slack account to this platform account?</h2>
    <p>Slack: <strong>${escapeHtml(slackSide)}</strong></p>
    <p>Platform: <strong>${escapeHtml(platformSide)}</strong></p>
    <form method="post" action="/api/slack/oauth/link/confirm" style="display:inline">
      <input type="hidden" name="token" value="${token}" />
      <input type="hidden" name="decision" value="confirm" />
      <button type="submit" style="padding:0.5rem 1rem;font-size:1rem;">${escapeHtml(input.verb)} these accounts</button>
    </form>
    <form method="post" action="/api/slack/oauth/link/confirm" style="display:inline;margin-left:0.5rem">
      <input type="hidden" name="token" value="${token}" />
      <input type="hidden" name="decision" value="cancel" />
      <button type="submit" style="padding:0.5rem 1rem;font-size:1rem;">Cancel</button>
    </form>
    <p style="color:#777">If you do not recognise both accounts, choose Cancel. ${escapeHtml(input.brandName)}</p>`,
  );
}
