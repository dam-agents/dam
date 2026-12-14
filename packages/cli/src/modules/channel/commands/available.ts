import { Command } from "commander";
import { ChannelType } from "api-server-api";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import { EXIT_SUCCESS } from "../../shared/exit-codes.js";
import {
  resolveActiveHost,
  type TrpcCommandDeps,
} from "../../shared/preflight.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";

const PROVIDER_ORDER: readonly ChannelType[] = [
  ChannelType.Slack,
  ChannelType.Telegram,
];

export function buildAvailableCommand(deps: TrpcCommandDeps): Command {
  return new Command("available")
    .description(
      "List the messenger providers the operator enabled on this host",
    )
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit the raw { slack?, telegram? } object as JSON")
    .addHelpText(
      "after",
      "\nExamples:\n" +
        "  dam channel available\n" +
        "  dam channel available --json\n",
    )
    .action(async (opts: { server?: string; json?: boolean }) => {
      const host = await resolveActiveHost(deps, opts.server);

      const res = await trpcCall(() =>
        deps.buildTrpc(host).channels.available.query(),
      );
      exitOnServiceError(res, host);

      if (opts.json) {
        return writeStdoutAndExit(
          `${JSON.stringify(res.value)}\n`,
          EXIT_SUCCESS,
        );
      }

      const enabled = PROVIDER_ORDER.filter((p) => res.value[p]);
      if (enabled.length === 0) {
        process.stderr.write("No messenger channels enabled on this host.\n");
        process.exit(EXIT_SUCCESS);
      }
      const lines = enabled.map((p) => `${p.padEnd(10)}enabled`).join("\n");
      return writeStdoutAndExit(`${lines}\n`, EXIT_SUCCESS);
    });
}
