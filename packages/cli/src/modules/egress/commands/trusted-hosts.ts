import { Command } from "commander";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import { EXIT_SUCCESS } from "../../shared/exit-codes.js";
import {
  resolveActiveHost,
  type TrpcCommandDeps,
} from "../../shared/preflight.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";

export function buildTrustedHostsCommand(deps: TrpcCommandDeps): Command {
  return new Command("trusted-hosts")
    .description("List the platform-wide hosts seeded by the `trusted` preset")
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit raw JSON instead of one host per line")
    .addHelpText(
      "after",
      "\nExamples:\n  dam network trusted-hosts\n  dam network trusted-hosts --json\n",
    )
    .action(async (opts: { server?: string; json?: boolean }) => {
      const host = await resolveActiveHost(deps, opts.server);

      const result = await trpcCall(() =>
        deps.buildTrpc(host).egressRules.trustedHosts.query(),
      );
      exitOnServiceError(result, host);

      const out = opts.json
        ? `${JSON.stringify(result.value)}\n`
        : result.value.length > 0
          ? `${result.value.join("\n")}\n`
          : "";
      return writeStdoutAndExit(out, EXIT_SUCCESS);
    });
}
