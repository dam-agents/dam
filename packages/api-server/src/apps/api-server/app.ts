import type { Duplex } from "node:stream";
import { serve } from "@hono/node-server";
import { Hono, type MiddlewareHandler } from "hono";
import { except } from "hono/combine";
import {
  authenticatePrincipal,
  type Authenticate,
  type AuthSite,
} from "./admission/auth.js";
import { createAuthMiddleware } from "./admission/auth-middleware.js";
import {
  createTermsGate,
  isTermsOnlyTrpcCall,
} from "./admission/terms-middleware.js";
import { createAcpRelay } from "./agent-proxies/acp-relay.js";
import { createAgentTrpcRelay } from "./agent-proxies/agent-trpc-relay.js";
import { createAgentTrpcProxy } from "./agent-proxies/trpc-proxy.js";
import { createEditorRuntimeAccess } from "./agent-proxies/editor-runtime-access.js";
import { createEditorSockets } from "./agent-proxies/editor-sockets.js";
import { composeEditorStanding } from "../../modules/agents/index.js";
import { editorEmailOf, type UserIdentity } from "api-server-api";
import { createFileUploadProxy } from "./agent-proxies/file-upload-proxy.js";
import { createImportProxy } from "./agent-proxies/import-proxy.js";
import { createSshRelay } from "./agent-proxies/ssh-relay.js";
import {
  createBrowserStreamRelay,
  requiresConnectionAddress,
} from "./agent-proxies/browser-stream-relay.js";
import { createTerminalRelay } from "./agent-proxies/terminal-relay.js";
import {
  createRelayAdmission,
  createUpgradeHandler,
  relayRoute,
  selfAuthenticated,
  type UpgradeRouteHandler,
} from "./agent-proxies/upgrade.js";
import type { ApiServerDeps, ApiVariables } from "./deps.js";
import { getLogger } from "../../core/logger.js";
import { mountRoutes } from "./routes/index.js";
import { createUiRoutes } from "./routes/ui.js";
import { createApiContextFactory } from "./trpc/context.js";
import { createTrpcHttpRoutes } from "./trpc/http.js";
import { createTrpcWsEndpoint } from "./trpc/ws.js";

export const securityHeaders: MiddlewareHandler = async (c, next) => {
  await next();
  if (c.res.status !== 304 && !c.res.headers.has("Cache-Control"))
    c.header("Cache-Control", "no-cache, no-store, must-revalidate");
  c.header("X-Content-Type-Options", "nosniff");
  if (!c.res.headers.has("X-Frame-Options"))
    c.header("X-Frame-Options", "DENY");
  c.header("Referrer-Policy", "no-referrer");
  c.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
};

const PUBLIC_PATHS = [
  "/api/health",
  "/api/ready",
  "/api/version",
  "/api/auth/config",
  "/api/brand",
  "/api/brand/*",
  "/api/public/*",
  "/api/oauth/callback",
  "/api/oauth/client-metadata.json",
  "/api/slack/oauth/callback",
  "/api/slack/oauth/link/confirm",
  "/api/slack/install/callback",
  "/api/telegram/oauth/callback",
  "/api/terms",
];

