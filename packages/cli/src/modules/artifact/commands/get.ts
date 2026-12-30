import { Command } from "commander";
import { artifactInternalLink, type LibraryArtifact } from "api-server-api";
import { EXIT_SUCCESS } from "../../shared/exit-codes.js";
import { resolveActiveHost } from "../../shared/preflight.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import { positiveInt, type ArtifactCommandDeps } from "./shared.js";
import { printable } from "../../shared/printable.js";
import { describeShared, sharedWithThisAgent } from "./shared-with-agent.js";

interface GetOptions {
  version?: number;
  server?: string;
  json?: boolean;
}

const OMITTED =
  "binary or too large: `dam artifact download <id>` saves the bytes to a file";

function describe(artifact: LibraryArtifact): string {
  const lines = [
    `${artifact.icon ? `${artifact.icon} ` : ""}${artifact.title}`,
    ...(artifact.description ? [`description: ${artifact.description}`] : []),
    `id: ${artifact.id}`,
    `link in the app's chat: ${artifactInternalLink(artifact.id)}`,
    `kind: ${artifact.kind}${artifact.interactive ? " (interactive)" : ""}`,
    `file: ${artifact.fileName} (${String(artifact.sizeBytes)} bytes)`,
    `version: ${String(artifact.version)}`,
    `visibility: ${artifact.visibility}`,
    ...(artifact.shareUrl ? [`share link: ${artifact.shareUrl}`] : []),
    ...(artifact.viewers.length > 0
      ? [`viewers: ${artifact.viewers.join(", ")}`]
      : []),
    ...(artifact.folderId ? [`folder: ${artifact.folderId}`] : []),
    ...(artifact.agentId ? [`agent: ${artifact.agentId}`] : []),
    ...(artifact.expiresAt ? [`deleted on: ${artifact.expiresAt}`] : []),
  ];
  return `${lines.map((line) => printable(line)).join("\n")}\n`;
}

export function buildGetCommand(deps: ArtifactCommandDeps): Command {
  return new Command("get")
    .description(
      "Show an artifact's metadata; with --json also its source, for a text artifact",
    )
    .argument(
      "<artifact-id>",
      "the artifact's id: the <id> of a platform://artifacts/<id> link",
    )
    .option(
      "--version <n>",
      "the version whose source to read; the current one otherwise",
      positiveInt("--version"),
    )
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option(
      "--json",
      "emit the artifact as JSON, with `content` holding a text artifact's source",
    )
    .addHelpText(
      "after",
      "\nA binary or large artifact's bytes come with `dam artifact download`.\n" +
        "\nExamples:\n  dam artifact get 3f2a9c\n  dam artifact get 3f2a9c --json\n",
    )
    .action(async (id: string, opts: GetOptions) => {
      const host = await resolveActiveHost(deps, opts.server);
      const trpc = deps.buildTrpc(host);
      const shared = await sharedWithThisAgent(trpc, host, id);
      if (shared) {
        if (!opts.json)
          return writeStdoutAndExit(describeShared(shared), EXIT_SUCCESS);
        const source = await trpcCall(() =>
          trpc.sharedArtifacts.getContent.query({
            id,
            ...(opts.version ? { version: opts.version } : {}),
          }),
        );
        exitOnServiceError(source, host);
        const { content, binary, tooLarge } = source.value;
        return writeStdoutAndExit(
          `${JSON.stringify({
            ...shared,
            ...(binary || tooLarge ? { contentOmitted: OMITTED } : { content }),
          })}\n`,
          EXIT_SUCCESS,
        );
      }
      const got = await trpcCall(() => trpc.artifactLibrary.get.query({ id }));
      exitOnServiceError(got, host);
      if (!opts.json)
        return writeStdoutAndExit(describe(got.value), EXIT_SUCCESS);
      const content = await trpcCall(() =>
        trpc.artifactLibrary.getContent.query({
          id,
          ...(opts.version ? { version: opts.version } : {}),
        }),
      );
      exitOnServiceError(content, host);
      const text = !content.value.binary && !content.value.tooLarge;
      return writeStdoutAndExit(
        `${JSON.stringify({
          ...got.value,
          internal_link: artifactInternalLink(id),
          ...(text
            ? { content: content.value.content }
            : { contentOmitted: OMITTED }),
        })}\n`,
        EXIT_SUCCESS,
      );
    });
}
