import { Command } from "commander";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import { EXIT_INVALID_INPUT, EXIT_SUCCESS } from "../../shared/exit-codes.js";
import { resolveActiveHost } from "../../shared/preflight.js";
import { confirm, exitCancelled } from "../../shared/prompt.js";
import {
  appByNameOrExit,
  owningAgentIdOrExit,
  type AppCommandDeps,
} from "./targets.js";

export function buildDeleteCommand(deps: AppCommandDeps): Command {
  return new Command("delete")
    .description(
      "Delete an App: its machine and disk go, and its addresses stop answering",
    )
    .argument("<name>", "the App's name")
    .option(
      "--agent <agent>",
      "the agent that owns it, by name or id; the agent this runs in otherwise",
    )
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("-y, --yes", "skip the confirmation prompt")
    .option("--json", "emit { deleted, name } as JSON")
    .addHelpText(
      "after",
      "\nExamples:\n  dam app delete pr-42\n  dam app delete pr-42 --yes\n",
    )
    .action(
      async (
        name: string,
        opts: {
          agent?: string;
          server?: string;
          yes?: boolean;
          json?: boolean;
        },
      ) => {
        const host = await resolveActiveHost(deps, opts.server);
        const owningAgentId = await owningAgentIdOrExit(deps, host, opts.agent);
        const app = await appByNameOrExit(deps, host, owningAgentId, name);

        if (!opts.yes) {
          if (!process.stdin.isTTY) {
            process.stderr.write(
              "error: refusing to delete without --yes on non-interactive stdin\n",
            );
            process.exit(EXIT_INVALID_INPUT);
          }
          if (!(await confirm(`Delete App ${name}? Its machine and disk go.`)))
            exitCancelled(opts);
        }

        const result = await trpcCall(() =>
          deps.buildTrpc(host).apps.delete.mutate({ id: app.id }),
        );
        exitOnServiceError(result, host);
        process.stdout.write(
          opts.json
            ? `${JSON.stringify({ deleted: true, name })}\n`
            : `✓ Deleted App ${name}.\n`,
        );
        process.exit(EXIT_SUCCESS);
      },
    );
}
