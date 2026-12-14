import { localDateTimeIn } from "api-server-api";
import {
  callingSession,
  NO_CALLING_SESSION,
} from "../../shared/calling-session.js";

const AT_PATTERN = /^(\d{4}-\d{2}-\d{2})[ T]([01]\d|2[0-3]):([0-5]\d)$/;

export function parseAtFlag(value: string): string {
  const m = AT_PATTERN.exec(value.trim());
  if (!m) throw new Error(`--at must be "YYYY-MM-DD HH:MM", got "${value}"`);
  return `${m[1]}T${m[2]}:${m[3]}`;
}

export function localTimeIn(iso: string, timeZone: string): string {
  const { date, time } = localDateTimeIn(new Date(iso), timeZone);
  return `${date} ${time}`;
}

export type InSessionMode = "continue" | "report";

/* UNIT_BOUNDARY_DESCRIPTION: the Session a one-time task is tied to, by its platform Session id: the one --session names, else the calling Session's own. It only says where the task lands among the Agent's Sessions; the server decides whether the caller may schedule on the Agent at all, and the Agent's runtime runs the task fresh when the id names none of its Sessions. */
export function onceOriginOf(
  mode: InSessionMode | undefined,
  named: string | undefined,
  env: NodeJS.ProcessEnv,
): { sessionId: string; mode: InSessionMode } | undefined {
  if (mode === undefined) {
    if (named !== undefined)
      throw new Error("--session needs --in-session continue or report");
    return undefined;
  }
  const sessionId =
    named === undefined ? callingSession(env)?.sessionId : named.trim();
  if (!sessionId)
    throw new Error(
      `--in-session ${mode} needs the Session's id: pass --session <id>, or ${NO_CALLING_SESSION}`,
    );
  return { sessionId, mode };
}

export function recurringFlagsGiven(opts: {
  cron?: string;
  daily?: string;
  every?: string;
  rrule?: string;
  weekdays?: string;
  quietWindow: string[];
  sessionMode?: string;
  precheck?: string;
  precheckNone?: boolean;
}): string[] {
  return [
    opts.cron !== undefined && "--cron",
    opts.daily !== undefined && "--daily",
    opts.every !== undefined && "--every",
    opts.rrule !== undefined && "--rrule",
    opts.weekdays !== undefined && "--weekdays",
    opts.quietWindow.length > 0 && "--quiet-window",
    opts.sessionMode !== undefined && "--session-mode",
    opts.precheck !== undefined && "--precheck",
    opts.precheckNone === true && "--precheck-none",
  ].filter((f): f is string => typeof f === "string");
}
