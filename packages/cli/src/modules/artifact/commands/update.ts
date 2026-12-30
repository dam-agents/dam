import { Command } from "commander";
import { EXIT_SUCCESS } from "../../shared/exit-codes.js";
import { resolveActiveHost } from "../../shared/preflight.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import { iconOf } from "./create.js";
import {
  collect,
  createSender,
  fail,
  fileNameOf,
  piecesOf,
  positiveInt,
  publishedJson,
  publishingSessionOf,
  publishedText,
  openFileOrExit,
  SESSION_OPTION,
  type ArtifactCommandDeps,
} from "./shared.js";
import { describeShared, sharedWithThisAgent } from "./shared-with-agent.js";

interface UpdateOptions {
  title?: string;
  description?: string;
  baseVersion?: number;
  icon?: string;
  fileName?: string;
  folder?: string;
  ungroup?: boolean;
  sourcePath?: string;
  data: string[];
  session?: string;
  server?: string;
  json?: boolean;
}

/* UNIT_BOUNDARY_DESCRIPTION: whether the options change more than the content, which an artifact shared with this agent never takes. */
function changesMore(opts: UpdateOptions): boolean {
  return (
    opts.title !== undefined ||
    opts.description !== undefined ||
    opts.icon !== undefined ||
    opts.fileName !== undefined ||
    opts.folder !== undefined ||
    opts.ungroup === true ||
    opts.sourcePath !== undefined ||
    opts.data.length > 0
  );
}

export function buildUpdateCommand(deps: ArtifactCommandDeps): Command {
  return new Command("update")
    .description(
      "Publish a new version of an artifact from a file, or change its title, icon, file name or folder in place. The share link stays the same. Write a page that loads nothing from other sites, except scripts, styles and fonts from https://cdnjs.cloudflare.com, https://esm.sh and https://cdn.tailwindcss.com: a sealed page blocks everything else",
    )
    .argument("<artifact-id>", "the artifact's id")
    .argument(
      "[file]",
      "the file of the new version; without it only the metadata changes",
    )
    .option("--title <title>", "a new title")
    .option(
      "--description <text>",
      "what it is and what it is for, for the people and agents it is shared with",
    )
    .option(
      "--base-version <n>",
      "the version you changed: the one you downloaded. Needed when another agent wrote the newest version, and always refused when a newer one exists",
      positiveInt("--base-version"),
    )
    .option(
      "--icon <emoji>",
      "one emoji; pass it when the artifact has none, and leave it out to keep the one it has",
    )
    .option(
      "--file-name <name>",
      "rename it: every version downloads under this name. Its kind never changes",
    )
    .option("--folder <id>", "move it into the owner's folder with this id")
    .option("--ungroup", "take it out of its folder")
    .option(
      "--source-path <path>",
      "the workspace-relative path this version came from",
    )
    .option(
      "--data <name=path>",
      "a page data piece of an interactive page to write with it, read from a file (repeatable)",
      collect,
      [] as string[],
    )
    .option(...SESSION_OPTION)
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit the artifact as JSON, with its internal_link")
    .addHelpText(
      "after",
      "\nA new kind of file is a new artifact: an artifact's kind is settled when it is published.\n" +
        "An artifact shared with you takes a new version when its owner lets you edit it, and nothing else: only a file and --base-version.\n" +
        "\nExamples:\n" +
        "  dam artifact update 3f2a9c report.md --json\n" +
        '  dam artifact update 3f2a9c --title "Weekly report, final"\n',
    )
    .action(
      async (id: string, file: string | undefined, opts: UpdateOptions) => {
        const icon = iconOf(opts.icon);
        if (opts.folder && opts.ungroup)
          fail("--folder and --ungroup cannot be used together");
        const host = await resolveActiveHost(deps, opts.server);
        const trpc = deps.buildTrpc(host);
        const sender = createSender(deps, trpc, host);
        const expectedVersion = opts.baseVersion;
        if (await sharedWithThisAgent(trpc, host, id)) {
          if (file === undefined || changesMore(opts))
            fail(
              "this artifact is shared with you, so you can only publish a new version of it: pass a file, and no option but --base-version",
            );
          const version = await sender.send(
            fileNameOf(file, undefined),
            await openFileOrExit(file),
          );
          const published = await trpcCall(() =>
            trpc.sharedArtifacts.publish.mutate({
              id,
              ...version,
              ...(expectedVersion ? { expectedVersion } : {}),
            }),
          );
          exitOnServiceError(published, host);
          return writeStdoutAndExit(
            opts.json
              ? `${JSON.stringify(published.value)}\n`
              : `Published version ${String(published.value.version)}.\n${describeShared(published.value)}`,
            EXIT_SUCCESS,
          );
        }
        const body =
          file === undefined
            ? {}
            : await sender.send(
                fileNameOf(file, opts.fileName),
                await openFileOrExit(file),
              );
        const data = await piecesOf(opts.data, sender);
        const sessionId =
          file === undefined
            ? undefined
            : publishingSessionOf(opts.session, process.env);
        const result = await trpcCall(() =>
          trpc.artifactLibrary.update.mutate({
            id,
            ...body,
            ...(opts.title ? { title: opts.title } : {}),
            ...(opts.description === undefined
              ? {}
              : { description: opts.description }),
            ...(expectedVersion ? { expectedVersion } : {}),
            ...(icon ? { icon } : {}),
            ...(opts.fileName ? { fileName: opts.fileName } : {}),
            ...(opts.folder ? { folderId: opts.folder } : {}),
            ...(opts.ungroup ? { folderId: null } : {}),
            ...(opts.sourcePath ? { sourcePath: opts.sourcePath } : {}),
            ...(data.length > 0 ? { data } : {}),
            ...(sessionId ? { sessionId } : {}),
          }),
        );
        exitOnServiceError(result, host);
        return writeStdoutAndExit(
          opts.json
            ? publishedJson(result.value)
            : publishedText(
                file === undefined ? "Updated" : "Published",
                result.value,
              ),
          EXIT_SUCCESS,
        );
      },
    );
}
