import type {
  ArtifactApiRelayInput,
  ArtifactApiRequestInput,
  ArtifactApiRequestResult,
} from "agent-runtime-api";
import { pageConversationNameSchema } from "api-server-api";
import type {
  ArtifactCallAgentApiResult,
  ArtifactKind,
  ArtifactListConversationsResult,
  ArtifactOpenConversationResult,
  ArtifactSendPromptResult,
  Principal,
  ArtifactVisibility,
  SessionPair,
} from "api-server-api";

import type { PageAgentState } from "../../modules/artifact-library/domain/page-data.js";
import type { ArtifactPromptPair } from "../../modules/artifact-library/infrastructure/artifact-prompt-profile.js";
import type { PageConversationAgent } from "../../modules/artifact-library/infrastructure/page-conversation-agent.js";
import type { AgentApiClient } from "../../modules/artifact-library/infrastructure/agent-api-client.js";
import type {
  ArtifactLibraryRepository,
  ArtifactRow,
} from "../../modules/artifact-library/infrastructure/artifact-library-repository.js";
import { createArtifactLibraryService } from "../../modules/artifact-library/services/artifact-library-service.js";
import type {
  ViewerPromptDelivery,
  ViewerPromptOutcome,
} from "../../modules/artifact-library/services/share-bridge-service.js";
import type { ArtifactService } from "../../modules/artifacts/services/artifact-service.js";
import { pageDataStub } from "./page-data-stub.js";
import { createStaticPages } from "../../modules/artifact-library/infrastructure/static-page-renderer.js";
import { scanPageScripts } from "../../modules/artifact-library/infrastructure/page-script-scanner.js";

type AppAnswer = { status: number; contentType: string | null; body: string };

/** UNIT_BOUNDARY_DESCRIPTION: a Session as an Agent's runtime lists it: `startedBy` is the sub of the person whose prompt started it, `updatedAt` is null until the Session has had a prompt, and `title` is the start of its first typed prompt. */
export interface ListedAgentSession {
  sessionId: string;
  type: string;
  key: string;
  createdAt: string;
  updatedAt: string | null;
  startedBy: string | null;
  title: string | null;
}

interface FakeAgent {
  awake: boolean;
  reachable: boolean;
  oldRuntime: boolean;
  app: ((request: ArtifactApiRelayInput) => AppAnswer) | null;
  received: string[];
  sessions: ListedAgentSession[];
  listing: "answers" | "fails";
  spendHold: "limit" | null;
  state: PageAgentState;
}

export interface AgentHandle {
  hibernate(): AgentHandle;
  failToWake(): AgentHandle;
  runOldRuntime(): AgentHandle;
  serve(app: (request: ArtifactApiRelayInput) => AppAnswer): AgentHandle;
  holdSessions(...sessions: ListedAgentSession[]): AgentHandle;
  failToListSessions(): AgentHandle;
  reachSpendLimit(): AgentHandle;
  be(state: PageAgentState): AgentHandle;
  isAwake(): boolean;
  received(): string[];
}

export interface PublishOptions {
  owner?: string;
  by?: string | null;
  kind?: ArtifactKind;
  interactive?: boolean;
  visibility?: ArtifactVisibility;
}

function unused(name: string): never {
  throw new Error(`${name} is not part of the artifact api world`);
}

function ownerScopedRepo(rows: ArtifactRow[]): ArtifactLibraryRepository {
  return new Proxy({} as ArtifactLibraryRepository, {
    get: (_target, method: string) =>
      method === "getArtifact"
        ? (id: string, owner: string) =>
            Promise.resolve(
              rows.find((r) => r.id === id && r.owner === owner) ?? null,
            )
        : () => unused(`repository.${method}`),
  });
}

function relay(agent: FakeAgent, request: ArtifactApiRelayInput) {
  if (agent.oldRuntime)
    return { ok: false, reason: "unsupported-runtime" } as const;
  if (!agent.app) return { ok: false, reason: "app-not-listening" } as const;
  agent.received.push(`${request.method} ${request.path}`);
  return { ok: true, ...agent.app(request) } satisfies ArtifactApiRequestResult;
}

