import { Command } from "commander";
import { describeResolveError } from "../../agent/commands/errors.js";
import type { AuthRejectionOptions } from "../../shared/auth-message.js";
import { describePreflightError } from "../../shared/preflight.js";
import type { ErrorDescription } from "../../shared/trpc/print.js";
import type { ChatError, ChatService } from "../services/chat-service.js";
import type { TerminalStrategy } from "../services/sessions-service.js";
import type { ReconnectNotice } from "../infrastructure/terminal-bridge.js";
import {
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
          const { stderr, exitCode } = describeChatError(result.error, {
            serverOverride: opts.server !== undefined,
          });
          if (stderr) process.stderr.write(stderr);
          process.exit(exitCode);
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

export function describeChatError(
  e: ChatError,
  options: AuthRejectionOptions = {},
): ErrorDescription {
  switch (e.kind) {
    case "missing-config":
    case "malformed-config":
    case "probe-error":
    case "below-floor":
      return describePreflightError(e);
    case "not-found":
    case "ambiguous":
    case "auth-required":
      return describeResolveError(e, undefined, options);
    case "transport":
      return {
        stderr: `error: cannot reach server: ${e.reason}\n`,
        exitCode: EXIT_RUNTIME_FAILURE,
      };
    case "not-a-tty":
      return {
        stderr: "error: dam chat requires an interactive terminal (TTY)\n",
        exitCode: EXIT_INVALID_INPUT,
      };
    case "session-failed":
      return {
        stderr: `error: session error: ${e.reason}\n`,
        exitCode: EXIT_RUNTIME_FAILURE,
      };
    case "no-terminal-session":
      return {
        stderr:
          "error: no terminal session to continue; start one with: dam chat <agent>\n",
        exitCode: EXIT_INVALID_INPUT,
      };
    case "multiple-terminal-sessions":
      return {
        stderr:
          "error: multiple terminal sessions found; specify one with --resume:\n" +
          e.sessionIds.map((id) => `  ${id}\n`).join(""),
        exitCode: EXIT_INVALID_INPUT,
      };
    case "session-not-found":
      return {
        stderr: `error: session '${e.sessionId}' not found\n`,
        exitCode: EXIT_INVALID_INPUT,
      };
    case "mode-switch-declined":
      return { stderr: "", exitCode: EXIT_INVALID_INPUT };
  }
}
