import { z } from "zod";
import type { Db } from "db";
import type {
  AgentResource,
  SessionPair,
  SharedArtifactsService,
} from "api-server-api";
import type { Redis } from "ioredis";
import { createRemoteJWKSet } from "jose";

import type { AcpClientFactory } from "../../core/acp-client.js";
import type { ChannelTurnAttendance } from "../../core/turn-attendance.js";
import { createRedisTtlStore } from "../../core/ttl-store.js";
import type { SpendHoldReason } from "../spend/index.js";
import type { ArtifactService } from "../artifacts/services/artifact-service.js";
import {
  RELAY_TOKEN_TTL_MS,
  RENDER_TOKEN_TTL_MS,
  type RelayGrant,
  type RenderGrant,
} from "./domain/share-grant.js";
import {
  SHARE_LOGIN_TTL_MS,
  SHARE_SESSION_TTL_MS,
} from "./domain/share-session.js";
import type { AgentApiClient } from "./infrastructure/agent-api-client.js";
import { createArtifactLibraryRepository } from "./infrastructure/artifact-library-repository.js";
import { createPageDataRepository } from "./infrastructure/page-data-repository.js";
import { scanPageScripts } from "./infrastructure/page-script-scanner.js";
import {
  createPageDataReader,
  createPageDataService,
  type PageDataReader,
  type PageDataService,
} from "./services/page-data-service.js";
import {
  createArtifactSnapshotSweeper,
  type ArtifactSnapshotSweeper,
} from "./services/snapshot-sweeper.js";
import {
  createArtifactPromptChoices,
  createArtifactPromptPair,
} from "./infrastructure/artifact-prompt-profile.js";
import type { RunBoundary } from "../harness-config/domain/run-boundary.js";
import type { ProfileResolver } from "../profiles/index.js";
import {
  createKeycloakShareIdentity,
  keycloakShareJwksUrl,
} from "./infrastructure/keycloak-share-identity.js";
import {
  createArtifactLibraryService,
  type ArtifactLibraryDeps,
  type ArtifactLibraryServiceImpl,
  type ArtifactScope,
} from "./services/artifact-library-service.js";
import {
  createShareBridgeService,
  type ShareBridgeService,
  type ViewerPromptDelivery,
} from "./services/share-bridge-service.js";
import { createViewerPromptDelivery } from "./infrastructure/viewer-prompt-delivery.js";
import {
  createPageConversationAgent,
  type PageConversationAgent,
} from "./infrastructure/page-conversation-agent.js";
import { createAgentSessionList } from "./infrastructure/agent-session-list.js";
import {
  createArtifactExpirySweeper,
  type ArtifactExpirySweeper,
} from "./services/expiry-sweeper.js";
import {
  createRestrictedArtifactsCleanup,
  type RestrictedArtifactsCleanup,
} from "./services/restricted-artifacts-cleanup.js";
import {
  createRelayTokenService,
  createRenderTokenService,
  type RelayTokenService,
  type RenderTokenService,
} from "./services/grant-token-service.js";
import {
  createShareAuthService,
  type ShareAuthService,
} from "./services/share-auth-service.js";
import {
  createSharedArtifactsService,
  type SharedArtifactsDeps,
} from "./services/shared-artifacts-service.js";
import {
  createShareViewerService,
  type ShareViewerService,
} from "./services/share-viewer-service.js";

export interface ComposeArtifactLibraryForOwnerOpts {
  db: Db;
  artifacts: ArtifactService;
  owner: string;
  surface: string;
  scope?: ArtifactScope;
  shareBaseUrl: string;
  editor?: ArtifactLibraryDeps["editor"];
  sharedAgents?: ArtifactLibraryDeps["sharedAgents"];
  agentExists?: (agentId: string) => Promise<boolean>;
  ensureReady: (agentId: string) => Promise<void>;
  agentApi: AgentApiClient;
  prompts: ViewerPromptDelivery;
  validateChoice?: ArtifactLibraryDeps["validateChoice"];
  agentState?: ArtifactLibraryDeps["agentState"];
  sessionHeld?: ArtifactLibraryDeps["sessionHeld"];
  sealed: ArtifactLibraryDeps["sealed"];
  describeAgent: ArtifactLibraryDeps["describeAgent"];
  agentResource: ArtifactLibraryDeps["agentResource"];
  isRestrictedAgent: ArtifactLibraryDeps["isRestrictedAgent"];
  staticPages: ArtifactLibraryDeps["staticPages"];
  conversations: ArtifactLibraryDeps["conversations"];
}

