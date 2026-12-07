import { Command } from "commander";
import type {
  CatalogProviderView,
  HarnessCatalogView,
} from "agent-runtime-api";
import { harnessCatalogOf, internalModel } from "api-server-api";
import type { AgentService } from "../services/agent-service.js";
import { defaultHarnessOf } from "../domain/agent-models.js";
import {
  resolveActiveHost,
  type TrpcCommandDeps,
} from "../../shared/preflight.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import { renderTable } from "../../shared/render-table.js";
import { EXIT_INVALID_INPUT, EXIT_SUCCESS } from "../../shared/exit-codes.js";
import { resolveAgentOrExit } from "./errors.js";

const STATUS_NOTE: Record<CatalogProviderView["status"], string> = {
  listed: "",
  unavailable: "has not listed its models yet; try again in a minute",
  unsupported: "does not run this harness",
};

function renderCatalog(catalog: HarnessCatalogView): string {
  const rows = catalog.providers.flatMap((p) =>
    p.models.map((m) => [
      m.name,
      p.displayName,
      m.contextWindow === null ? "" : String(m.contextWindow),
    ]),
  );
  const notes = catalog.providers
    .filter((p) => p.status !== "listed")
    .map((p) => `note: ${p.displayName} ${STATUS_NOTE[p.status]}\n`);
  if (catalog.providers.length === 0)
    return "no model provider is granted to this agent; grant one with `dam agent update <agent> --provider <connection>`\n";
  return (
    (rows.length > 0
      ? renderTable([["MODEL", "PROVIDER", "CONTEXT"], ...rows])
      : "no models listed\n") + notes.join("")
  );
}

export function buildModelsCommand(
  deps: TrpcCommandDeps & {
    createAgentService: (host: string) => AgentService;
  },
): Command {
  return new Command("models")
    .description(
      "List the models an Agent's providers offer on a harness, named as --model takes them",
    )
    .argument("<ref>", "Agent Ref — name or 'agent-…' ID")
    .option(
      "--harness <name>",
      "the harness to list models for (default: the agent's default harness)",
    )
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit the harness's model catalog as JSON")
    .addHelpText(
      "after",
      "\nExamples:\n" +
        "  dam agent models my-agent\n" +
        "  dam agent models my-agent --harness codex --json\n",
    )
    .action(
      async (
        ref: string,
        opts: { harness?: string; server?: string; json?: boolean },
      ) => {
        const host = await resolveActiveHost(deps, opts.server);
        const agent = await resolveAgentOrExit(
          deps.createAgentService(host),
          ref,
          host,
        );
        const trpc = deps.buildTrpc(host);

        let harness = opts.harness;
        if (harness === undefined) {
          const [status, defaults] = await Promise.all([
            trpcCall(() =>
              trpc.harnessConfig.status.query({ agentId: agent.id }),
            ),
            trpcCall(() =>
              trpc.harnessConfig.sessionDefaults.query({ agentId: agent.id }),
            ),
          ]);
          exitOnServiceError(status, host);
          harness =
            defaultHarnessOf(
              defaults.ok ? defaults.value.chat : null,
              status.value.defaultHarness,
            ) ?? undefined;
        }
        if (harness === undefined) {
          process.stderr.write(
            "error: the agent has not reported its harnesses yet; pass --harness, or wake it (`dam agent restart`) and try again\n",
          );
          process.exit(EXIT_INVALID_INPUT);
        }

        const chosenHarness = harness;
        const catalog = await trpcCall(async () =>
          harnessCatalogOf(
            await trpc.connections.agentCatalog.query({ agentId: agent.id }),
            chosenHarness,
          ),
        );
        exitOnServiceError(catalog, host);
        const offered: HarnessCatalogView = {
          ...catalog.value,
          providers: catalog.value.providers.map((p) => ({
            ...p,
            models: p.models.filter((m) => !internalModel(m.upstreamId)),
          })),
        };
        process.stdout.write(
          opts.json ? `${JSON.stringify(offered)}\n` : renderCatalog(offered),
        );
        process.exit(EXIT_SUCCESS);
      },
    );
}
