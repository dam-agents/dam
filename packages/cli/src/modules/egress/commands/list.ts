import { Command } from "commander";
import { formatEgressRuleSource } from "api-server-api";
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

export function buildListCommand(
  deps: TrpcCommandDeps & {
    createAgentService: (host: string) => AgentService;
  },
): Command {
  return new Command("list")
    .description("List network access rules for an Agent")
    .argument("<agent>", "Agent Ref — name or 'agent-…' ID")
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit raw JSON instead of the default table")
    .addHelpText(
      "after",
      "\nExamples:\n  dam network list my-agent\n  dam network list agent-3f9c2b7e41d08a65 --json\n",
    )
    .action(async (ref: string, opts: { server?: string; json?: boolean }) => {
      const host = await resolveActiveHost(deps, opts.server);

      const agent = await resolveAgentOrExit(
        deps.createAgentService(host),
        ref,
        host,
      );

      const result = await trpcCall(() =>
        deps
          .buildTrpc(host)
          .egressRules.listForAgent.query({ agentId: agent.id }),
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
          `No network access rules. Add one with \`dam network create ${ref} --host <h>\` or apply a preset with \`dam network apply-preset ${ref} --preset trusted\`.\n`,
        );
        process.exit(EXIT_SUCCESS);
      }

      const sorted = [...result.value].sort((a, b) => {
        const h = a.host.localeCompare(b.host);
        if (h !== 0) return h;
        const m = a.method.localeCompare(b.method);
        if (m !== 0) return m;
        return a.pathPattern.localeCompare(b.pathPattern);
      });
      return writeStdoutAndExit(
        renderTable([
          ["ID", "VERDICT", "METHOD", "HOST", "PATH", "SOURCE"],
          ...sorted.map((r) => [
            r.id,
            r.verdict,
            r.method,
            r.host,
            r.pathPattern,
            formatEgressRuleSource(r.source),
          ]),
        ]),
        EXIT_SUCCESS,
      );
    });
}
