import { Command } from "commander";
import type { AgentService } from "../../agent/index.js";
import { resolveAgentOrExit } from "../../agent/commands/errors.js";
import { callingSession } from "../../shared/calling-session.js";
import { EXIT_SUCCESS } from "../../shared/exit-codes.js";
import {
  resolveActiveHost,
  type TrpcCommandDeps,
} from "../../shared/preflight.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";

/* UNIT_BOUNDARY_DESCRIPTION: `dam session send` queues a message from the Session the command runs in into another chat session of the same Agent. The sending Session is read from the variables its harness sets, or `--from`; it only says where a failed delivery is reported, and the server sends a message only for the Agent itself, into its own sessions. */
export function buildSessionSendCommand(
  deps: TrpcCommandDeps & {
    createAgentService: (host: string) => AgentService;
    env: () => NodeJS.ProcessEnv;
  },
): Command {
  return new Command("send")
    .description(
      "Send a message from this Session into another chat session of the same Agent",
    )
    .argument("<agent>", "Agent Ref — the Agent itself, name or 'agent-…' ID")
    .argument("<session-id>", "the receiving session, from `dam session list`")
    .argument("<message>", "the message, written for that session to act on")
    .option(
      "--from <session-id>",
      "the sending session (default: the Session this command runs in)",
    )
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit what the server queued as JSON")
    .addHelpText(
      "after",
      "\nA running session takes the message at its next steer point; an idle one starts a turn with it.\n" +
        "The answer stays in that session. A message that is not delivered within an hour comes back to the sending session as a notice.\n" +
        "\nExample:\n" +
        `  dam session send "$PLATFORM_AGENT_ID" 0b9c… "The plan changed: stop after the tests."\n`,
    )
    .action(
      async (
        ref: string,
        sessionId: string,
        message: string,
        opts: { from?: string; server?: string; json?: boolean },
      ) => {
        const from = opts.from ?? callingSession(deps.env())?.sessionId;
        const host = await resolveActiveHost(deps, opts.server);
        const agent = await resolveAgentOrExit(
          deps.createAgentService(host),
          ref,
          host,
        );
        const result = await trpcCall(() =>
          deps.buildTrpc(host).sessions.sendMessage.mutate({
            agentId: agent.id,
            sessionId,
            text: message,
            ...(from !== undefined && { fromSessionId: from }),
          }),
        );
        exitOnServiceError(result, host);

        const queued = result.value;
        if (opts.json) {
          process.stdout.write(`${JSON.stringify(queued)}\n`);
        } else {
          process.stdout.write(
            `✓ Queued for session ${sessionId}: it ${queued.delivery}.\n`,
          );
          if (queued.failures)
            process.stderr.write(`note: ${queued.failures}\n`);
        }
        process.exit(EXIT_SUCCESS);
      },
    );
}
