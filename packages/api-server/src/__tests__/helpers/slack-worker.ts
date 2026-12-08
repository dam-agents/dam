import type { AgentsService } from "api-server-api";
import type { ContentBlock } from "@agentclientprotocol/sdk";
import { createMemoryTtlStore } from "../../core/ttl-store.js";
import type { DomainEvent } from "../../events.js";
import {
  createSlackWorker,
  type SlackDmBridgePort,
  type SlackDmPairingPort,
  type SlackOAuthPending,
  type SlackWorkerDeps,
} from "../../modules/channels/infrastructure/slack.js";
import {
  createFakeSlackGateway,
  type FakeSlackChannel,
} from "../../modules/channels/infrastructure/fake-slack-gateway.js";
import type { AcpClient, AcpSessionInfo } from "../../core/acp-client.js";
import type { TtlStore } from "../../core/ttl-store.js";
import type { SlackOwnedThreads } from "../../modules/channels/infrastructure/slack-owned-threads-repository.js";
import type { SlackUntaggedReplyNotes } from "../../modules/channels/infrastructure/slack-untagged-reply-notes-repository.js";
import type { AgentWorkspaceFilesFactory } from "../../modules/channels/infrastructure/agent-workspace-files.js";
import type { ChannelPair } from "../../modules/channels/infrastructure/channel-profile.js";
import { stubTurnAttendance } from "./turn-attendance.js";
import { stubWorkspaceFiles } from "./workspace-files.js";
import { noArtifacts } from "./artifact-links.js";

export const SLACK_HARNESS_OWNER = "kc|owner-1";

/**
 * UNIT_BOUNDARY_DESCRIPTION: One bound Slack agent wired to the fake gateway,
 * capturing the prompts the relay sends. Specs share it so the stub deps for
 * createSlackWorker are spelled out in one place.
 */
