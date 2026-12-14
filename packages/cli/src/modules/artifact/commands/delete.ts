import { Command } from "commander";
import { EXIT_SUCCESS } from "../../shared/exit-codes.js";
import { resolveActiveHost } from "../../shared/preflight.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import type { ArtifactCommandDeps } from "./shared.js";

export function buildDeleteCommand(deps: ArtifactCommandDeps): Command {
  return new Command("delete")
    .description(
      "Permanently delete an artifact: every version, its page data, and its share link",
    )
    .argument("<artifact-id>", "the artifact's id")
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .action(async (id: string, opts: { server?: string }) => {
      const host = await resolveActiveHost(deps, opts.server);
      const trpc = deps.buildTrpc(host);
      const result = await trpcCall(() =>
        trpc.artifactLibrary.delete.mutate({ id }),
      );
      exitOnServiceError(result, host);
      process.stdout.write(`Deleted ${id}.\n`);
      process.exit(EXIT_SUCCESS);
    });
}
