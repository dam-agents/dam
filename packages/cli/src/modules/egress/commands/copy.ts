import { Command } from "commander";
import { canonicalEgressHost, gatewayRestartImpact } from "api-server-api";
import { gatewayRestartNotice } from "../domain/restart-notice.js";
import type { AgentService } from "../../agent/index.js";
import { resolveAgentOrExit } from "../../agent/commands/errors.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import { EXIT_INVALID_INPUT, EXIT_SUCCESS } from "../../shared/exit-codes.js";
import {
  resolveActiveHost,
  type TrpcCommandDeps,
} from "../../shared/preflight.js";
import { confirm, exitCancelled } from "../../shared/prompt.js";

export function buildCopyCommand(
  deps: TrpcCommandDeps & {
    createAgentService: (host: string) => AgentService;
  },
): Command {
  return new Command("copy")
    .description(
      "Copy a sub-agent's parent's network rules for one host to the sub-agent, the denies with the allows",
    )
    .argument("<agent>", "the sub-agent — name or 'agent-…' ID")
    .requiredOption(
      "--host <h>",
      "the host whose rules are copied; no wildcard host",
    )
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("-y, --yes", "skip the gateway restart confirmation")
    .option("--json", "emit { host, written } as JSON")
    .addHelpText(
      "after",
      "\nThe sub-agent's own rules stay as they are. A copy that would change one of them, or lift a deny there, is refused.\n" +
        "\nExamples:\n" +
        "  dam network copy tester --host api.example.com\n" +
        "  dam network copy tester --host api.example.com --yes\n",
    )
    .action(
      async (
        ref: string,
        opts: { host: string; server?: string; yes?: boolean; json?: boolean },
      ) => {
        const host = await resolveActiveHost(deps, opts.server);

        const agent = await resolveAgentOrExit(
          deps.createAgentService(host),
          ref,
          host,
        );

        const trpc = deps.buildTrpc(host);
        if (!opts.yes && agent.parentId) {
          const parentId = agent.parentId;
          const [own, parents] = await Promise.all([
            trpcCall(() =>
              trpc.egressRules.listForAgent.query({ agentId: agent.id }),
            ),
            trpcCall(() =>
              trpc.egressRules.listForAgent.query({ agentId: parentId }),
            ),
          ]);
          exitOnServiceError(own, host);
          exitOnServiceError(parents, host);
          const named = canonicalEgressHost(opts.host.trim());
          const impact = gatewayRestartImpact({
            current: own.value,
            adds: parents.value.filter(
              (rule) => canonicalEgressHost(rule.host.trim()) === named,
            ),
          });
          if (impact.willRestart) {
            if (!process.stdin.isTTY) {
              process.stderr.write(
                "error: this copy restarts the network gateway; pass --yes on non-interactive stdin\n",
              );
              process.exit(EXIT_INVALID_INPUT);
            }
            process.stderr.write(gatewayRestartNotice(impact));
            if (!(await confirm("Continue?"))) exitCancelled(opts);
          }
        }

        const result = await trpcCall(() =>
          trpc.egressRules.copy.mutate({ agentId: agent.id, host: opts.host }),
        );
        exitOnServiceError(result, host);

        if (opts.json) {
          process.stdout.write(`${JSON.stringify(result.value)}\n`);
        } else if (result.value.written.length === 0) {
          process.stdout.write(
            `✓ ${ref} already holds these rules for ${result.value.host}.\n`,
          );
        } else {
          process.stdout.write(
            `✓ Copied ${result.value.written.length} rule(s) for ${result.value.host} to ${ref}. Run \`dam network list ${ref}\` to see them.\n`,
          );
        }
        process.exit(EXIT_SUCCESS);
      },
    );
}