export function slackWorkerHarness(
  opts: {
    boundChannelId?: string;
    agentNames?: Record<string, string>;
    ownedAgents?: { id: string; name: string }[];
    channels?: FakeSlackChannel[];
    ambient?: boolean;
    history?: boolean;
    otherBound?: string[];
    linkedSub?: string;
    linkedSlackUsers?: string[];
    linkSource?: "oauth" | "email";
    linkTeamId?: string | null;
    sessions?: AcpSessionInfo[];
    settleMs?: number;
    makeAcp?: (base: AcpClient, agentId: string) => AcpClient;
    workspaceFiles?: AgentWorkspaceFilesFactory;
    channelPair?: ChannelPair;
    dmBridges?: SlackDmBridgePort;
    dmPairing?: SlackDmPairingPort;
    slackOwnerIn?: (
      teamId: string,
      slackUserId: string,
    ) => Promise<string | null>;
    ownedAgentNames?: (
      ownerSub: string,
    ) => Promise<{ id: string; name: string }[]>;
    pendingOAuthFlows?: TtlStore<SlackOAuthPending>;
    ownedThreads?: SlackOwnedThreads;
    untaggedReplyNotes?: SlackUntaggedReplyNotes;
    untaggedNoteQuietMs?: number;
    ensureReady?: () => Promise<void>;
    reportSession?: boolean;
    connected?: () => boolean;
    unbindSlackChannel?: (agentId: string, channelId: string) => Promise<void>;
    deps?: Partial<SlackWorkerDeps>;
  } = {},
) {
  const boundChannelId = opts.boundChannelId ?? "C1";
  const history = { on: opts.history ?? false };
  const historyCalls: Array<{
    agentId: string;
    channelId: string;
    history: boolean;
  }> = [];
  const agentNames = opts.agentNames ?? { "agent-1": "Helper" };
  const gw = createFakeSlackGateway();
  if (opts.channels) gw.setChannels(opts.channels);
  const events: DomainEvent[] = [];
  const prompts: Array<string | ContentBlock[]> = [];
  const created: AcpSessionInfo[] = [];
  const createdByAgent = new Map<string, AcpSessionInfo[]>();
  const makeBaseAcp = (agentId: string): AcpClient => {
    let agentCreated = createdByAgent.get(agentId);
    if (!agentCreated) {
      agentCreated = [];
      createdByAgent.set(agentId, agentCreated);
    }
    return {
      steer: async () => "unsupported" as const,
      listSessions: async () => [...agentCreated, ...(opts.sessions ?? [])],
      sendPrompt: async (prompt, sendOpts) => {
        prompts.push(prompt);
        /* TEST_SCENARIO: a runtime reports the turn's session and prompt as it
         * starts one, which is what lets a later message steer it and what a
         * recovery nudge is watched against. */
        if (opts.reportSession) {
          const session =
            "sessionId" in sendOpts && sendOpts.sessionId
              ? String(sendOpts.sessionId)
              : `s-${agentCreated.length + 1}`;
          sendOpts.onSession?.(session, `p-${prompts.length}`);
        }
        if ("platformMeta" in sendOpts && sendOpts.platformMeta) {
          const info = {
            sessionId: `s-${agentCreated.length + 1}`,
            platform: sendOpts.platformMeta,
          } as AcpSessionInfo;
          agentCreated.push(info);
          created.push(info);
        }
        return "the answer";
      },
      triggerSession: () => Promise.reject(new Error("unused")),
      turnStatus: async () => "unknown" as const,
    };
  };
  const agents = {
    ensureReady: opts.ensureReady ?? (async () => {}),
    get: async (id: string) =>
      agentNames[id]
        ? { id, name: agentNames[id], spec: { whispersOff: false } }
        : null,
  } as unknown as AgentsService;

  const worker = createSlackWorker({
    makeAcpClient: (agentId) => {
      const base = makeBaseAcp(agentId);
      return opts.makeAcp ? opts.makeAcp(base, agentId) : base;
    },
    ...(opts.channelPair ? { channelPair: opts.channelPair } : {}),
    createGateway: () => gw,
    agents: () => agents,
    identityLinks: {
      resolve: async () => opts.linkedSub ?? null,
      resolveLink: async () =>
        opts.linkedSub
          ? {
              keycloakSub: opts.linkedSub,
              source: opts.linkSource ?? "oauth",
              teamId: opts.linkTeamId ?? null,
            }
          : null,
      externalUsersOf: async () => opts.linkedSlackUsers ?? [],
      externalLinksOf: async () =>
        (opts.linkedSlackUsers ?? []).map((externalUserId) => ({
          externalUserId,
          teamId: opts.linkTeamId ?? null,
          source: opts.linkSource ?? "oauth",
        })),
    } as never,
    oauthConfig: {
      keycloakExternalUrl: "http://kc",
      keycloakUrl: "http://kc",
      keycloakRealm: "platform",
      keycloakClientId: "c",
      callbackUrl: "http://ui/api/slack/oauth/callback",
    },
    pendingOAuthFlows: opts.pendingOAuthFlows ?? createMemoryTtlStore(600_000),
    getInstanceOwner: async () => SLACK_HARNESS_OWNER,
    ownerDisplayName: async () => null,
    channelRegistry: {
      resolveSlackBindings: async () =>
        opts.connected?.() === false
          ? []
          : [
              {
                instanceName: "agent-1",
                owner: SLACK_HARNESS_OWNER,
                teamId: "",
                ambient: opts.ambient ?? false,
                history: history.on,
                isDefault: true,
              },
            ],
      resolveSlackChannelsByInstance: async () => [
        {
          id: boundChannelId,
          teamId: "",
          ...(history.on ? { history: true as const } : {}),
        },
        ...(opts.otherBound ?? []).map((id) => ({ id, teamId: "" })),
      ],
    } as never,
    unbindSlackChannel: opts.unbindSlackChannel ?? (async () => {}),
    ...(opts.dmBridges ? { dmBridges: opts.dmBridges } : {}),
    ...(opts.dmPairing ? { dmPairing: opts.dmPairing } : {}),
    slackOwnerIn: opts.slackOwnerIn ?? (async () => opts.linkedSub ?? null),
    ownedAgentNames:
      opts.ownedAgentNames ?? (async () => opts.ownedAgents ?? []),
    setSlackChannelAmbient: async () => {},
    setSlackChannelHistory: async (agentId, channelId, on) => {
      historyCalls.push({ agentId, channelId, history: on });
      history.on = on;
    },
    agentsFor: () => ({}) as never,
    ignoredApps: {
      list: async () => [],
      ignore: async () => true,
      unignore: async () => true,
    },
    setSlackDefault: async () => true,
    brand: { name: "DAM", short: "dam" },
    isTermsAccepted: async () => true,
    uiBaseUrl: "http://ui",
    linkArtifacts: noArtifacts,
    slackEmailPairingWorkspaces: [],
    attendance: stubTurnAttendance(),
    workspaceFiles: opts.workspaceFiles ?? stubWorkspaceFiles(),
    listWorkspaces: async () => [],
    emit: (event) => events.push(event),
    settleMs: opts.settleMs ?? 0,
    ...(opts.ownedThreads ? { ownedThreads: opts.ownedThreads } : {}),
    ...(opts.untaggedReplyNotes
      ? { untaggedReplyNotes: opts.untaggedReplyNotes }
      : {}),
    ...(opts.untaggedNoteQuietMs !== undefined
      ? { untaggedNoteQuietMs: opts.untaggedNoteQuietMs }
      : {}),
    ...opts.deps,
  });

  async function settled(done: () => boolean): Promise<boolean> {
    for (let i = 0; i < 200 && !done(); i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    return done();
  }

  return {
    gw,
    prompts,
    created,
    events,
    worker,
    settled,
    history,
    historyCalls,
  };
}
