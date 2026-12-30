import { Command } from "commander";
import { PAGE_DATA_MAX_PIECES, type PageDataPiece } from "api-server-api";
import { EXIT_SUCCESS } from "../../shared/exit-codes.js";
import { resolveActiveHost } from "../../shared/preflight.js";
import { renderTable } from "../../shared/render-table.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import { sharedWithThisAgent } from "./shared-with-agent.js";
import {
  collect,
  createSender,
  fail,
  piecesOf,
  type ArtifactCommandDeps,
} from "./shared.js";

const PIECE_REFUSAL = {
  "not-found": "the page has no piece of that name",
  "not-allowed": "only an interactive page has page data",
  unavailable: "the page has no data to show yet",
} as const;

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
        if (await sharedWithThisAgent(trpc, host, id)) {
          const listed = await trpcCall(() =>
            trpc.sharedArtifacts.listPieceNames.query({
              id,
              ...(opts.prefix ? { prefix: opts.prefix } : {}),
            }),
          );
          exitOnServiceError(listed, host);
          if (!listed.value.ok) fail(PIECE_REFUSAL[listed.value.reason]);
          const { names } = listed.value;
          return writeStdoutAndExit(
            opts.json
              ? `${JSON.stringify(names.map((name) => ({ name })))}\n`
              : names.length === 0
                ? "No page data.\n"
                : renderTable([["NAME"], ...names.map((name) => [name])]),
            EXIT_SUCCESS,
          );
        }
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

function buildGetCommand(deps: ArtifactCommandDeps): Command {
  return new Command("get")
    .description(
      "Print one page data piece of an interactive page, your own or one shared with you",
    )
    .argument("<artifact-id>", "the interactive page's id")
    .argument("<name>", "the piece's name, as `data list` shows it")
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .addHelpText(
      "after",
      "\nThe piece's bytes go to standard output as they are, so send a binary one to a file.\n" +
        "\nExample:\n  dam artifact data get 3f2a9c data/costs.json > costs.json\n",
    )
    .action(async (id: string, name: string, opts: { server?: string }) => {
      const host = await resolveActiveHost(deps, opts.server);
      const trpc = deps.buildTrpc(host);
      const shared = await sharedWithThisAgent(trpc, host, id);
      const piece = await trpcCall(() =>
        shared
          ? trpc.sharedArtifacts.readPiece.query({ id, name })
          : trpc.artifactLibrary.readPiece.query({ id, name }),
      );
      exitOnServiceError(piece, host);
      if (!piece.value.ok) fail(PIECE_REFUSAL[piece.value.reason]);
      const { body, encoding } = piece.value;
      return writeStdoutAndExit(
        encoding === "base64" ? Buffer.from(body, "base64") : body,
        EXIT_SUCCESS,
      );
    });
}

export function buildDataCommands(deps: ArtifactCommandDeps): Command[] {
  return [
    buildListCommand(deps),
    buildGetCommand(deps),
    buildSetCommand(deps),
    buildDeleteCommand(deps),
  ];
}
