import { Command, Option } from "commander";
import {
  formatEgressRuleInline,
  formatEgressRuleSource,
  gatewayRestartImpact,
} from "api-server-api";
import { gatewayRestartNotice } from "../domain/restart-notice.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import {
  printServiceError,
  exitOnServiceError,
} from "../../shared/trpc/print.js";
import {
  EXIT_INVALID_INPUT,
  EXIT_RULE_NOT_FOUND,
  EXIT_RUNTIME_FAILURE,
  EXIT_SUCCESS,
} from "../../shared/exit-codes.js";
import {
  resolveActiveHost,
  type TrpcCommandDeps,
} from "../../shared/preflight.js";
import { confirm, exitCancelled } from "../../shared/prompt.js";
import { getEgressRule, mapRuleNotFound } from "../domain/errors.js";

export function buildUpdateCommand(deps: TrpcCommandDeps): Command {
  return new Command("update")
    .description(
      "Update a network access rule; flips source to 'manual'. Partial — pass only the fields you want to change.",
    )
    .argument("<rule-id>", "Rule UUID (copy from `dam network list`)")
    .option("--method <m>", "new HTTP method")
    .option("--path <p>", "new path pattern")
    .addOption(
      new Option("--verdict <v>", "new verdict").choices(["allow", "deny"]),
    )
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("-y, --yes", "skip the gateway restart confirmation")
    .option("--json", "emit the updated rule as JSON")
    .addHelpText(
      "after",
      "\nExamples:\n" +
        "  dam network update 3f2a8c0e-... --verdict deny\n" +
        "  dam network update 3f2a8c0e-... --method GET --path /v1/* --yes\n",
    )
    .action(
      async (
        id: string,
        opts: {
          method?: string;
          path?: string;
          verdict?: "allow" | "deny";
          server?: string;
          yes?: boolean;
          json?: boolean;
        },
      ) => {
        if (
          opts.method === undefined &&
          opts.path === undefined &&
          opts.verdict === undefined
        ) {
          process.stderr.write(
            "error: at least one of --method, --path, --verdict must be provided\n",
          );
          process.exit(EXIT_INVALID_INPUT);
        }

        const host = await resolveActiveHost(deps, opts.server);

        const trpc = deps.buildTrpc(host);
        const current = await getEgressRule(trpc, id);
        if (!current.ok) {
          if (current.error.kind === "rule-not-found") {
            process.stderr.write(
              `error: network access rule not found: ${current.error.id}\n`,
            );
            process.exit(EXIT_RULE_NOT_FOUND);
          }
          printServiceError(current.error, host);
          process.exit(EXIT_RUNTIME_FAILURE);
        }

        const rule = current.value;
        const siblings = await trpcCall(() =>
          trpc.egressRules.listForAgent.query({ agentId: rule.agentId }),
        );
        exitOnServiceError(siblings, host);
        const impact = gatewayRestartImpact({
          current: siblings.value,
          removeIds: [id],
          adds: [
            {
              host: rule.host,
              ...(rule.port ? { port: rule.port } : {}),
              method: opts.method ?? rule.method,
              pathPattern: opts.path ?? rule.pathPattern,
              source: "manual",
            },
          ],
        });
        if (impact.willRestart && !opts.yes) {
          if (!process.stdin.isTTY) {
            process.stderr.write(
              "error: this change restarts the network gateway; pass --yes on non-interactive stdin\n",
            );
            process.exit(EXIT_INVALID_INPUT);
          }
          process.stderr.write(gatewayRestartNotice(impact));
          if (!(await confirm("Continue?"))) exitCancelled(opts);
        }

        const result = await trpcCall(
          () =>
            trpc.egressRules.update.mutate({
              id,
              method: opts.method,
              pathPattern: opts.path,
              verdict: opts.verdict,
            }),
          mapRuleNotFound(id),
        );
        if (!result.ok) {
          if (result.error.kind === "rule-not-found") {
            process.stderr.write(
              `error: network access rule not found: ${result.error.id}\n`,
            );
            process.exit(EXIT_RULE_NOT_FOUND);
          }
          printServiceError(result.error, host);
          process.exit(EXIT_RUNTIME_FAILURE);
        }

        if (opts.json) {
          process.stdout.write(`${JSON.stringify(result.value)}\n`);
        } else {
          process.stdout.write(
            `✓ Updated rule ${result.value.id} (${formatEgressRuleInline(result.value)}). Source: ${formatEgressRuleSource(result.value.source)}.\n`,
          );
        }
        process.exit(EXIT_SUCCESS);
      },
    );
}
