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
import { accountableUser, type Authenticated } from "api-server-api";
import { httpEnforcement } from "./access/http-enforce.js";
import {
  createFileDownloadProxy,
  FILE_TICKET_DOWNLOAD_PATH,
} from "./agent-proxies/file-download-proxy.js";
import { createFileUploadProxy } from "./agent-proxies/file-upload-proxy.js";
import { createImportProxy } from "./agent-proxies/import-proxy.js";
import {
  createBrowserStreamRelay,
  requiresConnectionAddress,
} from "./agent-proxies/browser-stream-relay.js";
import {
  createRelayAdmission,
  createUpgradeHandler,
  relayRoute,
  selfAuthenticated,
} from "./agent-proxies/upgrade.js";
import { createAccessChanges } from "./agent-proxies/access-changes.js";
import { createLinkStanding } from "./agent-proxies/link-standing.js";
import type { ApiServerDeps, ApiVariables } from "./deps.js";
import { getLogger } from "../../core/logger.js";
import { events$, EventType } from "../../events.js";
import { composeMachineLinkWatch } from "../../modules/machine-links/index.js";
import { mountRoutes } from "./routes/index.js";
import { createUiRoutes } from "./routes/ui.js";
import { createApiContextFactory } from "./trpc/context.js";
import { createTrpcHttpRoutes } from "./trpc/http.js";
import { createTrpcWsEndpoint } from "./trpc/ws.js";
import { restrictedHarnessRefusal } from "../../modules/harness-config/index.js";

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

export function startApiServerApp(deps: ApiServerDeps) {
  const { config } = deps;
  const ensureReady = (agentId: string) => deps.agentsRepo.ensureReady(agentId);
  const { forRequest, enforcement } = createApiContextFactory(deps);
  /* UNIT_BOUNDARY_DESCRIPTION: every request that composes a context starts giving a person their assistant, when the install offers them one and they have accepted the Terms of Use; nothing waits for the create, so a slow store delays no page, and a person who already has it pays one read. */
  const composeApiContext = async (caller: Authenticated, surface: string) => {
    const ctx = forRequest(caller, surface);
    ctx.provisionAssistant();
    return ctx;
  };

  const authenticate: Authenticate = (token, site: AuthSite) =>
    authenticatePrincipal(deps.auth.verify, token, site);

  const ownerMayAct = async (sub: string) =>
    (await deps.apiKeysModule.verifyOwnerActive(sub)) !== "inactive";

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
  app.use("/api/*", except(PUBLIC_PATHS, httpEnforcement(enforcement.decide)));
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
      ensureReady,
    }),
  );
  app.put(
    "/api/agents/:id/files/upload",
    createFileUploadProxy({
      namespace: config.namespace,
      ensureReady,
      budget: deps.transferBudget,
    }),
  );
  const fileDownloads = createFileDownloadProxy({
    namespace: config.namespace,
    ensureReady,
    budget: deps.transferBudget,
    tickets: deps.fileDownloadTickets,
    mayStillRead: async (caller, agentId) =>
      (await ownerMayAct(accountableUser(caller.principal))) &&
      (await enforcement.permissionsOn(caller, agentId, ["sessions:manage"]))
        .size > 0,
  });
  app.get("/api/agents/:id/files/download", fileDownloads.direct);
  app.post("/api/agents/:id/files/download-ticket", fileDownloads.ticket);
  app.get(FILE_TICKET_DOWNLOAD_PATH, fileDownloads.byTicket);
  app.post(
    "/api/agents/:id/import",
    createImportProxy({
      namespace: config.namespace,
      maxImportBundleBytes: config.maxImportBundleBytes,
      budget: deps.transferBudget,
      ensureReady,
    }),
  );

  const ui = createUiRoutes({
    root: config.uiRoot,
    title: config.brand.title || config.brand.name,
  });
  if (ui) app.route("/", ui);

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

  const trpcWs = createTrpcWsEndpoint({
    authenticate,
    surfaceAttribution: deps.surfaceAttribution,
    composeApiContext,
  });
  const accessChanges = createAccessChanges({ bus: deps.redisBus });
  const relayAdmission = createRelayAdmission({
    authenticate,
    decide: enforcement.decide,
    permissionsOn: enforcement.permissionsOn,
    accessChanges,
    isTermsAccepted: deps.isTermsAccepted,
    surfaceAttribution: deps.surfaceAttribution,
    ownerMayAct,
  });
  /* UNIT_BOUNDARY_DESCRIPTION: the browser stream's socket is opened by its page, which runs what an Agent's machine sends and so holds no sign-in: it is admitted by ticket alone. */
  const browserStreamAdmission = createRelayAdmission({
    authenticate,
    decide: enforcement.decide,
    permissionsOn: enforcement.permissionsOn,
    accessChanges,
    isTermsAccepted: deps.isTermsAccepted,
    surfaceAttribution: deps.surfaceAttribution,
    ownerMayAct,
    ticket: deps.browserStreamTickets.redeem,
  });
  const linkWatch = composeMachineLinkWatch({
    k8s: deps.k8sClient,
    stillAllowed: createLinkStanding({
      liveKey: deps.apiKeysModule.liveKeyById,
      decide: enforcement.decide,
      ownerMayAct,
    }),
    keyRevoked: (onRevoked) => {
      const watched = events$().subscribe((event) => {
        if (
          event.type === EventType.ApiKeyChanged &&
          event.action !== "created"
        )
          onRevoked();
      });
      return () => watched.unsubscribe();
    },
  });
  const stopLinkWatch = linkWatch.start();
  const acpRelay = createAcpRelay(
    config.namespace,
    deps.agentsRepo,
    deps.approvalsRelay,
    deps.sessionPresence,
    deps.firePair,
    deps.runBoundary,
    async (agentId, harness) =>
      (await deps.agentsRepo.get(agentId))?.restricted === true
        ? restrictedHarnessRefusal(deps.harnessCatalog, harness)
        : undefined,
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

  const pathUpgrades = createUpgradeHandler({
    "/api/trpc-ws": selfAuthenticated(trpcWs),
    "/api/agents/:id/acp": relayRoute(
      relayAdmission,
      acpRelay,
      "acp",
      "sessions:manage",
    ),
    "/api/public/browser-stream/:id/api/websockets": relayRoute(
      browserStreamAdmission,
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
  });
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

  return {
    server,
    trpcWs,
    closeRelays() {
      accessChanges.close();
      stopLinkWatch();
      acpRelay.close();
      browserStreamRelay.close();
      agentTrpcRelay.close();
    },
  };
}
