import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "api-server-api";
import { Command } from "commander";
import { onceState, rruleToText } from "api-server-api";
import { localTimeIn } from "../domain/once-flags.js";
import { exitOnServiceError } from "../../shared/trpc/print.js";
import { describeScheduleError } from "../domain/errors.js";
import { EXIT_SUCCESS } from "../../shared/exit-codes.js";
import {
  resolveActiveHost,
  type TrpcCommandDeps,
} from "../../shared/preflight.js";
import { trpcCall } from "../../shared/trpc/classify.js";
import type { TrpcClient } from "../../shared/trpc/trpc-client.js";
import { printable } from "../../shared/printable.js";

export type ScheduleView = inferRouterOutputs<AppRouter>["schedules"]["get"];

export function scheduleInvalidMessage(e: unknown): string {
  return e instanceof Error ? e.message : "invalid schedule input";
}

export function getSchedule(trpc: TrpcClient, id: string) {
  return trpcCall(
    () => trpc.schedules.get.query({ id }),
    (_e, code) =>
      code === "NOT_FOUND" ? { kind: "schedule-not-found", id } : undefined,
  );
}

function renderSchedule(view: ScheduleView): string {
  const lines: string[] = [];
  lines.push(`ID:          ${view.id}`);
  lines.push(
    `Name:        ${view.createdBy === "agent" ? `${view.name} (agent)` : view.name}`,
  );
  if (view.type === "once") {
    const tz = view.timezone ?? "UTC";
    lines.push(`Runs:        once at ${localTimeIn(view.at ?? "", tz)} ${tz}`);
    lines.push(`State:       ${onceState(view.status)}`);
    lines.push(`Model:       ${view.model ?? "not set"}`);
  } else if (view.rrule !== null) {
    lines.push(`Recurrence:  ${rruleToText(view.rrule)}`);
    lines.push(`RRULE:       ${view.rrule}`);
    lines.push(`Timezone:    ${view.timezone ?? "—"}`);
    if (view.quietHours.length > 0) {
      const windows = view.quietHours
        .map(
          (q) => `${q.startTime}-${q.endTime}${q.enabled ? "" : " (disabled)"}`,
        )
        .join(", ");
      lines.push(`Quiet hours: ${windows}`);
    }
  } else {
    lines.push(`Cron:        ${view.cron ?? ""}`);
  }
  if (view.profile) lines.push(`Profile:     ${view.profile}`);
  if (view.precheck) lines.push(`Precheck:    ${view.precheck}`);
  lines.push(`Session:     ${view.sessionMode ?? "fresh"}`);
  lines.push(`Enabled:     ${view.enabled}`);
  lines.push(`Created by:  ${view.createdBy}`);
  if (view.status?.lastRun) lines.push(`Last run:    ${view.status.lastRun}`);
  if (view.status?.nextRun) lines.push(`Next run:    ${view.status.nextRun}`);
  if (view.status?.stopReason)
    lines.push(`Stopped:     ${view.status.stopReason}`);
  if (view.status?.lastResult) {
    lines.push(`Last result: ${view.status.lastResult}`);
  }
  if (view.precheck && view.status?.declinedCount) {
    const when = view.status.lastDeclinedAt
      ? `, last ${view.status.lastDeclinedAt}`
      : "";
    lines.push(
      `Declined:    ${view.status.declinedCount} since the last run${when}`,
    );
  }
  if (view.precheck && view.status?.lastPrecheckError) {
    const inARow =
      (view.status.precheckFailedCount ?? 0) > 1
        ? ` (${view.status.precheckFailedCount} times in a row)`
        : "";
    lines.push(
      `Precheck:    failed${inARow} — ${view.status.lastPrecheckError}`,
    );
  }
  return `${printable(lines.join("\n"), { lines: true })}\n`;
}

export function buildGetCommand(deps: TrpcCommandDeps): Command {
  return new Command("get")
    .description("Show one schedule, expanded")
    .argument("<schedule-id>", "Schedule id (from `dam schedule list`)")
    .option(
      "--server <url>",
      "override the configured server URL for this call",
    )
    .option("--json", "emit the raw schedule as JSON")
    .addHelpText(
      "after",
      "\nExamples:\n  dam schedule get sched-abc123\n  dam schedule get sched-abc123 --json\n",
    )
    .action(async (id: string, opts: { server?: string; json?: boolean }) => {
      const host = await resolveActiveHost(deps, opts.server);

      const result = await getSchedule(deps.buildTrpc(host), id);
      exitOnServiceError(result, host, describeScheduleError);

      if (opts.json) {
        process.stdout.write(`${JSON.stringify(result.value)}\n`);
      } else {
        process.stdout.write(renderSchedule(result.value));
      }
      process.exit(EXIT_SUCCESS);
    });
}
