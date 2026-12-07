import { Command } from "commander";
import type { SkillSource } from "api-server-api";
import type { AgentService } from "../../agent/index.js";
import { resolveAgentOrExit } from "../../agent/commands/errors.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import { EXIT_SUCCESS } from "../../shared/exit-codes.js";
import {
  resolveActiveHost,
  type TrpcCommandDeps,
} from "../../shared/preflight.js";
import { renderTable } from "../../shared/render-table.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";
import { sourceKind } from "../domain/source-ref.js";

const HEADER = ["ID", "NAME", "GIT URL", "PATH", "KIND"];

function tableFor(sources: readonly SkillSource[]): string {
  const sorted = [...sources].sort((a, b) => a.name.localeCompare(b.name));
  return renderTable([
    HEADER,
    ...sorted.map((s) => [s.id, s.name, s.gitUrl, s.path ?? "", sourceKind(s)]),
  ]);
}

export function buildSourceListCommand(
  deps: TrpcCommandDeps & {
    createAgentService: (host: string) => AgentService;
  },
): Command {
  return new Command("list")
    .description(
      "List registered skill sources (optionally including an Agent's template sources)",
    )
    .option(
      "--agent <ref>",
      "Agent Ref — also include sources declared by the Agent's template",
    )
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit raw JSON instead of the default table")
    .addHelpText(
      "after",
      "\nExamples:\n" +
        "  dam skill source list\n" +
        "  dam skill source list --agent my-agent\n" +
        "  dam skill source list --json\n",
    )
    .action(
      async (opts: { agent?: string; server?: string; json?: boolean }) => {
        const host = await resolveActiveHost(deps, opts.server);

        let agentId: string | undefined;
        if (opts.agent !== undefined) {
          const agent = await resolveAgentOrExit(
            deps.createAgentService(host),
            opts.agent,
            host,
          );
          agentId = agent.id;
        }

        const result = await trpcCall(() =>
          deps
            .buildTrpc(host)
            .skills.sources.list.query(agentId ? { agentId } : undefined),
        );
        exitOnServiceError(result, host);

        if (opts.json) {
          return writeStdoutAndExit(
            `${JSON.stringify(result.value)}\n`,
            EXIT_SUCCESS,
          );
        }
        if (result.value.length === 0) {
          process.stderr.write(
            "No skill sources. Add one from the Skills panel in the web UI.\n",
          );
          process.exit(EXIT_SUCCESS);
        }
        return writeStdoutAndExit(tableFor(result.value), EXIT_SUCCESS);
      },
    );
}
