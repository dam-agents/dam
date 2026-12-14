import { Command } from "commander";
import { gatewayRestartImpact } from "api-server-api";
import { trpcCall } from "../../shared/trpc/classify.js";
import {
  printServiceError,
  exitOnServiceError,
} from "../../shared/trpc/print.js";
import {
  EXIT_INVALID_INPUT,
  EXIT_RUNTIME_FAILURE,
  EXIT_SUCCESS,
} from "../../shared/exit-codes.js";
import {
  resolveActiveHost,
  type TrpcCommandDeps,
} from "../../shared/preflight.js";
import { confirm, exitCancelled } from "../../shared/prompt.js";
import { getEgressRule } from "../domain/errors.js";
import { gatewayRestartNotice } from "../domain/restart-notice.js";

export function buildRevokeCommand(deps: TrpcCommandDeps): Command {
  return new Command("revoke")
    .description(
      "Delete a network access rule. Idempotent — unknown IDs exit 0.",
    )
    .argument("<rule-id>", "Rule UUID (copy from `dam network list`)")
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("-y, --yes", "skip the gateway restart confirmation")
    .option("--json", "emit { ok, id } as JSON")
    .addHelpText(
      "after",
      "\nExamples:\n  dam network revoke 3f2a8c0e-2b91-4d6a-9c1b-7e8a1f0a2b3c\n",
    )
    .action(
      async (
        id: string,
        opts: { server?: string; yes?: boolean; json?: boolean },
      ) => {
        const host = await resolveActiveHost(deps, opts.server);

        const trpc = deps.buildTrpc(host);
        const current = await getEgressRule(trpc, id);
        if (!current.ok && current.error.kind !== "rule-not-found") {
          printServiceError(current.error, host);
          process.exit(EXIT_RUNTIME_FAILURE);
        }
        if (current.ok && !opts.yes) {
          const siblings = await trpcCall(() =>
            trpc.egressRules.listForAgent.query({
              agentId: current.value.agentId,
            }),
          );
          if (!siblings.ok) {
            process.stderr.write(
              "error: could not read the sandbox's rules to tell whether revoking restarts the network gateway; re-run with --yes to revoke anyway\n",
            );
            process.exit(EXIT_INVALID_INPUT);
          }
          const impact = gatewayRestartImpact({
            current: siblings.value,
            removeIds: [id],
          });
          if (impact.willRestart) {
            if (!process.stdin.isTTY) {
              process.stderr.write(
                "error: this revoke restarts the network gateway; pass --yes on non-interactive stdin\n",
              );
              process.exit(EXIT_INVALID_INPUT);
            }
            process.stderr.write(gatewayRestartNotice(impact));
            if (!(await confirm("Continue?"))) exitCancelled(opts);
          }
        }

        const result = await trpcCall(async () => {
          await trpc.egressRules.revoke.mutate({ id });
        });
        exitOnServiceError(result, host);

        if (opts.json) {
          process.stdout.write(`${JSON.stringify({ ok: true, id })}\n`);
        } else {
          process.stdout.write(`✓ Revoked rule ${id}.\n`);
        }
        process.exit(EXIT_SUCCESS);
      },
    );
}
