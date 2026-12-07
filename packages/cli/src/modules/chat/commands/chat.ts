import { Command } from "commander";
import { SERVER_ENV_VAR } from "../../cli/index.js";
import {
  formatAuthRejection,
  type AuthRejectionOptions,
} from "../../shared/auth-message.js";
import type { ChatError, ChatService } from "../services/chat-service.js";
import type { TerminalStrategy } from "../services/sessions-service.js";
import type { ReconnectNotice } from "../infrastructure/terminal-bridge.js";
import {
  EXIT_AGENT_NOT_RESOLVED,
  EXIT_BELOW_FLOOR,
  EXIT_INVALID_INPUT,
  EXIT_RUNTIME_FAILURE,
  EXIT_SIGINT,
} from "../../shared/exit-codes.js";

export function buildChatCommand(deps: {
  chatService: ChatService;
  pause: () => Promise<boolean>;
}): Command {
  return new Command("chat")
    .description("Connect your terminal to an agent's interactive TUI")
    .argument("<agent>", "agent name or ID")
    .option("--server <url>", "override the configured server URL")
    .option("-c, --continue", "continue the most recent terminal session")
    .option("-r, --resume <session-id>", "resume a specific session by ID")
    .option("--reset", "kill existing PTY and start a fresh terminal")
    .option("--no-pause", "connect without waiting on the leave hint")
    .action(
      async (
        agentRef: string,
        opts: {
          server?: string;
          continue?: boolean;
          resume?: string;
          reset?: boolean;
          pause: boolean;
        },
      ) => {
        const strategy: TerminalStrategy = opts.resume
          ? { kind: "resume", sessionId: opts.resume }
          : opts.continue
            ? { kind: "continue" }
            : { kind: "new" };

        const result = await deps.chatService.run({
          agentRef,
          serverFlag: opts.server,
          strategy,
          reset: opts.reset,
          onAttach: async (sessionId) => {
            process.stderr.write(`${attachNotice(agentRef, sessionId)}\n`);
            if (opts.pause && !(await deps.pause())) process.exit(EXIT_SIGINT);
          },
          title: (sessionId) => attachTitle(agentRef, sessionId),
          reconnectNotice,
        });

        if (!result.ok) {
          printError(result.error, {
            serverOverride: opts.server !== undefined,
          });
          process.exit(exitCodeFor(result.error));
        }

        const bridge = result.value;
        const resume = resumeCommand(agentRef, bridge.sessionId);
        const status =
          bridge.kind === "exited"
            ? `\x1b[33mSession ended\x1b[0m \x1b[2mProcess exited with code ${bridge.code}\x1b[0m`
            : `\x1b[33mDisconnected\x1b[0m \x1b[2m${bridge.reason}\x1b[0m`;
        process.stderr.write(
          `\x1b[2J\x1b[H${status}\n\nResume this session with: ${resume}\n\x1b[2m${LEAVE_HINT}\x1b[0m\n`,
        );
        process.exit(bridge.kind === "exited" ? bridge.code : 1);
      },
    );
}

function resumeCommand(agentRef: string, sessionId: string): string {
  return `\x1b[32mdam chat ${agentRef} --resume ${sessionId}\x1b[0m`;
}

const LEAVE_HINT =
  "To leave, close this terminal — Ctrl+C goes to the agent and stops its work.";

export function attachNotice(agentRef: string, sessionId: string): string {
  return `\x1b[2m${LEAVE_HINT} Come back with:\x1b[0m ${resumeCommand(agentRef, sessionId)}`;
}

export function reconnectNotice({
  reason,
  attempt,
  delayMs,
}: ReconnectNotice): string {
  const seconds = Math.max(1, Math.round(delayMs / 1000));
  return `\x1b[33mReconnecting\x1b[0m \x1b[2m${reason}\x1b[0m\n\nAttempt ${attempt} in ${seconds} s, to the same session. Press Ctrl+C to stop.`;
}

export function attachTitle(agentRef: string, sessionId: string): string {
  return `${agentRef} · close the terminal to leave, Ctrl+C goes to the agent · back: dam chat ${agentRef} --resume ${sessionId}`;
}

export function exitCodeFor(e: ChatError): number {
  switch (e.kind) {
    case "below-floor":
      return EXIT_BELOW_FLOOR;
    case "not-found":
    case "ambiguous":
      return EXIT_AGENT_NOT_RESOLVED;
    case "not-a-tty":
    case "no-terminal-session":
    case "multiple-terminal-sessions":
    case "session-not-found":
    case "mode-switch-declined":
      return EXIT_INVALID_INPUT;
    default:
      return EXIT_RUNTIME_FAILURE;
  }
}

export function printError(
  e: ChatError,
  options: AuthRejectionOptions = {},
): void {
  const w = (msg: string) => process.stderr.write(`error: ${msg}\n`);
  switch (e.kind) {
    case "no-server":
      w(
        `no server configured; run "dam config set server <url>" or set ${SERVER_ENV_VAR}`,
      );
      return;
    case "malformed-config":
      w(e.reason);
      return;
    case "below-floor":
      w(
        `CLI ${e.localCli} is below the server's minimum required version ${e.serverMinClient}; upgrade and retry`,
      );
      return;
    case "not-found":
      w(
        e.via === "id"
          ? `no agent with id '${e.ref}'`
          : `no agent named '${e.ref}'`,
      );
      return;
    case "ambiguous":
      w(`multiple agents named '${e.ref}':`);
      for (const m of e.matches) process.stderr.write(`  ${m.id}\n`);
      process.stderr.write("specify by id instead\n");
      return;
    case "auth-required":
      process.stderr.write(
        formatAuthRejection(e.reason, { ...options, moved: e.moved === true }),
      );
      return;
    case "transport":
      w(`cannot reach server: ${e.reason}`);
      return;
    case "not-a-tty":
      w("dam chat requires an interactive terminal (TTY)");
      return;
    case "session-failed":
      w(`session error: ${e.reason}`);
      return;
    case "no-terminal-session":
      w("no terminal session to continue; start one with: dam chat <agent>");
      return;
    case "multiple-terminal-sessions":
      w("multiple terminal sessions found; specify one with --resume:");
      for (const id of e.sessionIds) process.stderr.write(`  ${id}\n`);
      return;
    case "session-not-found":
      w(`session '${e.sessionId}' not found`);
      return;
    case "mode-switch-declined":
      return;
  }
}
