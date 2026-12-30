import { Command } from "commander";
import {
  artifactKindSchema,
  isArtifactIcon,
  ARTIFACT_ICON_RULE,
  type ArtifactKind,
} from "api-server-api";
import { EXIT_SUCCESS } from "../../shared/exit-codes.js";
import { resolveActiveHost } from "../../shared/preflight.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import {
  agentIdOf,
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

interface CreateOptions {
  title: string;
  description?: string;
  icon?: string;
  type?: string;
  fileName?: string;
  folder?: string;
  public?: boolean;
  interactive?: boolean;
  expiresInHours?: number;
  sourcePath?: string;
  data: string[];
  agent?: string;
  session?: string;
  server?: string;
  json?: boolean;
}

function kindOf(value: string | undefined): ArtifactKind | undefined {
  if (value === undefined) return undefined;
  const kind = artifactKindSchema.safeParse(value);
  if (!kind.success)
    fail(
      `--type is one of ${artifactKindSchema.options.join(", ")}, not "${value}"`,
    );
  return kind.data;
}

export function iconOf(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (!isArtifactIcon(value.trim())) fail(`--icon: ${ARTIFACT_ICON_RULE}`);
  return value.trim();
}

export function buildCreateCommand(deps: ArtifactCommandDeps): Command {
  return new Command("create")
    .description(
      "Publish a file as an artifact: an HTML page, a React component, Markdown, code, text or any binary file. It is private until it is shared. Write a page that loads nothing from other sites, except scripts, styles and fonts from https://cdnjs.cloudflare.com, https://esm.sh and https://cdn.tailwindcss.com: a sealed page blocks everything else",
    )
    .argument("<file>", "the file to publish, one self-contained file")
    .requiredOption("--title <title>", "the artifact's title")
    .option(
      "--description <text>",
      "what it is and what it is for, in a sentence or two, for the people and agents it is shared with",
    )
    .option(
      "--icon <emoji>",
      "exactly one emoji that marks it in the library and on its browser tab; give each artifact its own",
    )
    .option(
      "--type <kind>",
      `the kind of file, one of ${artifactKindSchema.options.join(", ")}; read from the file name and content otherwise. It never changes later`,
    )
    .option(
      "--file-name <name>",
      "the name it downloads under; the file's own name otherwise",
    )
    .option("--folder <id>", "the id of the owner's folder to put it in")
    .option(
      "--public",
      "open it to anyone with the link, with no sign-in; only when the user asked for that",
    )
    .option(
      "--interactive",
      "an HTML page that reads page data, sends its agent prompts, lets its owner chat with the agent and talks to a server the agent runs",
    )
    .option(
      "--expires-in-hours <hours>",
      "permanently delete it this many hours from now, even while private",
      positiveInt("--expires-in-hours"),
    )
    .option(
      "--source-path <path>",
      "the workspace-relative path the file came from, recorded on the artifact",
    )
    .option(
      "--data <name=path>",
      "a page data piece of an interactive page, read from a file (repeatable)",
      collect,
      [] as string[],
    )
    .option(
      "--agent <agent>",
      "the agent that publishes it, by name or id; the agent this runs in otherwise",
    )
    .option(...SESSION_OPTION)
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit the artifact as JSON, with its internal_link")
    .addHelpText(
      "after",
      "\nText up to 2 MB goes inline; a bigger or binary file goes through a short-lived upload link, up to the library's limit.\n" +
        "Paste the printed platform://artifacts/<id> link in the app's chat to show the artifact beside it.\n" +
        "\nExamples:\n" +
        '  dam artifact create report.md --title "Weekly report" --icon 📈 --json\n' +
        '  dam artifact create dashboard.html --title "Costs" --icon 💸 --interactive --data data/costs.json=./costs.json\n',
    )
    .action(async (file: string, opts: CreateOptions) => {
      const icon = iconOf(opts.icon);
      const kind = kindOf(opts.type);
      if (opts.data.length > 0 && !opts.interactive)
        fail("--data is page data of an interactive page: add --interactive");
      if (opts.public && opts.interactive)
        fail(
          "an interactive page cannot be published public: only its owner opens it to anyone, in the app",
        );
      const host = await resolveActiveHost(deps, opts.server);
      const agentId = await agentIdOf(deps, host, opts.agent);
      const sessionId = publishingSessionOf(opts.session, process.env);
      const trpc = deps.buildTrpc(host);
      const fileName = fileNameOf(file, opts.fileName);
      const sender = createSender(deps, trpc, host);
      const body = await sender.send(fileName, await openFileOrExit(file));
      const data = await piecesOf(opts.data, sender);
      const result = await trpcCall(() =>
        trpc.artifactLibrary.create.mutate({
          title: opts.title,
          ...body,
          fileName,
          ...(opts.description ? { description: opts.description } : {}),
          ...(icon ? { icon } : {}),
          ...(kind ? { kind } : {}),
          ...(opts.folder ? { folderId: opts.folder } : {}),
          ...(opts.public ? { visibility: "public" as const } : {}),
          ...(opts.interactive ? { interactive: true } : {}),
          ...(opts.expiresInHours
            ? { expiresInHours: opts.expiresInHours }
            : {}),
          ...(opts.sourcePath ? { sourcePath: opts.sourcePath } : {}),
          ...(agentId ? { agentId } : {}),
          ...(data.length > 0 ? { data } : {}),
          ...(sessionId ? { sessionId } : {}),
        }),
      );
      exitOnServiceError(result, host);
      return writeStdoutAndExit(
        opts.json
          ? publishedJson(result.value)
          : publishedText("Published", result.value),
        EXIT_SUCCESS,
      );
    });
}