/* UNIT_BOUNDARY_DESCRIPTION: every way into the API server, put together before anything listens: the HTTP routes, and the paths that upgrade to a socket. The server serves exactly what this returns, and the test of every way in walks exactly what this returns, so nothing is served that the test does not see. */
export function composeApiServerApp(deps: ApiServerDeps) {
  const { config } = deps;
  const verifyOwner = (agentId: string, ownerSub: string) =>
    deps.agentsRepo.isOwnedBy(agentId, ownerSub);
  const ensureReady = (agentId: string) => deps.agentsRepo.ensureReady(agentId);
  const editorStanding = composeEditorStanding({
    db: deps.db,
    repo: deps.agentsRepo,
  });
  const editorRuntime = createEditorRuntimeAccess({ editorStanding });
  const standingOf = async (agentId: string, user: UserIdentity) => {
    if (await verifyOwner(agentId, user.sub)) return { role: "owner" as const };
    const email = editorEmailOf(user);
    if (email === null) return null;
    const standing = await editorStanding(agentId, {
      sub: user.sub,
      editorEmail: email,
    });
    return standing && { role: "editor" as const, email, ...standing };
  };
  const contextFor = createApiContextFactory(deps);
  /* UNIT_BOUNDARY_DESCRIPTION: every request that composes a context starts giving a person their assistant, when the install offers them one and they have accepted the Terms of Use; nothing waits for the create, so a slow store delays no page, and a person who already has it pays one read. */
  const composeApiContext = async (user: UserIdentity, surface: string) => {
    const ctx = contextFor(user, surface);
    ctx.provisionAssistant();
    return ctx;
  };

  const authenticate: Authenticate = (token, site: AuthSite) =>
    authenticatePrincipal(deps.auth.verify, token, site);

  const app = new Hono<{ Variables: ApiVariables }>();

  app.use("*", deps.environmentGate.middleware);
  app.use("*", deps.shareHostGate);
  app.use("*", securityHeaders);
  app.use(
    "/api/*",
    except(
      PUBLIC_PATHS,
      createAuthMiddleware(authenticate, deps.surfaceAttribution),
    ),
  );
  app.use(
    "/api/*",
    except(
      (c) => isTermsOnlyTrpcCall(new URL(c.req.raw.url).pathname),
      createTermsGate(deps.terms),
    ),
  );
  mountRoutes(app, deps);
  app.route("/api/trpc", createTrpcHttpRoutes({ composeApiContext }));
  app.all(
    "/api/agents/:id/trpc/*",
    createAgentTrpcProxy({
      namespace: config.namespace,
      verifyOwner,
      editorRuntime,
      ensureReady,
    }),
  );
  app.put(
    "/api/agents/:id/files/upload",
    createFileUploadProxy({
      namespace: config.namespace,
      verifyOwner,
      editorRuntime,
      ensureReady,
    }),
  );
  app.post(
    "/api/agents/:id/import",
    createImportProxy({
      namespace: config.namespace,
      maxImportBundleBytes: config.maxImportBundleBytes,
      verifyOwner,
      ensureReady,
    }),
  );

  const ui = createUiRoutes({
    root: config.uiRoot,
    title: config.brand.title || config.brand.name,
  });
  if (ui) app.route("/", ui);

  const trpcWs = createTrpcWsEndpoint({
    authenticate,
    surfaceAttribution: deps.surfaceAttribution,
    composeApiContext,
  });
  const editorSockets = createEditorSockets({
    bus: deps.redisBus,
    editorStanding,
  });
  const relayAdmission = createRelayAdmission({
    authenticate,
    standingOf,
    editorSockets,
    isTermsAccepted: deps.isTermsAccepted,
    surfaceAttribution: deps.surfaceAttribution,
    ownerMayAct: async (sub) =>
      (await deps.apiKeysModule.verifyOwnerActive(sub)) !== "inactive",
  });
  const acpRelay = createAcpRelay(
    config.namespace,
    deps.agentsRepo,
    deps.approvalsRelay,
    deps.sessionPresence,
    deps.firePair,
    deps.runBoundary,
  );
  const terminalRelay = createTerminalRelay(
    config.namespace,
    deps.agentsRepo,
    deps.sessionPresence,
    deps.redisBus,
  );
  const sshRelay = createSshRelay(
    config.namespace,
    deps.agentsRepo,
    deps.sessionPresence,
  );
  const browserStreamRelay = createBrowserStreamRelay(
    config.namespace,
    deps.agentsRepo,
    deps.sessionPresence,
    "/api/browser/display",
  );
  const agentTrpcRelay = createAgentTrpcRelay(
    config.namespace,
    deps.agentsRepo,
  );

  const sockets: Record<string, UpgradeRouteHandler> = {
    "/api/trpc-ws": selfAuthenticated(trpcWs),
    "/api/agents/:id/acp": relayRoute(
      relayAdmission,
      acpRelay,
      "acp",
      "sessions:manage",
    ),
    "/api/agents/:id/terminal": relayRoute(
      relayAdmission,
      terminalRelay,
      "terminal",
      "terminal:manage",
    ),
    "/api/agents/:id/ssh": relayRoute(
      relayAdmission,
      sshRelay,
      "ssh",
      "terminal:manage",
    ),
    "/api/public/browser-stream/:id/api/websockets": relayRoute(
      relayAdmission,
      browserStreamRelay,
      "browser",
      "sessions:manage",
      (agentId) => requiresConnectionAddress(deps.agentsRepo, agentId),
    ),
    "/api/agents/:id/trpc-ws": relayRoute(
      relayAdmission,
      agentTrpcRelay,
      "trpc",
      "sessions:manage",
    ),
  };

  return {
    app,
    sockets,
    trpcWs,
    closeRelays() {
      acpRelay.close();
      terminalRelay.close();
      sshRelay.close();
      browserStreamRelay.close();
      agentTrpcRelay.close();
      editorSockets.close();
    },
  };
}

export function startApiServerApp(deps: ApiServerDeps) {
  const { config } = deps;
  const { app, sockets, trpcWs, closeRelays } = composeApiServerApp(deps);

  const server = serve(
    {
      fetch: app.fetch,
      port: config.port,
      serverOptions: {
        requestTimeout: 0,
        headersTimeout: 60_000,
      },
    },
    () => {
      process.stderr.write(
        `api-server listening on http://localhost:${config.port}\n`,
      );
      deps.meshSelfcheck.start();
    },
  );

  const pathUpgrades = createUpgradeHandler(sockets);
  server.on("upgrade", (req, socket, head) => {
    if (deps.environmentGate.handleUpgrade(req, socket as Duplex, head)) return;
    void pathUpgrades(req, socket as Duplex, head).catch((err: unknown) => {
      getLogger().error(
        { path: req.url?.split("?")[0], error: (err as Error).message },
        "upgrade.unhandled",
      );
      socket.destroy();
    });
  });

  return { server, trpcWs, closeRelays };
}
