import { Command } from "commander";
import { PAGE_DATA_MAX_PIECES, type PageDataPiece } from "api-server-api";
import { EXIT_SUCCESS } from "../../shared/exit-codes.js";
import { resolveActiveHost } from "../../shared/preflight.js";
import { renderTable } from "../../shared/render-table.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import {
  collect,
  createSender,
  fail,
  piecesOf,
  type ArtifactCommandDeps,
} from "./shared.js";

function render(pieces: readonly PageDataPiece[]): string {
  if (pieces.length === 0) return "No page data.\n";
  return renderTable([
    ["NAME", "TYPE", "BYTES", "WRITTEN"],
    ...pieces.map((p) => [
      p.name,
      p.contentType,
      String(p.sizeBytes),
      p.updatedAt,
    ]),
  ]);
}

function emit(pieces: readonly PageDataPiece[], json: boolean | undefined) {
  return writeStdoutAndExit(
    json ? `${JSON.stringify(pieces)}\n` : render(pieces),
    EXIT_SUCCESS,
  );
}

function buildSetCommand(deps: ArtifactCommandDeps): Command {
  return new Command("set")
    .description(
      "Write page data pieces of an interactive page, each from a file. Pieces of the same name are replaced and the others kept; no new version is published",
    )
    .argument("<artifact-id>", "the interactive page's id")
    .argument(
      "<name=path...>",
      "each piece's name, as the page reads it, and the file it is read from",
    )
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit the page's pieces as JSON")
    .addHelpText(
      "after",
      `\nA piece holds at most 10 MB, a page at most 50 MB and ${String(PAGE_DATA_MAX_PIECES)} pieces. One call is one change of the page's snapshot, so write related pieces together.\n` +
        "\nExample:\n  dam artifact data set 3f2a9c sections/intro.md=./intro.md img/arch.png=./arch.png\n",
    )
    .action(
      async (
        id: string,
        specs: string[],
        opts: { server?: string; json?: boolean },
      ) => {
        const host = await resolveActiveHost(deps, opts.server);
        const trpc = deps.buildTrpc(host);
        const pieces = await piecesOf(specs, createSender(deps, trpc, host));
        const result = await trpcCall(() =>
          trpc.artifactLibrary.writePageData.mutate({ id, pieces }),
        );
        exitOnServiceError(result, host);
        return emit(result.value, opts.json);
      },
    );
}

function buildDeleteCommand(deps: ArtifactCommandDeps): Command {
  return new Command("delete")
    .description(
      "Delete page data pieces of an interactive page, by name or by name prefix. Its current version is unchanged",
    )
    .argument("<artifact-id>", "the interactive page's id")
    .option("--name <name>", "a piece to delete (repeatable)", collect, [])
    .option(
      "--prefix <prefix>",
      'delete every piece whose name starts with this, such as "chapters/" (repeatable)',
      collect,
      [],
    )
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit the page's remaining pieces as JSON")
    .action(
      async (
        id: string,
        opts: {
          name: string[];
          prefix: string[];
          server?: string;
          json?: boolean;
        },
      ) => {
        if (opts.name.length === 0 && opts.prefix.length === 0)
          fail("name the pieces to delete with --name or --prefix");
        const host = await resolveActiveHost(deps, opts.server);
        const trpc = deps.buildTrpc(host);
        const result = await trpcCall(() =>
          trpc.artifactLibrary.writePageData.mutate({
            id,
            ...(opts.name.length > 0 ? { deleteNames: opts.name } : {}),
            ...(opts.prefix.length > 0 ? { deletePrefixes: opts.prefix } : {}),
          }),
        );
        exitOnServiceError(result, host);
        return emit(result.value, opts.json);
      },
    );
}

function buildListCommand(deps: ArtifactCommandDeps): Command {
  return new Command("list")
    .description(
      "List the page data pieces of an interactive page: name, media type, size and when each was written",
    )
    .argument("<artifact-id>", "the interactive page's id")
    .option("--prefix <prefix>", "only the pieces whose name starts with this")
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit the pieces as JSON")
    .action(
      async (
        id: string,
        opts: { prefix?: string; server?: string; json?: boolean },
      ) => {
        const host = await resolveActiveHost(deps, opts.server);
        const trpc = deps.buildTrpc(host);
        const result = await trpcCall(() =>
          trpc.artifactLibrary.pageData.query({
            id,
            ...(opts.prefix ? { prefix: opts.prefix } : {}),
          }),
        );
        exitOnServiceError(result, host);
        return emit(result.value, opts.json);
      },
    );
}

export function buildDataCommands(deps: ArtifactCommandDeps): Command[] {
  return [
    buildListCommand(deps),
    buildSetCommand(deps),
    buildDeleteCommand(deps),
  ];
}
