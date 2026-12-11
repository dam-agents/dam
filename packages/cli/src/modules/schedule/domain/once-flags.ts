import { localDateTimeIn } from "api-server-api";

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

export const SESSION_ID_VARIABLES = [
  "PLATFORM_SESSION_ID",
  "HARNESS_SESSION_ID",
  "CLAUDE_CODE_SESSION_ID",
  "CODEX_THREAD_ID",
  "PI_SESSION_ID",
  "HERMES_SESSION_ID",
] as const;

/* UNIT_BOUNDARY_DESCRIPTION: the calling Session's id, from the first variable holding one, in the order PLATFORM_SESSION_ENV_VARS lists them (comma-separated), else in the order the harnesses this platform runs set theirs. A blank variable holds none. */
export function callingSessionId(env: NodeJS.ProcessEnv): string | undefined {
  const listed = (env.PLATFORM_SESSION_ENV_VARS ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");
  const names = listed.length > 0 ? listed : SESSION_ID_VARIABLES;
  for (const name of names) {
    const value = env[name]?.trim();
    if (value) return value;
  }
  return undefined;
}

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
  const sessionId = named === undefined ? callingSessionId(env) : named.trim();
  if (!sessionId)
    throw new Error(
      `--in-session ${mode} needs the Session's id: pass --session <id>, or run it in a Session whose harness sets ${SESSION_ID_VARIABLES.join(", ")} or the variables PLATFORM_SESSION_ENV_VARS names`,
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
