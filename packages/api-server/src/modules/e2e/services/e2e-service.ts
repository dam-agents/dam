import {
  createTRPCClient,
  createWSClient,
  TRPCClientError,
  wsLink,
} from "@trpc/client";
import { TRPCError } from "@trpc/server";
import {
  E2E_CONTROL_CALL_TIMEOUT_MS,
  type E2eService,
  type SlackFireCommandInput,
  type SlackFireMentionInput,
  type SlackFireMessageInput,
  type SlackOutboundRecord,
} from "api-server-api";
import type { FakeSlackTokenRotation } from "../../channels/infrastructure/fake-slack-token-rotation.js";
import type { AppRouter as MockAppRouter } from "mock-agent-api";
import WS from "ws";
import { agentServiceAddress } from "../../agents/infrastructure/k8s.js";

const RUNTIME_ERROR_CODE = -32000;

export interface SlackInstallE2eControl {
  record(install: {
    teamId: string;
    teamName: string | null;
    enterpriseId: string | null;
    botToken: string;
    rotation: null;
    installedBy: string | null;
  }): Promise<string>;
  importHelmToken(teamId: string, token: string): Promise<void>;
  renewAll(): Promise<void>;
  resolveBotToken(teamId: string): Promise<string | null>;
  forgetBotToken(teamId: string): void;
  rotation: FakeSlackTokenRotation;
}

export interface SlackE2eControl {
  setChannels(
    channels: { id: string; name: string; botIsMember: boolean }[],
    teamId?: string,
  ): void;
  addChannelMember(channelId: string, userId: string, teamId?: string): void;
  fireMention(event: SlackFireMentionInput): Promise<void>;
  fireMessage(event: SlackFireMessageInput): Promise<void>;
  fireCommand(command: SlackFireCommandInput): Promise<string>;
  readOutbound(): SlackOutboundRecord[];
  resetOutbound(): void;
}

// UNIT_BOUNDARY_DESCRIPTION: the e2e control calls, each sent to the mock agent over its runtime's ACP socket. A call that ends in the runtime itself, as when the runtime shuts down or recycles its harness, is answered with JSON-RPC code -32000, which no tRPC error uses, and a message that says why. The api-server would redact that to "internal server error", so it goes out as a bad gateway with the runtime's words, and a spec can tell a runtime that went away from a failure of the call.
export function createE2eService(deps: {
  namespace: string;
  slack?: SlackE2eControl;
  slackInstalls?: SlackInstallE2eControl;
  linkSlackUser?: (
    slackUserId: string,
    keycloakSub: string,
    teamId: string,
  ) => Promise<void>;
}): E2eService {
  function requireInstalls(): SlackInstallE2eControl {
    if (!deps.slackInstalls) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "slack install control is not available on this deployment",
      });
    }
    return deps.slackInstalls;
  }

  function requireSlack(): SlackE2eControl {
    if (!deps.slack) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "slack e2e control is not available on this deployment",
      });
    }
    return deps.slack;
  }

  async function withClient<T>(
    agentId: string,
    fn: (
      client: ReturnType<typeof createTRPCClient<MockAppRouter>>,
    ) => Promise<T>,
  ): Promise<T> {
    const url = `ws://${agentServiceAddress(agentId, deps.namespace)}/api/acp`;
    const wsClient = createWSClient({
      url,
      WebSocket: WS as unknown as typeof WebSocket,
      lazy: { enabled: false, closeMs: 0 },
    });
    const client = createTRPCClient<MockAppRouter>({
      links: [wsLink({ client: wsClient })],
    });
    const timeout = AbortSignal.timeout(E2E_CONTROL_CALL_TIMEOUT_MS);
    try {
      return await Promise.race([
        fn(client).catch((err: unknown) => {
          if (
            err instanceof TRPCClientError &&
            err.shape?.code === RUNTIME_ERROR_CODE
          )
            throw new TRPCError({
              code: "BAD_GATEWAY",
              message: `agent ${agentId}'s runtime ended the control call: ${err.message}`,
              cause: err,
            });
          throw err;
        }),
        new Promise<never>((_, reject) =>
          timeout.addEventListener("abort", () =>
            reject(
              new TRPCError({
                code: "TIMEOUT",
                message: `agent ${agentId} did not answer the control call`,
              }),
            ),
          ),
        ),
      ]);
    } finally {
      wsClient.close();
    }
  }

  return {
    setScript: (agentId, input) =>
      withClient(agentId, (c) => c.scriptedMock.setScript.mutate(input)),
    getReceivedPrompts: (agentId) =>
      withClient(agentId, (c) => c.scriptedMock.getReceivedPrompts.query()),
    getEnv: (agentId, name) =>
      withClient(agentId, (c) => c.scriptedMock.getEnv.query({ name })),
    performFetch: (agentId, input) =>
      withClient(agentId, (c) => c.scriptedMock.performFetch.mutate(input)),
    spawnInvocation: (agentId, input) =>
      withClient(agentId, (c) => c.scriptedMock.spawnInvocation.mutate(input)),
    slackFireMention: async (input) => {
      await requireSlack().fireMention(input);
      return { ok: true };
    },
    slackFireMessage: async (input) => {
      await requireSlack().fireMessage(input);
      return { ok: true };
    },
    slackFireCommand: async (input) => {
      const ack = await requireSlack().fireCommand(input);
      return { ack };
    },
    slackReadOutbound: async () => ({
      records: requireSlack().readOutbound(),
    }),
    slackResetOutbound: async () => {
      requireSlack().resetOutbound();
      return { ok: true };
    },
    slackConnectWorkspace: async (input) => {
      const slack = requireSlack();
      const installs = requireInstalls();
      installs.rotation.registerLongLived(input.botToken, input.teamId);
      const secretPath = await installs.record({
        teamId: input.teamId,
        teamName: input.teamName ?? null,
        enterpriseId: null,
        botToken: input.botToken,
        rotation: null,
        installedBy: null,
      });
      slack.setChannels(input.channels, input.teamId);
      return { ok: true, secretPath };
    },
    slackSetChannels: async (input) => {
      requireSlack().setChannels(input.channels);
      return { ok: true };
    },
    slackAddMember: async (keycloakSub, input) => {
      const slack = requireSlack();
      const teamId = input.teamId ?? "";
      if (input.linkToCaller) {
        if (!deps.linkSlackUser)
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message:
              "slack identity linking is not available on this deployment",
          });
        await deps.linkSlackUser(input.slackUserId, keycloakSub, teamId);
      }
      slack.addChannelMember(input.channelId, input.slackUserId, teamId);
      return { ok: true };
    },
    slackEnableTokenRotation: async () => {
      requireInstalls().rotation.enableRotation();
      return { ok: true };
    },
    slackImportHelmToken: async (input) => {
      const installs = requireInstalls();
      installs.rotation.registerLongLived(input.botToken, input.teamId);
      await installs.importHelmToken(input.teamId, input.botToken);
      return { ok: true };
    },
    slackRenewTokens: async (input) => {
      const installs = requireInstalls();
      installs.rotation.advance(input.advanceSeconds * 1000);
      await installs.renewAll();
      return { ok: true };
    },
    slackTokenState: async (input) => {
      const installs = requireInstalls();
      installs.forgetBotToken(input.teamId);
      const token = await installs.resolveBotToken(input.teamId);
      return {
        token,
        live: token !== null && installs.rotation.isLive(token),
      };
    },
  };
}
