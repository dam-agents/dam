import { Command, Option } from "commander";
import {
  buildRRule,
  detectTimezone,
  hasVisibleOccurrence,
} from "api-server-api";
import type { AgentService } from "../../agent/index.js";
import { resolveAgentOrExit } from "../../agent/commands/errors.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import { describeScheduleError, type ScheduleError } from "../domain/errors.js";
import type { Result } from "../../../result.js";
import { EXIT_INVALID_INPUT, EXIT_SUCCESS } from "../../shared/exit-codes.js";
import {
  resolveActiveHost,
  type TrpcCommandDeps,
} from "../../shared/preflight.js";
import { scheduleInvalidMessage } from "./get.js";
import { profileOrExit } from "./profile-ref.js";
import {
  buildPresetFromFlags,
  parseQuietWindow,
} from "../domain/recurrence-flags.js";
import {
  localTimeIn,
  onceOriginOf,
  parseAtFlag,
  recurringFlagsGiven,
  type InSessionMode,
} from "../domain/once-flags.js";
import { parseSettingFlags } from "../../shared/setting-flags.js";
import { printable } from "../../shared/printable.js";

interface CreateOpts {
  name: string;
  task: string;
  once?: boolean;
  at?: string;
  now?: boolean;
  harness?: string;
  model?: string;
  profile?: string;
  setting: string[];
  sessionTitle?: string;
  inSession?: InSessionMode;
  session?: string;
  cron?: string;
  daily?: string;
  every?: string;
  rrule?: string;
  weekdays?: string;
  timezone?: string;
  quietWindow: string[];
  precheck?: string;
  sessionMode?: "fresh" | "continuous";
  server?: string;
  json?: boolean;
}

