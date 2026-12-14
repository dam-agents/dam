import { Command } from "commander";
import { describeResolveError } from "../../agent/commands/errors.js";
import type { AuthRejectionOptions } from "../../shared/auth-message.js";
import { describePreflightError } from "../../shared/preflight.js";
import type { ErrorDescription } from "../../shared/trpc/print.js";
import type { ChatError, ChatService } from "../services/chat-service.js";
import type { ChatStrategy } from "../services/sessions-service.js";
import { choicesOrInvalid } from "./run.js";
import { dim, resumeLine } from "../domain/chat-lines.js";
import {
  EXIT_AGENT_NOT_REACHABLE,
  EXIT_INVALID_INPUT,
  EXIT_RUNTIME_FAILURE,
} from "../../shared/exit-codes.js";

export function buildChatCommand(deps: { chatService: ChatService }): Command {
  return new Command("chat")
    .description("Chat with an agent from your terminal")
    .argument("<agent>", "agent name or ID")
    .option("--server <url>", "override the configured server URL")
    .option("-c, --continue", "continue your most recent chat")
    .option("-r, --resume <session-id>", "resume a specific session by ID")
    .option(
      "--harness <name>",
      "harness a new chat runs on, one the agent carries (default: the agent's default)",
    )
    .option(
      "--model <model>",
      "model a new chat runs on, as <provider>/<model id> (default: the agent's default; see `dam agent models`)",
    )
    .option(
      "--setting <id=value>",
      "a per-session setting of the harness for a new chat, e.g. effort=high (repeatable)",
      (v: string, acc: string[]) => [...acc, v],
      [] as string[],
    )
    .action(
      async (
        agentRef: string,
        opts: {
          server?: string;
          continue?: boolean;
          resume?: string;
          harness?: string;
          model?: string;
          setting: string[];
        },
      ) => {
        const strategy: ChatStrategy = opts.resume
          ? { kind: "resume", sessionId: opts.resume }
          : opts.continue
            ? { kind: "continue" }
            : { kind: "new" };
        const choices = choicesOrInvalid(opts);
        if (!choices.ok) {
          process.stderr.write(`error: ${choices.error}\n`);
          process.exit(EXIT_INVALID_INPUT);
        }
        if (choices.value !== undefined && strategy.kind !== "new") {
          process.stderr.write(
            "error: --harness, --model and --setting choose for a new chat; a continued or resumed chat keeps its own\n",
          );
          process.exit(EXIT_INVALID_INPUT);
        }

        const result = await deps.chatService.run({
          agentRef,
          serverFlag: opts.server,
          strategy,
          ...(choices.value && { choices: choices.value }),
        });

        if (!result.ok) {
          const { stderr, exitCode } = describeChatError(result.error, {
            serverOverride: opts.server !== undefined,
          });
          if (stderr) process.stderr.write(stderr);
          process.exit(exitCode);
        }

        const end = result.value;
        if (end.disconnected !== null)
          process.stderr.write(
            `\x1b[33mDisconnected\x1b[0m ${dim(end.disconnected)}\n`,
          );
        if (end.turnRunning)
          process.stderr.write(
            `${dim("The running turn goes on in the agent.")}\n`,
          );
        if (end.unanswered > 0)
          process.stderr.write(
            `${dim(`It waits for ${end.unanswered === 1 ? "an answer" : `${end.unanswered} answers`}; see dam approval list`)}\n`,
          );
        if (end.sessionId !== null)
          process.stderr.write(`${resumeLine(agentRef, end.sessionId)}\n`);
        process.exit(end.disconnected === null ? 0 : EXIT_RUNTIME_FAILURE);
      },
    );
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
        stderr:
          "error: dam chat requires an interactive terminal (TTY); use dam run for scripts\n",
        exitCode: EXIT_INVALID_INPUT,
      };
    case "agent-unreachable":
      return {
        stderr:
          e.why === null
            ? "error: could not connect to the agent\n"
            : `error: the agent could not start: ${e.why}\n`,
        exitCode: EXIT_AGENT_NOT_REACHABLE,
      };
    case "session-failed":
      return {
        stderr: `error: session error: ${e.reason}\n`,
        exitCode: EXIT_RUNTIME_FAILURE,
      };
    case "no-chat-session":
      return {
        stderr:
          "error: no chat to continue; start one with: dam chat <agent>\n",
        exitCode: EXIT_INVALID_INPUT,
      };
  }
}
