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
import type { ArtifactService } from "../../modules/artifacts/services/artifact-service.js";
import {
  composeKbPublishGate,
  composeKbShareServing,
} from "../../modules/kb-shares/index.js";
import { createConnectionsRepository } from "../../modules/connections/infrastructure/connections-repository.js";
import type { SecretStore } from "../../modules/secret-store/index.js";
import { mountMcpRoutes } from "./mcp-endpoint.js";
import type { AgentSecretRequests } from "../../modules/connections/services/agent-secret-requests.js";
import type { EgressProposals } from "../../modules/approvals/services/egress-proposals.js";
import type { OutsidePostRequests } from "../../modules/approvals/services/outside-post-requests.js";
import type { AgentWebSearch } from "../../modules/web-search/services/platform-search.js";
import { mountAgentKbRoutes } from "./kb-endpoint.js";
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
  channelManager: ChannelManager;
  runtimeHello: RuntimeDeliveryService;
  sessionDirectory: SessionDirectoryService;
  artifacts: ArtifactService;
  artifactLibraryFor: ArtifactLibraryFor;
  spendCalls: SpendCallCostReader;
  satellitesBoot: SatellitesComposition;
  secretStore: SecretStore;
  toolApprovalsFor: (owner: string) => ToolApprovalReports;
  agentSecretRequestsFor: (
    owner: string,
    agentId: string,
  ) => AgentSecretRequests;
  egressProposalsFor: (owner: string, agentId: string) => EgressProposals;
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
    artifacts,
    artifactLibraryFor,
    secretStore,
  } = deps;

  const publishLimits = {
    perFileMaxBytes: config.kbSharePerFileMaxBytes,
    totalMaxBytes: config.kbShareTotalMaxBytes,
    maxFiles: config.kbShareMaxFiles,
  };


  const connectionsRepo = createConnectionsRepository(db);
  const kbMcp = composeKbShareServing({
    db,
    store: artifacts,
    getAgent: (id) => deps.agentStateCache.get(id),
    grepDeadlineMs: config.kbShareGrepDeadlineMs,
  });
  const kbPublishGate = composeKbPublishGate({
    db,
    store: artifacts,
    publishLimits,
  });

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
    agentSecretRequestsFor: deps.agentSecretRequestsFor,
    egressProposalsFor: deps.egressProposalsFor,
    outsidePostRequestsFor: deps.outsidePostRequestsFor,
    ...(deps.webSearchFor ? { webSearchFor: deps.webSearchFor } : {}),
  });
  mountAgentKbRoutes(app, {
    readAgent: (id) => deps.agentStateCache.get(id),
    kbMcp,
    connections: connectionsRepo,
    secretStore,
  });
  mountRuntimeTrpc(app, {
    readAgent: (id) => deps.agentStateCache.get(id),
    hello: runtimeHello,
    sessionDirectory,
    kbPublish: kbPublishGate,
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
