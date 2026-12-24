import type { Hono } from "hono";
import type { AuthConfig } from "api-server-api";
import { LEAVING_PATH } from "api-server-api/static-page";
import {
  ARTIFACT_RELAY_PATH,
  createArtifactLibraryRoutes,
  createLeavingRoutes,
} from "../../../modules/artifact-library/index.js";
import { createSlackOAuthRoutes } from "../../../modules/channels/infrastructure/slack-oauth.js";
import {
  createSlackInstallRoutes,
  SLACK_INSTALL_BOT_SCOPES,
} from "../../../modules/channels/infrastructure/slack-install-routes.js";
import { createTelegramOAuthRoutes } from "../../../modules/channels/infrastructure/telegram-oauth.js";
import type { ApiServerDeps, ApiVariables } from "../deps.js";
import { keycloakRealmUrl } from "../../../core/address-sets.js";
import { createOAuthRoutes } from "../../../modules/connections/index.js";
import {
  createAgentDiscoveryRoutes,
  readAgentSkill,
} from "./agent-discovery.js";
import { createBrandRoutes } from "./brand.js";
import { createLoginTestimonialsRoutes } from "./login-testimonials.js";
import {
  createTestimonialPhotoRoutes,
  TESTIMONIAL_PHOTO_PATHS,
} from "../../../modules/login-testimonials/infrastructure/testimonial-photos.js";
import { createPublicAgentRoutes } from "../../../modules/agents/index.js";

type App = Hono<{ Variables: ApiVariables }>;

export function mountRoutes(app: App, boot: ApiServerDeps): void {
  const { config, terms, jwksWarmup } = boot;

  app.get("/api/health", (c) => {
    if (c.req.query("probe") !== "live") return c.json({ status: "ok" });
    const state = boot.meshSelfcheck.snapshot();
    return c.json(state, state.live ? 200 : 503);
  });
  app.get("/api/ready", (c) => {
    if (!jwksWarmup.ready())
      return c.json({ status: "starting", waitingFor: "jwks" }, 503);
    return boot.meshSelfcheck.ready()
      ? c.json({ status: "ok" })
      : c.json({ status: "unready", waitingFor: "mesh" }, 503);
  });
  app.get("/api/version", (c) =>
    c.json({
      serverVersion: config.appVersion,
      ...(config.minClientCliVersion !== undefined && {
        minClientVersion: config.minClientCliVersion,
      }),
      ...(config.recommendedClientCliVersion !== undefined && {
        recommendedClientVersion: config.recommendedClientCliVersion,
      }),
      appVersion: config.appVersion,
    }),
  );
  app.get("/api/auth/config", (c) =>
    c.json({
      issuer: keycloakRealmUrl(
        boot.addresses.forHost(c.req.header("host")),
        config.keycloakRealm,
      ),
      clientId: config.keycloakClientId,
      cliClientId: config.keycloakCliClientId,
      inspectorRole: config.keycloakInspectorRole ?? "",
      browserStreamBaseUrl: boot.addresses.forHost(c.req.header("host"))
        .contentBaseUrl,
    } satisfies AuthConfig),
  );
  app.get("/api/terms", (c) => c.json(terms.document()));
  app.route("/api/brand", createBrandRoutes(config.brand));
  app.route(LEAVING_PATH, createLeavingRoutes());
  app.route(
    "/",
    createAgentDiscoveryRoutes({
      skill: readAgentSkill(config.agentSkillPath),
      brandName: config.brand.name,
      serverUrl: config.uiBaseUrl,
      recommendedCliVersion: config.recommendedClientCliVersion,
    }),
  );
  const testimonialPhotos = createTestimonialPhotoRoutes(
    boot.loginTestimonials.photos,
  );
  for (const path of TESTIMONIAL_PHOTO_PATHS.serve)
    app.route(path, testimonialPhotos.serve);
  app.route(
    "/api/public/login-testimonials",
    createLoginTestimonialsRoutes({
      read: boot.loginTestimonials.readPublic,
      addresses: boot.addresses,
    }),
  );
  for (const path of TESTIMONIAL_PHOTO_PATHS.upload)
    app.route(path, testimonialPhotos.upload);
  app.route(
    "/api/public",
    createPublicAgentRoutes({ service: boot.publicAgentPageService }),
  );

  app.route(
    "/api/oauth",
    createOAuthRoutes({
      db: boot.db,
      secretStore: boot.secretStore,
      engine: boot.connectionsBoot.oauthEngine,
      githubAppEngine: boot.connectionsBoot.githubAppEngine,
      templates: boot.connectionsBoot.templates,
      runtimeMutator: boot.runtimeMutator,
      mcpToolLister: boot.connectionsBoot.mcpToolLister,
      uiBaseUrl: config.uiBaseUrl,
      brandName: config.brand.name,
    }),
  );

  boot.mountTelemetryRoutes(app);
  boot.mountUsageRoutes(app);

  app.route(
    "/api/artifact-library",
    createArtifactLibraryRoutes({
      artifactLibraryFor: boot.artifactLibraryFor,
      artifacts: boot.artifacts,
      relayDownloads: boot.artifactRelayDownloads,
      budget: boot.transferBudget,
    }),
  );
  app.route(ARTIFACT_RELAY_PATH, boot.artifactRelayDownloads.routes);

  if (config.slackAppToken || config.e2eEnabled) {
    app.route(
      "/api/slack",
      createSlackOAuthRoutes({
        pendingFlows: boot.pendingSlackOAuthFlows,
        confirms: boot.pendingSlackLinkConfirms,
        bindFlows: boot.slackBindFlows,
        identityLinks: boot.identityLinkService,
        brandShort: config.brand.short,
        brandName: config.brand.name,
        uiBaseUrl: config.uiBaseUrl,
        cookieSecure: config.uiBaseUrl.startsWith("https:"),
        oauthConfig: {
          keycloakExternalUrl: config.keycloakExternalUrl,
          keycloakUrl: config.keycloakUrl,
          keycloakRealm: config.keycloakRealm,
          keycloakClientId: config.keycloakClientId,
          callbackUrl: `${config.uiBaseUrl}/api/slack/oauth/callback`,
        },
      }),
    );
  }

  if (
    config.slackClientId &&
    config.slackClientSecret &&
    config.keycloakSlackInstallerRole
  ) {
    app.route(
      "/api/slack",
      createSlackInstallRoutes({
        pendingInstalls: boot.pendingSlackInstalls,
        installs: boot.slackInstalls,
        brandName: config.brand.name,
        installerRole: config.keycloakSlackInstallerRole,
        oauth: {
          clientId: config.slackClientId,
          clientSecret: config.slackClientSecret,
          callbackUrl: `${config.uiBaseUrl}/api/slack/install/callback`,
          scopes: SLACK_INSTALL_BOT_SCOPES,
          enterpriseId: config.slackEnterpriseId,
        },
      }),
    );
  }

  if (config.telegramBotToken && boot.telegramBindFlows) {
    app.route(
      "/api/telegram",
      createTelegramOAuthRoutes({
        pendingFlows: boot.pendingTelegramOAuthFlows,
        bindFlows: boot.telegramBindFlows,
        oauthConfig: {
          keycloakExternalUrl: config.keycloakExternalUrl,
          keycloakUrl: config.keycloakUrl,
          keycloakRealm: config.keycloakRealm,
          keycloakClientId: config.keycloakClientId,
          callbackUrl: `${config.uiBaseUrl}/api/telegram/oauth/callback`,
        },
        uiBaseUrl: config.uiBaseUrl,
      }),
    );
  }
}
