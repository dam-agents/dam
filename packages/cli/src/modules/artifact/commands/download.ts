import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Command } from "commander";
import { EXIT_RUNTIME_FAILURE, EXIT_SUCCESS } from "../../shared/exit-codes.js";
import { resolveActiveHost } from "../../shared/preflight.js";
import { writeWhole } from "../../shared/part-file.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import { sharedWithThisAgent } from "./shared-with-agent.js";
import { positiveInt, type ArtifactCommandDeps } from "./shared.js";

interface DownloadOptions {
  version?: number;
  output?: string;
  server?: string;
}

export function buildDownloadCommand(deps: ArtifactCommandDeps): Command {
  return new Command("download")
    .description(
      "Save an artifact's bytes, text or binary, any size, to a file in this machine",
    )
    .argument("<artifact-id>", "the artifact's id")
    .option(
      "--version <n>",
      "the version to download; the current one otherwise",
      positiveInt("--version"),
    )
    .option(
      "-o, --output <path>",
      "where to save it, or - for standard output; the artifact's file name in this folder otherwise",
    )
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .addHelpText(
      "after",
      "\nExamples:\n  dam artifact download 3f2a9c\n  dam artifact download 3f2a9c --version 2 -o old.html\n",
    )
    .action(async (id: string, opts: DownloadOptions) => {
      const host = await resolveActiveHost(deps, opts.server);
      const trpc = deps.buildTrpc(host);
      const wanted = {
        id,
        ...(opts.version ? { version: opts.version } : {}),
      };
      const shared = await sharedWithThisAgent(trpc, host, id);
      const ticket = await trpcCall(() =>
        shared
          ? trpc.sharedArtifacts.downloadUrl.query(wanted)
          : trpc.artifactLibrary.downloadUrl.query(wanted),
      );
      exitOnServiceError(ticket, host);
      let bytes: Readable;
      try {
        bytes = await deps.transfer.get(ticket.value.url);
      } catch (e) {
        return exitOnFailedDownload(id, e);
      }
      if (opts.output === "-") {
        try {
          await pipeline(bytes, process.stdout, { end: false });
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "EPIPE")
            return exitOnFailedDownload(id, e);
        }
        return writeStdoutAndExit("", EXIT_SUCCESS);
      }
      const path = opts.output ?? ticket.value.fileName;
      try {
        await writeWhole(path, async (openSink) => {
          await pipeline(bytes, openSink());
          return true;
        });
      } catch (e) {
        process.stderr.write(
          `error: cannot save ${id} to ${path}: ${(e as Error).message}\n`,
        );
        process.exit(EXIT_RUNTIME_FAILURE);
      }
      process.stdout.write(
        `Saved version ${String(ticket.value.version)} of ${id} to ${path} (${String(ticket.value.sizeBytes)} bytes).\n`,
      );
      process.exit(EXIT_SUCCESS);
    });
}

function exitOnFailedDownload(id: string, e: unknown): never {
  process.stderr.write(
    `error: downloading ${id} failed: ${(e as Error).message}\n`,
  );
  process.exit(EXIT_RUNTIME_FAILURE);
}
