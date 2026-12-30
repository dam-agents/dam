import { Command } from "commander";
import type { EnvironmentEndpoint } from "api-server-api";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import { EXIT_INVALID_INPUT, EXIT_SUCCESS } from "../../shared/exit-codes.js";
import { resolveActiveHost } from "../../shared/preflight.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";
import { parseExpiry, parseIdleTimeout } from "../domain/durations.js";
import { parseEndpoint } from "../domain/endpoints.js";
import {
  owningAgentIdOrExit,
  sshShortcut,
  type AppCommandDeps,
} from "./targets.js";

function collect(value: string, previous: string[]): string[] {
  return [...previous, value];
}

function invalid(message: string): never {
  process.stderr.write(`error: ${message}\n`);
  process.exit(EXIT_INVALID_INPUT);
}

/* UNIT_BOUNDARY_DESCRIPTION: what the maker of a Restricted Agent's App reads about who sees it: its addresses answer no person's own browser, so a link passed on opens the Agent's browser panel in the web app, for the people who share the Agent. */
export const PANEL_ONLY_NOTE =
  "People see it only in this agent's browser panel in the web app: show it there with a browser link, and its owner shares the agent, not the App.";

export function buildCreateCommand(deps: AppCommandDeps): Command {
  return new Command("create")
    .description(
      "Create an App: a sandbox of its own, a sub-agent with no connections and no network rules, that serves each endpoint at an address of its own",
    )
    .argument(
      "<name>",
      "lowercase letters, digits and hyphens, at most 24; unique among the agent's Apps",
    )
    .requiredOption(
      "--endpoint <name:port[:/ready]>",
      "an endpoint it serves on a port, with the path that answers once it is ready; repeat for up to 8",
      collect,
      [],
    )
    .option(
      "--start <command>",
      "a command run in ~/work at every boot, as its first Startup Item",
    )
    .option(
      "--storage <size>",
      "its disk, such as 20Gi; the install's default otherwise",
    )
    .option(
      "--expires <when>",
      'when it is deleted: "48h", "7d", an ISO date-time, or "never" to publish it; a Preview of 7 days otherwise',
    )
    .option(
      "--idle-timeout <time>",
      'how long it may sit idle before it sleeps: "90m", "4h", or "never"',
    )
    .option(
      "--agent <agent>",
      "the agent that owns it, by name or id; the agent this runs in otherwise",
    )
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit the App as JSON")
    .addHelpText(
      "after",
      "\nAn App starts with no connections and no network rules. Pass on what it needs afterwards, each only as you hold it:\n" +
        "  dam connection grant <app's agent id> --connection <connection>\n" +
        "  dam network copy <app's agent id> --host <host>\n" +
        "\nEnter it with `ssh app-<name>`. Only people decide who may open it, in the web app.\n" +
        "\nExamples:\n" +
        "  dam app create pr-42 --endpoint app:3000:/healthz --start 'docker compose up -d'\n" +
        "  dam app create docs --endpoint web:8000 --expires never --idle-timeout never\n",
    )
    .action(
      async (
        name: string,
        opts: {
          endpoint: string[];
          start?: string;
          storage?: string;
          expires?: string;
          idleTimeout?: string;
          agent?: string;
          server?: string;
          json?: boolean;
        },
      ) => {
        const endpoints: EnvironmentEndpoint[] = [];
        for (const value of opts.endpoint) {
          const parsed = parseEndpoint(value);
          if (!parsed.ok) invalid(parsed.message);
          endpoints.push(parsed.value);
        }
        const expires =
          opts.expires === undefined ? undefined : parseExpiry(opts.expires);
        if (expires && !expires.ok) invalid(expires.message);
        const idle =
          opts.idleTimeout === undefined
            ? undefined
            : parseIdleTimeout(opts.idleTimeout);
        if (idle && !idle.ok) invalid(idle.message);

        const host = await resolveActiveHost(deps, opts.server);
        const owningAgentId = await owningAgentIdOrExit(deps, host, opts.agent);
        const result = await trpcCall(() =>
          deps.buildTrpc(host).apps.create.mutate({
            owningAgentId,
            name,
            endpoints,
            ...(opts.start === undefined ? {} : { start: opts.start }),
            ...(opts.storage === undefined ? {} : { storage: opts.storage }),
            ...(expires ? { expiresAt: expires.value } : {}),
            ...(idle ? { idleTimeoutMin: idle.value } : {}),
          }),
        );
        exitOnServiceError(result, host);
        const app = result.value;

        if (opts.json)
          return writeStdoutAndExit(`${JSON.stringify(app)}\n`, EXIT_SUCCESS);
        const lines = [
          `✓ Created App ${app.name} (${app.id}), ${app.expiresAt === "never" ? "published" : `a Preview until ${app.expiresAt}`}.`,
          ...app.endpoints.map(
            (e) => `  ${e.name}: ${e.url ?? "no address on this install"}`,
          ),
          `Enter it: ${sshShortcut(app.name)}`,
          ...(app.panelOnly ? [PANEL_ONLY_NOTE] : []),
        ];
        return writeStdoutAndExit(`${lines.join("\n")}\n`, EXIT_SUCCESS);
      },
    );
}
