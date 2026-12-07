import { Command } from "commander";
import { onceState, rruleToText } from "api-server-api";
import { localTimeIn } from "../domain/once-flags.js";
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
import type { ScheduleView } from "./get.js";

function recurrenceText(view: ScheduleView): string {
  switch (view.type) {
    case "once":
      return `once at ${localTimeIn(view.at ?? "", view.timezone ?? "UTC")}`;
    case "rrule":
      return rruleToText(view.rrule ?? "");
    case "cron":
      return view.cron ?? "";
  }
}

function resultText(view: ScheduleView): string {
  if (view.type === "once") return onceState(view.status);
  return view.status?.lastResult ?? "—";
}

export function buildListCommand(
  deps: TrpcCommandDeps & {
    createAgentService: (host: string) => AgentService;
  },
): Command {
  return new Command("list")
    .description("List the schedules attached to an Agent")
    .argument("<agent>", "Agent Ref — name or 'agent-…' ID")
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit raw JSON instead of the default table")
    .addHelpText(
      "after",
      "\nExamples:\n  dam schedule list my-agent\n  dam schedule list agent-3f9c2b7e41d08a65 --json\n",
    )
    .action(async (ref: string, opts: { server?: string; json?: boolean }) => {
      const host = await resolveActiveHost(deps, opts.server);

      const agent = await resolveAgentOrExit(
        deps.createAgentService(host),
        ref,
        host,
      );

      const result = await trpcCall(
        () =>
          deps
            .buildTrpc(host)
            .schedules.list.query({ agentId: agent.id }) as Promise<
            readonly ScheduleView[]
          >,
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
          `No schedules. Add one with \`dam schedule create ${ref} --name <n> --task <t> --daily HH:MM\`.\n`,
        );
        process.exit(EXIT_SUCCESS);
      }

      return writeStdoutAndExit(
        renderTable([
          [
            "ID",
            "NAME",
            "RECURRENCE",
            "TZ",
            "ENABLED",
            "NEXT-RUN",
            "LAST-RESULT",
          ],
          ...result.value.map((v) => [
            v.id,
            v.createdBy === "agent" ? `${v.name} (agent)` : v.name,
            recurrenceText(v),
            v.timezone ?? "—",
            String(v.enabled),
            v.status?.nextRun ?? "—",
            resultText(v),
          ]),
        ]),
        EXIT_SUCCESS,
      );
    });
}