export function buildCreateCommand(
  deps: TrpcCommandDeps & {
    createAgentService: (host: string) => AgentService;
  },
): Command {
  return new Command("create")
    .description(
      "Create a recurring schedule on an Agent (RRULE, or legacy UTC cron with --cron), or with --once a one-time task",
    )
    .argument("<agent>", "Agent Ref — name or 'agent-…' ID")
    .requiredOption("--name <name>", "schedule name")
    .requiredOption("--task <task>", "task prompt to run each tick")
    .option(
      "--once",
      "run the task exactly once, at --at or --now, in a fresh session unless --in-session ties it to one",
    )
    .option(
      "--at <YYYY-MM-DD HH:MM>",
      "with --once: the local time (in --timezone) to run at",
    )
    .option("--now", "with --once: run immediately")
    .addOption(
      new Option(
        "--in-session <mode>",
        "with --once: continue runs the task as a new turn in a Session, report runs it fresh and hands the result back to that Session",
      ).choices(["continue", "report"]),
    )
    .option(
      "--session <id>",
      "with --in-session: the Session's id (default: the calling Session's, from $PLATFORM_SESSION_ID or the variable its harness sets)",
    )
    .option(
      "--session-title <title>",
      "title of the Sessions it opens, shown instead of the one the harness derives",
    )
    .option(
      "--profile <name-or-id>",
      "run it on one of your profiles, by name or id; replaces --harness, --model and --setting",
    )
    .option(
      "--harness <name>",
      "harness its sessions run on, one the agent carries (default: the agent's)",
    )
    .option(
      "--model <model>",
      "model its sessions run on, named with its provider as <provider>/<model id> (default: the agent's)",
    )
    .option(
      "--setting <id=value>",
      "a per-session setting of the harness, e.g. effort=high (repeatable)",
      (v: string, acc: string[]) => [...acc, v],
      [] as string[],
    )
    .option(
      "--cron <expr>",
      "legacy: a 5-field cron expression, always in UTC (mutually exclusive with --daily/--every/--rrule/--weekdays/--timezone/--quiet-window)",
    )
    .option("--daily <HH:MM>", "run daily at HH:MM (24h)")
    .option("--every <interval>", "run every N minutes (Nm) or hours (Nh)")
    .option(
      "--rrule <body>",
      "raw RFC 5545 RRULE body (mutually exclusive with --daily/--every/--weekdays)",
    )
    .option(
      "--weekdays <days>",
      "limit --daily/--every to these days, e.g. MO,WE,FR",
    )
    .option("--timezone <tz>", "IANA timezone (default: host zone)")
    .option(
      "--quiet-window <HH:MM-HH:MM>",
      "suppress fires inside this daily window (repeatable)",
      (v: string, acc: string[]) => [...acc, v],
      [] as string[],
    )
    .addOption(
      new Option(
        "--session-mode <mode>",
        "session strategy each tick (default: fresh)",
      ).choices(["fresh", "continuous"]),
    )
    .option(
      "--precheck <command>",
      "shell command run in the workspace before each fire; exit 0 runs, exit 1 skips this occurrence, any other exit means the check broke and the task runs anyway",
    )
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit the created schedule as JSON")
    .addHelpText(
      "after",
      "\nExamples:\n" +
        "  dam schedule create my-agent --name nightly --task 'Check dashboards' --daily 22:00\n" +
        "  dam schedule create my-agent --name standup --task 'Summarize' --every 30m --weekdays MO,WE,FR --quiet-window 22:00-06:00\n" +
        "  dam schedule create my-agent --name custom --task 'Run' --rrule 'FREQ=WEEKLY;BYDAY=MO;BYHOUR=7;BYMINUTE=0'\n" +
        "  dam schedule create my-agent --name notes --task 'Prepare release notes' --once --at '2026-10-01 08:30'\n" +
        "  dam schedule create my-agent --name export --task 'Run the export' --once --now\n" +
        "  dam schedule create my-agent --name check-back --task 'Check the deploy' --once --at '2026-10-01 09:00' --in-session continue\n",
    )
    .action(async (ref: string, opts: CreateOpts) => {
      let at: string | undefined;
      let origin: ReturnType<typeof onceOriginOf>;
      if (opts.once) {
        const conflicting = recurringFlagsGiven(opts);
        if (conflicting.length > 0) {
          process.stderr.write(
            `error: --once does not take ${conflicting.join(", ")}\n`,
          );
          process.exit(EXIT_INVALID_INPUT);
        }
        if ((opts.at === undefined) === (opts.now !== true)) {
          process.stderr.write(
            "error: --once needs exactly one of --at or --now\n",
          );
          process.exit(EXIT_INVALID_INPUT);
        }
        try {
          at = opts.at === undefined ? undefined : parseAtFlag(opts.at);
          origin = onceOriginOf(opts.inSession, opts.session, process.env);
        } catch (e) {
          process.stderr.write(`error: ${(e as Error).message}\n`);
          process.exit(EXIT_INVALID_INPUT);
        }
      } else if (
        opts.at !== undefined ||
        opts.now ||
        opts.inSession !== undefined ||
        opts.session !== undefined
      ) {
        process.stderr.write(
          "error: --at, --now, --in-session and --session need --once\n",
        );
        process.exit(EXIT_INVALID_INPUT);
      }
      let settings: Record<string, string> | undefined;
      try {
        settings = parseSettingFlags(opts.setting);
      } catch (e) {
        process.stderr.write(`error: ${(e as Error).message}\n`);
        process.exit(EXIT_INVALID_INPUT);
      }
      const inline = {
        ...(opts.harness ? { harness: opts.harness } : {}),
        ...(opts.model ? { model: opts.model } : {}),
        ...(settings ? { settings } : {}),
      };
      if (opts.profile !== undefined && Object.keys(inline).length > 0) {
        process.stderr.write(
          "error: --profile names a profile instead of a harness, model or setting; pass one or the other\n",
        );
        process.exit(EXIT_INVALID_INPUT);
      }
      const host = await resolveActiveHost(deps, opts.server);
      const profile = await profileOrExit(deps, host, opts.profile);
      const choices = {
        ...(profile !== null ? { profile } : inline),
        ...(opts.sessionTitle ? { sessionTitle: opts.sessionTitle } : {}),
      };

      const agent = await resolveAgentOrExit(
        deps.createAgentService(host),
        ref,
        host,
      );

      if (opts.once) {
        const timezone = opts.timezone ?? detectTimezone();
        const created = await trpcCall(
          () =>
            deps.buildTrpc(host).schedules.createOnce.mutate({
              name: opts.name,
              agentId: agent.id,
              task: opts.task,
              timezone,
              ...(at ? { at } : {}),
              ...choices,
              ...(origin ? { origin } : {}),
            }),
          (e, code) =>
            code === "BAD_REQUEST"
              ? { kind: "invalid-input", message: scheduleInvalidMessage(e) }
              : undefined,
        );
        exitOnServiceError(created, host, describeScheduleError);
        if (opts.json) {
          process.stdout.write(`${JSON.stringify(created.value)}\n`);
        } else {
          const fireAt = created.value.at ?? "";
          process.stdout.write(
            `✓ Created one-time schedule ${created.value.id} (${printable(created.value.name)}) on ${ref}, running at ${localTimeIn(fireAt, timezone)} ${timezone} (${fireAt}).\n`,
          );
        }
        process.exit(EXIT_SUCCESS);
      }

      const recurring = {
        name: opts.name,
        agentId: agent.id,
        task: opts.task,
        ...(opts.sessionMode ? { sessionMode: opts.sessionMode } : {}),
        ...(opts.precheck ? { precheck: opts.precheck } : {}),
        ...choices,
      };
      const report = (
        made: Result<{ id: string; name: string }, ScheduleError>,
      ): never => {
        exitOnServiceError(made, host, describeScheduleError);
        if (opts.json) {
          process.stdout.write(`${JSON.stringify(made.value)}\n`);
        } else {
          process.stdout.write(
            `✓ Created schedule ${made.value.id} (${printable(made.value.name)}) on ${ref}.\n`,
          );
        }
        return process.exit(EXIT_SUCCESS);
      };

      if (opts.cron !== undefined) {
        const zoned = [
          opts.daily !== undefined && "--daily",
          opts.every !== undefined && "--every",
          opts.rrule !== undefined && "--rrule",
          opts.weekdays !== undefined && "--weekdays",
          opts.timezone !== undefined && "--timezone",
          opts.quietWindow.length > 0 && "--quiet-window",
        ].filter((f): f is string => typeof f === "string");
        if (zoned.length > 0) {
          process.stderr.write(
            `error: --cron is UTC-only and does not take ${zoned.join(", ")}; use --daily, --every or --rrule with --timezone to schedule in a local zone\n`,
          );
          process.exit(EXIT_INVALID_INPUT);
        }
        const cron = opts.cron;
        return report(
          await trpcCall(
            () =>
              deps
                .buildTrpc(host)
                .schedules.createCron.mutate({ ...recurring, cron }),
            (e, code) =>
              code === "BAD_REQUEST"
                ? { kind: "invalid-input", message: scheduleInvalidMessage(e) }
                : undefined,
          ),
        );
      }

      let rrule: string;
      let quietHours;
      try {
        rrule = buildRRule(
          buildPresetFromFlags({
            daily: opts.daily,
            every: opts.every,
            rrule: opts.rrule,
            weekdays: opts.weekdays,
          }),
        );
        quietHours = opts.quietWindow.map(parseQuietWindow);
      } catch (e) {
        process.stderr.write(`error: ${(e as Error).message}\n`);
        process.exit(EXIT_INVALID_INPUT);
      }
      const timezone = opts.timezone ?? detectTimezone();

      if (!hasVisibleOccurrence(rrule, timezone, quietHours)) {
        process.stderr.write(
          "error: quiet hours cover every scheduled occurrence — this schedule would never fire\n",
        );
        process.exit(EXIT_INVALID_INPUT);
      }

      return report(
        await trpcCall(
          () =>
            deps.buildTrpc(host).schedules.createRRule.mutate({
              ...recurring,
              rrule,
              timezone,
              quietHours,
            }),
          (e, code) =>
            code === "BAD_REQUEST"
              ? { kind: "invalid-input", message: scheduleInvalidMessage(e) }
              : undefined,
        ),
      );
    });
}