export type ArtifactLibraryFor = (
  owner: string,
  surface: string,
  opts?: Pick<
    ComposeArtifactLibraryForOwnerOpts,
    "agentExists" | "editor" | "scope" | "sharedAgents" | "validateChoice"
  >,
) => ArtifactLibraryServiceImpl;

export function composeArtifactLibraryForOwner(
  opts: ComposeArtifactLibraryForOwnerOpts,
): { artifactLibrary: ArtifactLibraryServiceImpl } {
  return {
    artifactLibrary: createArtifactLibraryService({
      repo: createArtifactLibraryRepository(opts.db),
      artifacts: opts.artifacts,
      owner: opts.owner,
      surface: z
        .enum(["ui", "cli", "mcp", "system", "other"])
        .catch("other")
        .parse(opts.surface),
      ...(opts.scope ? { scope: opts.scope } : {}),
      shareBaseUrl: opts.shareBaseUrl,
      ...(opts.editor ? { editor: opts.editor } : {}),
      ...(opts.sharedAgents ? { sharedAgents: opts.sharedAgents } : {}),
      ...(opts.agentExists ? { agentExists: opts.agentExists } : {}),
      ensureReady: opts.ensureReady,
      agentApi: opts.agentApi,
      prompts: opts.prompts,
      pageData: composePageData({
        db: opts.db,
        artifacts: opts.artifacts,
        owner: opts.owner,
      }),
      scanPage: scanPageScripts,
      ...(opts.agentState ? { agentState: opts.agentState } : {}),
      promptChoices: createArtifactPromptChoices(opts.db),
      ...(opts.validateChoice ? { validateChoice: opts.validateChoice } : {}),
      ...(opts.sessionHeld ? { sessionHeld: opts.sessionHeld } : {}),
      sealed: opts.sealed,
      describeAgent: opts.describeAgent,
      agentResource: opts.agentResource,
      isRestrictedAgent: opts.isRestrictedAgent,
      staticPages: opts.staticPages,
      conversations: opts.conversations,
    }),
  };
}

export function composeSharedArtifacts(
  opts: Omit<SharedArtifactsDeps, "repo" | "pageData"> & { db: Db },
): SharedArtifactsService {
  const { db, ...deps } = opts;
  return createSharedArtifactsService({
    ...deps,
    repo: createArtifactLibraryRepository(db),
    pageData: composePageDataReader({ db, artifacts: deps.artifacts }),
  });
}

export function composePageData(opts: {
  db: Db;
  artifacts: ArtifactService;
  owner: string;
}): PageDataService {
  return createPageDataService({
    repo: createPageDataRepository(opts.db),
    artifacts: opts.artifacts,
    owner: opts.owner,
  });
}

export function composePageDataReader(opts: {
  db: Db;
  artifacts: ArtifactService;
}): PageDataReader {
  return createPageDataReader({
    repo: createPageDataRepository(opts.db),
    artifacts: opts.artifacts,
  });
}

export function composeArtifactSnapshotSweeper(opts: {
  db: Db;
  artifacts: ArtifactService;
  batchSize: number;
}): ArtifactSnapshotSweeper {
  return createArtifactSnapshotSweeper({
    repo: createPageDataRepository(opts.db),
    artifacts: opts.artifacts,
    batchSize: opts.batchSize,
  });
}

export function composeShareViewer(opts: {
  db: Db;
  artifacts: ArtifactService;
  agentResource: (agentId: string) => Promise<AgentResource | null>;
}): ShareViewerService {
  return createShareViewerService({
    repo: createArtifactLibraryRepository(opts.db),
    artifacts: opts.artifacts,
    agentResource: opts.agentResource,
  });
}

