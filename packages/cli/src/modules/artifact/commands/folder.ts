import { Command } from "commander";
import type { ArtifactFolder } from "api-server-api";
import { EXIT_SUCCESS } from "../../shared/exit-codes.js";
import { resolveActiveHost } from "../../shared/preflight.js";
import { renderTable } from "../../shared/render-table.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import type { TrpcCommandDeps } from "../../shared/preflight.js";

const SERVER = [
  "--server <url>",
  "override the configured server URL for this call",
] as const;

const OWNERS =
  "\nFolders are the owner's: a person signed in with `dam login` manages them, and an agent's own key is refused.\n";

function line(folder: ArtifactFolder): string {
  return `${folder.id}   ${folder.name}   (${String(folder.artifactCount)} artifacts)\n`;
}

function buildListCommand(deps: TrpcCommandDeps): Command {
  return new Command("list")
    .description(
      "List your artifact folders, each with how many artifacts it holds",
    )
    .option(...SERVER)
    .option("--json", "emit the folders as JSON")
    .addHelpText("after", OWNERS)
    .action(async (opts: { server?: string; json?: boolean }) => {
      const host = await resolveActiveHost(deps, opts.server);
      const result = await trpcCall(() =>
        deps.buildTrpc(host).artifactLibrary.listFolders.query(),
      );
      exitOnServiceError(result, host);
      if (opts.json)
        return writeStdoutAndExit(
          `${JSON.stringify(result.value)}\n`,
          EXIT_SUCCESS,
        );
      if (result.value.length === 0)
        return writeStdoutAndExit("No folders.\n", EXIT_SUCCESS);
      return writeStdoutAndExit(
        renderTable([
          ["ID", "ARTIFACTS", "NAME"],
          ...result.value.map((f) => [f.id, String(f.artifactCount), f.name]),
        ]),
        EXIT_SUCCESS,
      );
    });
}

function buildCreateCommand(deps: TrpcCommandDeps): Command {
  return new Command("create")
    .description("Create an artifact folder")
    .argument("<name>", "the folder's name")
    .option(...SERVER)
    .addHelpText("after", OWNERS)
    .action(async (name: string, opts: { server?: string }) => {
      const host = await resolveActiveHost(deps, opts.server);
      const result = await trpcCall(() =>
        deps.buildTrpc(host).artifactLibrary.createFolder.mutate({ name }),
      );
      exitOnServiceError(result, host);
      return writeStdoutAndExit(line(result.value), EXIT_SUCCESS);
    });
}

function buildRenameCommand(deps: TrpcCommandDeps): Command {
  return new Command("rename")
    .description("Rename an artifact folder")
    .argument("<folder-id>", "the folder's id")
    .argument("<name>", "its new name")
    .option(...SERVER)
    .addHelpText("after", OWNERS)
    .action(async (id: string, name: string, opts: { server?: string }) => {
      const host = await resolveActiveHost(deps, opts.server);
      const result = await trpcCall(() =>
        deps.buildTrpc(host).artifactLibrary.updateFolder.mutate({ id, name }),
      );
      exitOnServiceError(result, host);
      return writeStdoutAndExit(line(result.value), EXIT_SUCCESS);
    });
}

function buildDeleteCommand(deps: TrpcCommandDeps): Command {
  return new Command("delete")
    .description(
      "Delete an artifact folder; the artifacts in it are kept, ungrouped",
    )
    .argument("<folder-id>", "the folder's id")
    .option(...SERVER)
    .addHelpText("after", OWNERS)
    .action(async (id: string, opts: { server?: string }) => {
      const host = await resolveActiveHost(deps, opts.server);
      const result = await trpcCall(() =>
        deps.buildTrpc(host).artifactLibrary.deleteFolder.mutate({ id }),
      );
      exitOnServiceError(result, host);
      return writeStdoutAndExit(`Deleted folder ${id}.\n`, EXIT_SUCCESS);
    });
}

export function buildFolderCommands(deps: TrpcCommandDeps): Command[] {
  return [
    buildListCommand(deps),
    buildCreateCommand(deps),
    buildRenameCommand(deps),
    buildDeleteCommand(deps),
  ];
}