type DeliveredPrompt = Parameters<ViewerPromptDelivery["deliver"]>[0];

export function createArtifactApiWorld() {
  const rows: ArtifactRow[] = [];
  const agents = new Map<string, FakeAgent>();
  const prompts: DeliveredPrompt[] = [];
  let promptOutcome: ViewerPromptOutcome = {
    ok: true,
    sessionId: "session-1",
  };
  const picks = new Map<string, Awaited<ReturnType<ArtifactPromptPair>>>();
  let channelPair: SessionPair | null | undefined = {
    harness: "claude-code",
    provider: "provider-1",
    model: "channel-model",
  };
  const settled: Record<string, string> = {};
  let automatic: { provider: string; model: string } | null = null;

  function fakeAgent(agentId: string): FakeAgent {
    let agent = agents.get(agentId);
    if (!agent) {
      agent = {
        awake: true,
        reachable: true,
        oldRuntime: false,
        app: null,
        received: [],
        sessions: [],
        listing: "answers",
        spendHold: null,
        state: "live",
      };
      agents.set(agentId, agent);
    }
    return agent;
  }

  const cluster = {
    ensureReady: (agentId: string) => {
      const agent = fakeAgent(agentId);
      if (!agent.reachable)
        return Promise.reject(new Error(`agent ${agentId} did not wake`));
      agent.awake = true;
      return Promise.resolve();
    },
    agentApi: {
      request: (agentId, input) => {
        const agent = fakeAgent(agentId);
        if (!agent.awake)
          return Promise.resolve({ ok: false, reason: "agent-unreachable" });
        return Promise.resolve(relay(agent, input));
      },
    } satisfies AgentApiClient,
  };

  function agent(agentId: string): AgentHandle {
    const state = fakeAgent(agentId);
    const handle: AgentHandle = {
      hibernate: () => ((state.awake = false), handle),
      failToWake: () => (
        (state.awake = false),
        (state.reachable = false),
        handle
      ),
      runOldRuntime: () => ((state.oldRuntime = true), handle),
      serve: (app) => ((state.app = app), handle),
      holdSessions: (...sessions) => (state.sessions.push(...sessions), handle),
      failToListSessions: () => ((state.listing = "fails"), handle),
      reachSpendLimit: () => ((state.spendHold = "limit"), handle),
      be: (agentState) => ((state.state = agentState), handle),
      isAwake: () => state.awake,
      received: () => [...state.received],
    };
    return handle;
  }

  function publish(options: PublishOptions = {}): string {
    const id = `artifact-${rows.length + 1}`;
    const now = new Date();
    rows.push({
      id,
      owner: options.owner ?? "alice",
      agentId: options.by === undefined ? "agent-a" : options.by,
      folderId: null,
      sourcePath: null,
      icon: null,
      description: null,
      title: "Dashboard",
      slug: `slug-${id}`,
      kind: options.kind ?? "html",
      contentType: "text/html",
      fileName: "dashboard.html",
      storageRef: `library/${id}/v1/dashboard.html`,
      sizeBytes: 10,
      version: 1,
      visibility: options.visibility ?? "private",
      interactive: options.interactive ?? true,
      agentRestricted: false,
      expiresAt: null,
      viewCount: 0,
      createdAt: now,
      updatedAt: now,
    });
    return id;
  }

  function publishVersion(artifactId: string): number {
    const row = rows.find((r) => r.id === artifactId);
    if (!row) throw new Error(`no artifact ${artifactId}`);
    row.version += 1;
    return row.version;
  }

  const conversations: PageConversationAgent = {
    spendHeld: (agentId) =>
      Promise.resolve(fakeAgent(agentId).spendHold !== null),
    pagePick: (_agentId, artifactId) =>
      Promise.resolve(picks.get(artifactId) ?? { pair: null }),
    channelPair: () => Promise.resolve(channelPair),
    settled: (_agentId, pair) => {
      const named =
        pair.model === null && automatic ? { ...pair, ...automatic } : pair;
      return Promise.resolve(
        Object.keys(settled).length > 0
          ? { ...named, settings: { ...named.settings, ...settled } }
          : named,
      );
    },
    sessions: (agentId) => {
      const agent = fakeAgent(agentId);
      return Promise.resolve(
        agent.listing === "fails"
          ? null
          : agent.sessions.map((s) => ({ ...s })),
      );
    },
  };

  interface Caller {
    as?: string;
    keyBoundTo?: readonly string[];
    email?: string;
    inAccountOf?: string;
  }

  const actorOf = (caller: Caller): Principal => ({
    kind: "user",
    id: caller.as ?? "alice",
    verifiedEmail: caller.email ?? null,
    operator: false,
  });

  function library(caller: Caller) {
    return createArtifactLibraryService({
      staticPages: createStaticPages({
        insideHosts: [],
        leaving: "/leaving",
        self: "",
      }),
      pageData: pageDataStub(),
      scanPage: scanPageScripts,
      repo: ownerScopedRepo(rows),
      artifacts: new Proxy({} as ArtifactService, {
        get: (_target, method: string) => () => unused(`artifacts.${method}`),
      }),
      owner: caller.inAccountOf ?? caller.as ?? "alice",
      surface: "ui",
      shareBaseUrl: "https://share.example.test",
      ensureReady: cluster.ensureReady,
      agentApi: cluster.agentApi,
      prompts: {
        deliver: (input) => {
          prompts.push(input);
          return Promise.resolve(promptOutcome);
        },
      },
      sealed: () => Promise.resolve(false),
      describeAgent: async () => null,
      agentResource: async () => null,
      isRestrictedAgent: async () => false,
      conversations,
      agentState: (agentId) => Promise.resolve(fakeAgent(agentId).state),
    });
  }

  function call(
    artifactId: string,
    request: ArtifactApiRequestInput,
    caller: Caller = {},
  ): Promise<ArtifactCallAgentApiResult> {
    return library(caller).callAgentApi(
      { artifactId, ...request },
      { agentIds: caller.keyBoundTo ?? "*", email: caller.email ?? null },
    );
  }

  function prompt(
    artifactId: string,
    text: string,
    caller: Caller = {},
    conversation?: string,
  ): Promise<ArtifactSendPromptResult> {
    return library(caller).sendPrompt(
      {
        artifactId,
        prompt: text,
        ...(conversation === undefined ? {} : { conversation }),
      },
      { agentIds: caller.keyBoundTo ?? "*" },
    );
  }

  function openConversation(
    artifactId: string,
    conversation: string,
    caller: Caller = {},
    version?: number,
  ): Promise<ArtifactOpenConversationResult> {
    return library(caller).openConversation(
      {
        artifactId,
        conversation: pageConversationNameSchema.parse(conversation),
        ...(version === undefined ? {} : { version }),
      },
      { agentIds: caller.keyBoundTo ?? "*", actor: actorOf(caller) },
    );
  }

  function listConversations(
    artifactId: string,
    caller: Caller = {},
    version?: number,
  ): Promise<ArtifactListConversationsResult> {
    return library(caller).listConversations(
      { artifactId, ...(version === undefined ? {} : { version }) },
      { agentIds: caller.keyBoundTo ?? "*", actor: actorOf(caller) },
    );
  }

  return {
    agent,
    publish,
    publishVersion,
    call,
    prompt,
    openConversation,
    listConversations,
    pickModel: (
      artifactId: string,
      choice: Awaited<ReturnType<ArtifactPromptPair>>,
    ) => picks.set(artifactId, choice),
    setChannelPair: (pair: SessionPair | null | undefined) => {
      channelPair = pair;
    },
    settleSettings: (settings: Record<string, string>) =>
      Object.assign(settled, settings),
    listModels: (model: { provider: string; model: string }) => {
      automatic = model;
    },
    prompts: () => [...prompts],
    refusePromptsWith: (
      reason: Extract<ViewerPromptOutcome, { ok: false }>["reason"],
    ) => {
      promptOutcome = { ok: false, reason };
    },
  };
}
