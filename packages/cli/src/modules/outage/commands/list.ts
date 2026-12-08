import { Command } from "commander";
import type { OutageAlertNotice, ProviderStatusView } from "api-server-api";
import { EXIT_SUCCESS } from "../../shared/exit-codes.js";
import {
  resolveActiveHost,
  type TrpcCommandDeps,
} from "../../shared/preflight.js";
import { writeStdoutAndExit } from "../../shared/stdout.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";

interface OutageRead {
  providerStatus: ProviderStatusView;
  alerts: OutageAlertNotice[];
}

function providerLines(read: OutageRead): string[] {
  const { damSide, outages, checkedAt } = read.providerStatus;
  const lines: string[] = [];
  if (damSide)
    lines.push(
      `  the platform cannot reach model providers since ${damSide.since}`,
    );
  for (const outage of outages)
    lines.push(
      `  ${outage.templateId}  ${outage.reason}  since ${outage.since}  ${outage.statusPageUrl ?? "-"}`,
    );
  if (lines.length === 0) lines.push("  no provider is having problems");
  lines.push(
    checkedAt === null
      ? "  not checked in the last three minutes"
      : `  checked ${checkedAt}`,
  );
  return lines;
}

function alertLines(read: OutageRead): string[] {
  if (read.alerts.length === 0) return ["  none"];
  return read.alerts.flatMap((alert) => [
    `  ${alert.templateId}  since ${alert.since}${alert.recoveredAt === null ? "" : `  recovered ${alert.recoveredAt}`}`,
    ...alert.agents.map(
      (agent) => `    ${agent.name} (${agent.affectedBy.join(", ")})`,
    ),
  ]);
}

function renderText(read: OutageRead): string {
  return [
    "Providers",
    ...providerLines(read),
    "",
    "Your outage alerts",
    ...alertLines(read),
    "",
  ].join("\n");
}

export function buildListCommand(deps: TrpcCommandDeps): Command {
  return new Command("list")
    .description(
      "List the model provider outages and your outage alerts — the same causes the bell shows",
    )
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit the status and the alerts as one JSON object")
    .addHelpText(
      "after",
      "\nExamples:\n  dam outage list\n  dam outage list --json\n",
    )
    .action(async (opts: { server?: string; json?: boolean }) => {
      const host = await resolveActiveHost(deps, opts.server);
      const trpc = deps.buildTrpc(host);
      const status = await trpcCall(() => trpc.providerStatus.list.query());
      exitOnServiceError(status, host);
      const attention = await trpcCall(() =>
        trpc.attention.listForOwner.query(),
      );
      exitOnServiceError(attention, host);
      const read: OutageRead = {
        providerStatus: status.value,
        alerts: attention.value.outageAlerts,
      };
      if (opts.json)
        return writeStdoutAndExit(`${JSON.stringify(read)}\n`, EXIT_SUCCESS);
      return writeStdoutAndExit(renderText(read), EXIT_SUCCESS);
    });
}
