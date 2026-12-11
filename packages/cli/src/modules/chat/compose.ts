import { Command } from "commander";
import type { CompatService, ConfigService } from "../cli/index.js";
import type { TokenProvider } from "../auth/index.js";
import type { TrpcClient } from "../shared/trpc/trpc-client.js";
import type { AgentService } from "../agent/index.js";
import { startFailure } from "../agent/commands/wait-or-exit.js";
import { buildChatCommand } from "./commands/chat.js";
import { buildRunCommand, trackStdout } from "./commands/run.js";
import { buildSessionListCommand } from "./commands/session-list.js";
import { buildSessionCurrentCommand } from "./commands/session-current.js";
import { buildSessionShowCommand } from "./commands/session-show.js";
import { buildSessionRenameCommand } from "./commands/session-rename.js";
import { buildSessionSendCommand } from "./commands/session-send.js";
import { createAcpSessionClient } from "./infrastructure/acp-session-client.js";
import { createChatConsole } from "./infrastructure/chat-console.js";
import { bootstrapAgent, createChatService } from "./services/chat-service.js";
import { createRunService } from "./services/run-service.js";
import { createSessionShowService } from "./services/session-show-service.js";
import { createSessionsPort } from "./services/sessions-service.js";

/* UNIT_BOUNDARY_DESCRIPTION: the sessions port of one host: the Agent's chat socket, and the platform's own list of its sessions for a caller that socket refuses. */
export const sessionsPortBuilder =
  (buildTrpc: (host: string) => TrpcClient) => (host: string, token: string) =>
    createSessionsPort({
      acp: createAcpSessionClient({ host, token }),
      platform: {
        list: async (agentId, limit) =>
          (await buildTrpc(host).sessions.list.query({ agentId, limit }))
            .sessions,
      },
    });

export function composeChatModule({
  compatService,
  configService,
  tokenProvider,
  createAgentService,
  buildTrpc,
}: {
  compatService: CompatService;
  configService: ConfigService;
  tokenProvider: TokenProvider;
  createAgentService: (host: string) => AgentService;
  buildTrpc: (host: string) => TrpcClient;
}): { commands: ReadonlyArray<Command> } {
  const chatService = createChatService({
    compatService,
    configService,
    tokenProvider,
    createAgentService,
    createSessionsPort: sessionsPortBuilder(buildTrpc),
    openConsole: () => createChatConsole(process.stdin, process.stdout),
    whyNotStarted: (ctx) =>
      startFailure(createAgentService(ctx.host), ctx.agentId),
    isTty: Boolean(process.stdin.isTTY && process.stdout.isTTY),
  });

  const bootstrap = (agentRef: string, serverFlag?: string) =>
    bootstrapAgent(
      { compatService, configService, tokenProvider, createAgentService },
      agentRef,
      serverFlag,
    );

  const runService = createRunService({
    bootstrap,
    out: trackStdout,
    errOut: (line) => process.stderr.write(`${line}\n`),
    onInterrupt: (handler) => {
      process.once("SIGINT", handler);
      return () => process.removeListener("SIGINT", handler);
    },
    whyNotStarted: (ctx) =>
      startFailure(createAgentService(ctx.host), ctx.agentId),
  });

  const sessionParent = new Command("session").description(
    "Manage sessions for an Agent",
  );
  sessionParent.addCommand(
    buildSessionListCommand({ chatService, env: () => process.env }),
    { isDefault: true },
  );
  sessionParent.addCommand(
    buildSessionCurrentCommand({ env: () => process.env }),
  );
  sessionParent.addCommand(
    buildSessionShowCommand({
      sessionShowService: createSessionShowService({ bootstrap }),
      onInterrupt: (handler) => process.once("SIGINT", handler),
    }),
  );
  const trpcDeps = {
    compatService,
    configService,
    buildTrpc,
    createAgentService,
    env: () => process.env,
  };
  sessionParent.addCommand(buildSessionRenameCommand(trpcDeps));
  sessionParent.addCommand(buildSessionSendCommand(trpcDeps));

  return {
    commands: [
      buildChatCommand({ chatService }),
      buildRunCommand({ runService }),
      sessionParent,
    ],
  };
}
