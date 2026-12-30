import { Command } from "commander";
import {
  viewerEmailSchema,
  type ArtifactAgentViewer,
  type ArtifactSharingInput,
  type ArtifactVisibility,
  type LibraryArtifact,
} from "api-server-api";
import { EXIT_INVALID_INPUT, EXIT_SUCCESS } from "../../shared/exit-codes.js";
import {
  resolveActiveHost,
  type TrpcCommandDeps,
} from "../../shared/preflight.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import { printable } from "../../shared/printable.js";
import { collect } from "./shared.js";

interface ShareOptions {
  add: string[];
  remove: string[];
  addAgent: string[];
  addAgentEditor: string[];
  removeAgent: string[];
  private?: boolean;
  public?: boolean;
  expiresInHours?: number;
  server?: string;
  json?: boolean;
}

function fail(message: string): never {
  process.stderr.write(`error: ${message}\n`);
  process.exit(EXIT_INVALID_INPUT);
}

function emailsOf(values: string[], flag: string): string[] {
  return values.map((value) => {
    const email = viewerEmailSchema.safeParse(value);
    if (!email.success) fail(`${flag} takes an email address, not "${value}"`);
    return email.data;
  });
}

function hoursOf(value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0)
    fail(`--expires-in-hours takes a whole number of hours, not "${value}"`);
  return n;
}

function sharingOf(opts: ShareOptions): ArtifactSharingInput | null {
  const addAgents = [
    ...opts.addAgent.map((agentId) => ({ agentId, canEdit: false })),
    ...opts.addAgentEditor.map((agentId) => ({ agentId, canEdit: true })),
  ];
  const adds = opts.add.length > 0 || addAgents.length > 0;
  if (opts.private && adds)
    fail(
      "--private cannot be used with --add, --add-agent or --add-agent-editor",
    );
  if (opts.public && (opts.private || adds))
    fail(
      "--public cannot be used with --private, --add, --add-agent or --add-agent-editor",
    );
  const add = emailsOf(opts.add, "--add");
  const remove = emailsOf(opts.remove, "--remove");
  const expires = opts.expiresInHours;
  if (
    !opts.private &&
    !opts.public &&
    add.length === 0 &&
    remove.length === 0 &&
    addAgents.length === 0 &&
    opts.removeAgent.length === 0 &&
    expires === undefined
  )
    return null;
  return {
    ...(opts.private
      ? { visibility: "private" as const }
      : opts.public
        ? { visibility: "public" as const }
        : adds
          ? { visibility: "restricted" as const }
          : {}),
    ...(add.length > 0 ? { addViewers: add } : {}),
    ...(remove.length > 0 ? { removeViewers: remove } : {}),
    ...(addAgents.length > 0 ? { addAgents } : {}),
    ...(opts.removeAgent.length > 0 ? { removeAgents: opts.removeAgent } : {}),
    ...(expires === undefined
      ? {}
      : { expiresInHours: expires === 0 ? null : expires }),
  };
}

const LEVEL: Record<ArtifactVisibility, (shareUrl: string | null) => string> = {
  private: () => "private: only you can open it, in the app",
  restricted: (shareUrl) =>
    `restricted: only you and its viewers can open ${shareUrl}`,
  public: (shareUrl) => `public: anyone with ${shareUrl} can open it`,
};

function renderAgent(agent: ArtifactAgentViewer): string {
  const notes = [
    agent.canEdit ? "can edit" : "can view",
    ...(agent.actsAsOwner
      ? ["acts as its owner, so the share does not reach it"]
      : []),
  ];
  return `  ${agent.agentId}  ${printable(agent.name)}${agent.ownerName ? ` (${printable(agent.ownerName)})` : ""}: ${notes.join("; ")}\n`;
}

