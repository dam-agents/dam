import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type {
  RuntimeDeliveryService,
  SessionDirectoryService,
  SpendCallCostReader,
  ToolApprovalReports,
} from "api-server-api";
import type { Db } from "db";
import { hasSlackChannelHistory } from "../../modules/agents/index.js";
import {
  createAgentFileChannelRoutes,
  type SatellitesComposition,
} from "../../modules/satellites/index.js";
import type { AgentStateCache } from "../../modules/agents/infrastructure/agent-state-cache.js";
import type { ArtifactLibraryFor } from "../../modules/artifact-library/index.js";
import { mountMcpRoutes } from "./mcp-endpoint.js";
import type { AgentFileStreamsFactory } from "../../modules/channels/infrastructure/agent-file-streams.js";
import {
  slackRules,
  slackWebLinks,
} from "../../modules/channels/infrastructure/slack-rules-copy.js";
import type { OutsidePostRequests } from "../../modules/approvals/services/outside-post-requests.js";
import type { AgentWebSearch } from "../../modules/web-search/services/platform-search.js";
import { resolveAgent } from "./agent-auth.js";
import { mountRuntimeTrpc } from "./runtime-trpc.js";
import {
  limitRequestBody,
  MAX_AGENT_REQUEST_BODY_BYTES,
} from "../../core/request-body-bounds.js";
import type { Config } from "../../config.js";
import type { ChannelManager } from "./../../modules/channels/services/channel-manager.js";

export interface HarnessApiServerAppDeps {
  agentStateCache: AgentStateCache;
  config: Config;
  db: Db;
  agentFileStreams: AgentFileStreamsFactory;
  channelManager: ChannelManager;
  runtimeHello: RuntimeDeliveryService;
  sessionDirectory: SessionDirectoryService;
  artifactLibraryFor: ArtifactLibraryFor;
  spendCalls: SpendCallCostReader;
  satellitesBoot: SatellitesComposition;
  toolApprovalsFor: (owner: string) => ToolApprovalReports;
  outsidePostRequestsFor: (
    owner: string,
    agentId: string,
  ) => OutsidePostRequests;
  webSearchFor?: (agentId: string) => Promise<AgentWebSearch | null>;
}

export function startHarnessApiServerApp(deps: HarnessApiServerAppDeps) {
  const {
    config,
    db,
    channelManager,
    runtimeHello,
    sessionDirectory,
    artifactLibraryFor,
  } = deps;

  const readsChannelHistory = hasSlackChannelHistory(db);
  const app = new Hono();
  app.route(
    "/",
    createAgentFileChannelRoutes({
      ownerOf: async (agentId) =>
        (await resolveAgent((id) => deps.agentStateCache.get(id), agentId))
          ?.owner ?? null,
      repo: deps.satellitesBoot.repo,
      fileChannel: deps.satellitesBoot.fileChannel,
    }),
  );
  app.use(limitRequestBody(MAX_AGENT_REQUEST_BODY_BYTES));
  mountMcpRoutes(app, {
    channelManager,
    namespace: config.namespace,
    fileStreams: deps.agentFileStreams,
    readAgent: (id) => deps.agentStateCache.get(id),
    artifactLibraryFor: (owner, agentId) =>
      artifactLibraryFor(owner, "mcp", {
        scope: { kind: "agent", agentId },
      }),
    agentHome: config.agentHome,
    readsChannelHistory,
    satelliteOps: deps.satellitesBoot.agentOps,
    satelliteMounts: {
      filesFor: (agentId, owner) =>
        deps.satellitesBoot.repo.grantedFilesSatellites(agentId, owner),
      isPresent: (agentId) =>
        deps.satellitesBoot.fileChannel.isPresent(agentId),
    },
    satelliteWaitDeadlineMs: config.satelliteWaitDeadlineMs,
    outsidePostRequestsFor: deps.outsidePostRequestsFor,
    ...(deps.webSearchFor ? { webSearchFor: deps.webSearchFor } : {}),
    slackRules: () =>
      channelManager.availableChannels().slack
        ? slackRules({
            brand: config.brand,
            webLinks: slackWebLinks(config.uiBaseUrl),
          })
        : null,
  });
  mountRuntimeTrpc(app, {
    readAgent: (id) => deps.agentStateCache.get(id),
    hello: runtimeHello,
    sessionDirectory,
    toolApprovalsFor: deps.toolApprovalsFor,
    spendCalls: deps.spendCalls,
  });

  const server = serve(
    { fetch: app.fetch, port: config.harnessServerPort },
    () => {
      process.stderr.write(
        `harness-api listening on http://localhost:${config.harnessServerPort}\n`,
      );
    },
  );

  server.on("upgrade", (_req, socket) => {
    socket.destroy();
  });

  return { server };
}