export function composeRestrictedArtifactsCleanup(opts: {
  db: Db;
  artifacts: ArtifactService;
}): RestrictedArtifactsCleanup {
  return createRestrictedArtifactsCleanup({
    repo: createArtifactLibraryRepository(opts.db),
    artifacts: opts.artifacts,
  });
}

export function composeShareRenderTokens(opts: {
  redis: Redis;
}): RenderTokenService {
  return createRenderTokenService({
    grants: createRedisTtlStore<RenderGrant>(
      opts.redis,
      "share:render",
      RENDER_TOKEN_TTL_MS,
    ),
  });
}

export function composeShareRelayTokens(opts: {
  redis: Redis;
}): RelayTokenService {
  return createRelayTokenService({
    grants: createRedisTtlStore<RelayGrant>(
      opts.redis,
      "share:relay",
      RELAY_TOKEN_TTL_MS,
    ),
  });
}

export function composeArtifactExpirySweeper(opts: {
  db: Db;
  artifacts: ArtifactService;
  batchSize: number;
}): ArtifactExpirySweeper {
  return createArtifactExpirySweeper({
    repo: createArtifactLibraryRepository(opts.db),
    artifacts: opts.artifacts,
    batchSize: opts.batchSize,
  });
}

export interface ComposeShareAuthOpts {
  redis: Redis;
  keycloak: {
    externalUrl: string;
    internalUrl: string;
    realm: string;
    clientId: string;
  };
  shareBaseUrl: string;
  storePrefix: string;
}

export function composeShareAuth(opts: ComposeShareAuthOpts): ShareAuthService {
  const shareBase = opts.shareBaseUrl.replace(/\/+$/, "");
  const keycloak = {
    keycloakExternalUrl: opts.keycloak.externalUrl,
    keycloakUrl: opts.keycloak.internalUrl,
    realm: opts.keycloak.realm,
  };
  return createShareAuthService({
    provider: createKeycloakShareIdentity(
      {
        ...keycloak,
        clientId: opts.keycloak.clientId,
        callbackUrl: `${shareBase}/auth/callback`,
      },
      {
        fetch: globalThis.fetch,
        idTokenKey: createRemoteJWKSet(keycloakShareJwksUrl(keycloak)),
      },
    ),
    pending: createRedisTtlStore(
      opts.redis,
      `${opts.storePrefix}:login`,
      SHARE_LOGIN_TTL_MS,
    ),
    sessions: createRedisTtlStore(
      opts.redis,
      `${opts.storePrefix}:session`,
      SHARE_SESSION_TTL_MS,
    ),
    shareBaseUrl: shareBase,
    now: () => Date.now(),
  });
}

export function composeArtifactPromptDelivery(opts: {
  makeAcpClient: AcpClientFactory;
  ensureReady: (agentId: string) => Promise<void>;
  spendHold: (agentId: string) => Promise<SpendHoldReason | null>;
  attendance: ChannelTurnAttendance;
  db: Db;
  resolveProfile: ProfileResolver;
  boundary?: RunBoundary;
}): ViewerPromptDelivery {
  const { db, resolveProfile, boundary, ...rest } = opts;
  return createViewerPromptDelivery({
    ...rest,
    promptPair: createArtifactPromptPair(db, resolveProfile, boundary),
  });
}

export function composePageConversationAgent(opts: {
  namespace: string;
  spendHold: (agentId: string) => Promise<SpendHoldReason | null>;
  channelPair: (agentId: string) => Promise<SessionPair | null | undefined>;
  db: Db;
  resolveProfile: ProfileResolver;
  boundary: RunBoundary;
}): PageConversationAgent {
  const { namespace, db, resolveProfile, ...rest } = opts;
  return createPageConversationAgent({
    ...rest,
    listSessions: createAgentSessionList(namespace),
    promptPair: createArtifactPromptPair(db, resolveProfile, opts.boundary),
  });
}

export function composeShareBridge(opts: {
  ensureReady: (agentId: string) => Promise<void>;
  agentApi: AgentApiClient;
  prompts: ViewerPromptDelivery;
}): ShareBridgeService {
  return createShareBridgeService(opts);
}
