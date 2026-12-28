import { Command } from "commander";
import { PANEL_ONLY_NOTE } from "./create.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import { EXIT_SUCCESS } from "../../shared/exit-codes.js";
import { resolveActiveHost } from "../../shared/preflight.js";
import { renderTable } from "../../shared/render-table.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";
import { owningAgentIdOrExit, type AppCommandDeps } from "./targets.js";

function lifetime(expiresAt: string): string {
  return expiresAt === "never" ? "Published" : `Preview until ${expiresAt}`;
}

export function buildListCommand(deps: AppCommandDeps): Command {
  return new Command("list")
    .description(
      "List the agent's Apps, then the Apps other agents' owners shared with it",
    )
    .option(
      "--agent <agent>",
      "the agent whose Apps to list, by name or id; the agent this runs in otherwise",
    )
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit { apps, shared } as JSON")
    .addHelpText(
      "after",
      "\nAn App shows how many people may open it besides its owner, never who: only people decide that, in the web app.\n" +
        "\nExamples:\n  dam app list\n  dam app list --agent builder --json\n",
    )
    .action(
      async (opts: { agent?: string; server?: string; json?: boolean }) => {
        const host = await resolveActiveHost(deps, opts.server);
        const owningAgentId = await owningAgentIdOrExit(deps, host, opts.agent);
        const trpc = deps.buildTrpc(host);
        const [own, shared] = await Promise.all([
          trpcCall(() => trpc.apps.ofAgent.query({ owningAgentId })),
          trpcCall(() =>
            trpc.apps.sharedWith.query({ agentId: owningAgentId }),
          ),
        ]);
        exitOnServiceError(own, host);
        exitOnServiceError(shared, host);

        if (opts.json)
          return writeStdoutAndExit(
            `${JSON.stringify({ apps: own.value, shared: shared.value })}\n`,
            EXIT_SUCCESS,
          );
        if (own.value.length === 0 && shared.value.length === 0) {
          process.stderr.write(
            "No Apps. Create one with `dam app create <name> --endpoint app:3000`.\n",
          );
          process.exit(EXIT_SUCCESS);
        }
        const rows = [
          ["NAME", "STATE", "LIFETIME", "PEOPLE", "ADDRESSES"],
          ...own.value.map((app) => [
            app.name,
            app.state,
            lifetime(app.expiresAt),
            String(app.peopleWhoMayOpen),
            app.endpoints.map((e) => e.url ?? `${e.name}:${e.port}`).join(" "),
          ]),
          ...shared.value.map((app) => [
            app.name,
            app.state,
            lifetime(app.expiresAt),
            `shared by ${app.owningAgentName}`,
            app.endpoints.map((e) => e.url ?? `${e.name}:${e.port}`).join(" "),
          ]),
        ];
        const note = own.value.some((app) => app.panelOnly)
          ? `${PANEL_ONLY_NOTE}\n`
          : "";
        return writeStdoutAndExit(`${renderTable(rows)}${note}`, EXIT_SUCCESS);
      },
    );
}
