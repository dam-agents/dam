import { Command } from "commander";
import { EXIT_SUCCESS } from "../../shared/exit-codes.js";
import { resolveActiveHost } from "../../shared/preflight.js";
import { renderTable } from "../../shared/render-table.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import { printable } from "../../shared/printable.js";
import { sharedBy } from "./shared-with-agent.js";
import { agentIdOf, type ArtifactCommandDeps } from "./shared.js";

interface ListOptions {
  agent?: string;
  folder?: string;
  search?: string;
  server?: string;
  json?: boolean;
}

export function buildListCommand(deps: ArtifactCommandDeps): Command {
  return new Command("list")
    .description(
      "List artifacts (metadata only): the agent's own and the ones shared with it, or a person's whole library",
    )
    .option(
      "--agent <agent>",
      "the agent whose artifacts to list, by name or id; the agent this runs in otherwise",
    )
    .option("--folder <id>", "only the artifacts in this folder")
    .option(
      "--search <text>",
      "only the artifacts whose title or file name has this text",
    )
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option(
      "--json",
      "emit the artifacts as a JSON array; one shared with the agent has `sharedWithYou`",
    )
    .addHelpText(
      "after",
      "\nExamples:\n  dam artifact list\n  dam artifact list --search report --json\n",
    )
    .action(async (opts: ListOptions) => {
      const host = await resolveActiveHost(deps, opts.server);
      const agentId = await agentIdOf(deps, host, opts.agent);
      const trpc = deps.buildTrpc(host);
      const result = await trpcCall(() =>
        trpc.artifactLibrary.list.query({
          ...(agentId ? { agentId } : {}),
          ...(opts.folder ? { folderId: opts.folder } : {}),
          ...(opts.search ? { search: opts.search } : {}),
        }),
      );
      exitOnServiceError(result, host);
      const artifacts = result.value;
      const sharedResult =
        agentId && !opts.folder
          ? await trpcCall(() =>
              trpc.sharedArtifacts.sharedWith.query({ agentId }),
            )
          : null;
      if (sharedResult) exitOnServiceError(sharedResult, host);
      const search = opts.search?.trim().toLowerCase();
      const shared = (sharedResult?.value ?? []).filter(
        (a) =>
          !search ||
          a.title.toLowerCase().includes(search) ||
          a.fileName.toLowerCase().includes(search),
      );
      if (opts.json)
        return writeStdoutAndExit(
          `${JSON.stringify([...artifacts, ...shared])}\n`,
          EXIT_SUCCESS,
        );
      if (artifacts.length === 0 && shared.length === 0) {
        process.stderr.write(
          "No artifacts. Publish one with `dam artifact create <file> --title <title>`.\n",
        );
        process.exit(EXIT_SUCCESS);
      }
      return writeStdoutAndExit(
        renderTable([
          ["ID", "KIND", "VISIBILITY", "VERSION", "UPDATED", "TITLE"],
          ...artifacts.map((a) => [
            a.id,
            a.kind,
            a.visibility,
            String(a.version),
            a.updatedAt,
            `${a.icon ? `${a.icon} ` : ""}${a.title}`,
          ]),
          ...shared.map((a) => [
            a.id,
            a.kind,
            `shared by ${sharedBy(a)}`,
            String(a.version),
            a.updatedAt,
            `${a.icon ? `${a.icon} ` : ""}${printable(a.title)}${a.description ? ` — ${printable(a.description)}` : ""}`,
          ]),
        ]),
        EXIT_SUCCESS,
      );
    });
}