function renderSharing(
  artifact: LibraryArtifact,
  agents: readonly ArtifactAgentViewer[],
): string {
  const level = LEVEL[artifact.visibility](artifact.shareUrl);
  const viewers =
    artifact.viewers.length === 0
      ? "No viewers.\n"
      : `Viewers:\n${artifact.viewers.map((email) => `  ${email}\n`).join("")}`;
  const shared =
    agents.length === 0
      ? ""
      : `Agents:\n${agents.map((agent) => renderAgent(agent)).join("")}`;
  return `${printable(artifact.title)} is ${level}.\n${viewers}${shared}`;
}

export function buildShareCommand(deps: TrpcCommandDeps): Command {
  return new Command("share")
    .description(
      "Show who can open an artifact, or share it with named people by email and with agents by id, and change who is on the list. Without flags it only shows",
    )
    .argument("<artifact-id>", "the artifact's id")
    .option(
      "--add <email>",
      "give this person access, by email; makes the artifact restricted to its viewers (repeatable)",
      (v: string, acc: string[]) => [...acc, v],
      [] as string[],
    )
    .option(
      "--remove <email>",
      "take this person off the viewer list (repeatable)",
      (v: string, acc: string[]) => [...acc, v],
      [] as string[],
    )
    .option(
      "--add-agent <agent-id>",
      "let this agent, of any owner, read the artifact; makes it restricted (repeatable)",
      collect,
      [] as string[],
    )
    .option(
      "--add-agent-editor <agent-id>",
      "let this agent read the artifact and publish new versions, which every link shows at once; makes it restricted (repeatable)",
      collect,
      [] as string[],
    )
    .option(
      "--remove-agent <agent-id>",
      "stop sharing the artifact with this agent (repeatable)",
      collect,
      [] as string[],
    )
    .option(
      "--private",
      "make a public artifact private: only you, in the app; a restricted one stays restricted until you change it in the web app's Share dialog",
    )
    .option(
      "--public",
      "open it to anyone with the link, with no sign-in; only when the user asked for a link anyone can open",
    )
    .option(
      "--expires-in-hours <hours>",
      "permanently delete the artifact this many hours from now, whatever its visibility; 0 removes the date",
      hoursOf,
    )
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit the artifact's sharing as JSON")
    .addHelpText(
      "after",
      "\nA restricted artifact stays restricted here: only the web app's Share dialog makes it private or public.\nAn interactive page's viewers reach its agent, so you add them in the web app's Share dialog; here you can only remove them.\nOnly the Share dialog makes an interactive page public, and anyone with the link then gets a snapshot of it, never the live page.\nViewers and agents are named by a person signed in with `dam login`: an API key, an agent's own key included, makes an artifact private or public, and leaves a restricted one alone.\n" +
        "\nExamples:\n" +
        "  dam artifact share 3f2a9c --add ada@example.com --add bob@example.com\n" +
        "  dam artifact share 3f2a9c --remove bob@example.com\n" +
        "  dam artifact share 3f2a9c --add-agent agent-1a2b3c\n" +
        "  dam artifact share 3f2a9c --public\n" +
        "  dam artifact share 3f2a9c\n",
    )
    .action(async (id: string, opts: ShareOptions) => {
      const sharing = sharingOf(opts);
      const host = await resolveActiveHost(deps, opts.server);
      const trpc = deps.buildTrpc(host);
      const result = await (sharing === null
        ? trpcCall(() => trpc.artifactLibrary.get.query({ id }))
        : trpcCall(() =>
            trpc.artifactLibrary.setSharing.mutate({ id, ...sharing }),
          ));
      exitOnServiceError(result, host);
      const artifact = result.value;
      const listed = await trpcCall(() =>
        trpc.artifactLibrary.agentViewers.query({ id }),
      );
      exitOnServiceError(listed, host);
      const agents = listed.value;
      if (opts.json) {
        const { title, visibility, shareUrl, viewers } = artifact;
        return writeStdoutAndExit(
          `${JSON.stringify({ id: artifact.id, title, visibility, shareUrl, viewers, agents })}\n`,
          EXIT_SUCCESS,
        );
      }
      return writeStdoutAndExit(renderSharing(artifact, agents), EXIT_SUCCESS);
    });
}
