import { Command } from "commander";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import { describeScheduleError } from "../domain/errors.js";
import { EXIT_SUCCESS } from "../../shared/exit-codes.js";
import {
  resolveActiveHost,
  type TrpcCommandDeps,
} from "../../shared/preflight.js";
import { getSchedule } from "./get.js";

export function buildToggleCommand(
  deps: TrpcCommandDeps,
  enable: boolean,
): Command {
  const verb = enable ? "enable" : "disable";
  return new Command(verb)
    .description(
      `${enable ? "Enable" : "Disable"} a schedule (idempotent — a no-op if already ${verb}d)`,
    )
    .argument("<schedule-id>", "Schedule id (from `dam schedule list`)")
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit the resulting schedule as JSON")
    .addHelpText("after", `\nExamples:\n  dam schedule ${verb} sched-abc123\n`)
    .action(async (id: string, opts: { server?: string; json?: boolean }) => {
      const host = await resolveActiveHost(deps, opts.server);
      const trpc = deps.buildTrpc(host);

      const current = await getSchedule(trpc, id);
      exitOnServiceError(current, host, describeScheduleError);

      if (current.value.enabled === enable) {
        if (opts.json) {
          process.stdout.write(`${JSON.stringify(current.value)}\n`);
        } else {
          process.stdout.write(`Schedule ${id} is already ${verb}d.\n`);
        }
        process.exit(EXIT_SUCCESS);
      }

      const result = await trpcCall(
        () => trpc.schedules.toggle.mutate({ id, enabled: enable }),
        (_e, code) =>
          code === "NOT_FOUND" ? { kind: "schedule-not-found", id } : undefined,
      );
      exitOnServiceError(result, host, describeScheduleError);

      if (opts.json) {
        process.stdout.write(`${JSON.stringify(result.value)}\n`);
      } else {
        process.stdout.write(`✓ ${enable ? "Enabled" : "Disabled"} ${id}.\n`);
      }
      process.exit(EXIT_SUCCESS);
    });
}
