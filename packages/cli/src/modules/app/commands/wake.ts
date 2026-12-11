import { Command } from "commander";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import { EXIT_SUCCESS } from "../../shared/exit-codes.js";
import { resolveActiveHost } from "../../shared/preflight.js";
import {
  appByNameOrExit,
  owningAgentIdOrExit,
  type AppCommandDeps,
} from "./targets.js";

export function buildWakeCommand(deps: AppCommandDeps): Command {
  return new Command("wake")
    .description(
      "Wake a sleeping App; `ssh app-<name>` wakes it too before it enters",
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
    .option("--json", "emit { woke, name } as JSON")
    .addHelpText("after", "\nExamples:\n  dam app wake pr-42\n")
    .action(
      async (
        name: string,
        opts: { agent?: string; server?: string; json?: boolean },
      ) => {
        const host = await resolveActiveHost(deps, opts.server);
        const owningAgentId = await owningAgentIdOrExit(deps, host, opts.agent);
        const app = await appByNameOrExit(deps, host, owningAgentId, name);
        const result = await trpcCall(() =>
          deps.buildTrpc(host).apps.wake.mutate({ id: app.id }),
        );
        exitOnServiceError(result, host);
        process.stdout.write(
          opts.json
            ? `${JSON.stringify({ woke: true, name })}\n`
            : `✓ Waking App ${name}.\n`,
        );
        process.exit(EXIT_SUCCESS);
      },
    );
}
