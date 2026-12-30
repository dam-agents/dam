import { Command } from "commander";
import type { AgentService } from "../../agent/index.js";
import { resolveAgentOrExit } from "../../agent/commands/errors.js";
import {
  callingSession,
  NO_CALLING_SESSION,
} from "../../shared/calling-session.js";
import { EXIT_INVALID_INPUT, EXIT_SUCCESS } from "../../shared/exit-codes.js";
import {
  resolveActiveHost,
  type TrpcCommandDeps,
} from "../../shared/preflight.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import { printable } from "../../shared/printable.js";

/* UNIT_BOUNDARY_DESCRIPTION: `dam session rename` sets or clears the title a person sees for one of an Agent's sessions. Without a session id it renames the Session the command runs in, read from the variables its harness sets; the id only says which session, and the server decides whether the caller may rename it. */
export function buildSessionRenameCommand(
  deps: TrpcCommandDeps & {
    createAgentService: (host: string) => AgentService;
    env: () => NodeJS.ProcessEnv;
  },
): Command {
  return new Command("rename")
    .description("Set or clear the title of one of an Agent's sessions")
    .argument("<agent>", "Agent Ref — name or 'agent-…' ID")
    .argument(
      "[session-id]",
      "the session to rename (default: the Session this command runs in)",
    )
    .option("--title <title>", "the new title, at most 200 characters")
    .option("--clear", "drop the title set earlier and show the derived one")
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit { sessionId, title } as JSON")
    .addHelpText(
      "after",
      "\nExamples:\n" +
        "  dam session rename my-agent --title 'Nightly report'\n" +
        "  dam session rename my-agent 0b9c… --clear\n",
    )
    .action(
      async (
        ref: string,
        sessionArg: string | undefined,
        opts: {
          title?: string;
          clear?: boolean;
          server?: string;
          json?: boolean;
        },
      ) => {
        if ((opts.title === undefined) === (opts.clear !== true)) {
          process.stderr.write(
            "error: pass exactly one of --title <title> and --clear\n",
          );
          process.exit(EXIT_INVALID_INPUT);
        }
        const sessionId = sessionArg ?? callingSession(deps.env())?.sessionId;
        if (sessionId === undefined) {
          process.stderr.write(
            `error: name the session, or ${NO_CALLING_SESSION}\n`,
          );
          process.exit(EXIT_INVALID_INPUT);
        }

        const host = await resolveActiveHost(deps, opts.server);
        const agent = await resolveAgentOrExit(
          deps.createAgentService(host),
          ref,
          host,
        );
        const result = await trpcCall(() =>
          deps.buildTrpc(host).sessions.rename.mutate({
            agentId: agent.id,
            sessionId,
            title: opts.clear ? null : (opts.title ?? null),
          }),
        );
        exitOnServiceError(result, host);

        process.stdout.write(
          opts.json
            ? `${JSON.stringify(result.value)}\n`
            : result.value.title === null
              ? `✓ Cleared the title of session ${sessionId}.\n`
              : `✓ Renamed session ${sessionId} to "${printable(result.value.title)}".\n`,
        );
        process.exit(EXIT_SUCCESS);
      },
    );
}
