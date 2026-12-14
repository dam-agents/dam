import type {
  LogLevel as SlackLogLevel,
  Logger as SlackLogger,
} from "@slack/bolt";
import type { LogLevel as ChatLogLevel, Logger as ChatLogger } from "chat";
import { getLogger } from "../../../core/logger.js";

const RANK = { debug: 0, info: 1, warn: 2, error: 3, silent: 4 } as const;

type Level = keyof typeof RANK;

const CODE = /^[a-z][a-z0-9_]{0,63}$/;

export interface SdkLogger extends ChatLogger {
  setLevel(level: SlackLogLevel): void;
  getLevel(): SlackLogLevel;
  setName(name: string): void;
}

export interface FixedTextLoggerOptions {
  level?: ChatLogLevel;
  /* UNIT_BOUNDARY_DESCRIPTION: the SDK's own fixed event names, each mapped to
   * the platform event that reports the same failure. A message that matches
   * none of them is that client's own line and stays generic. */
  events?: Record<string, string>;
}

/* UNIT_BOUNDARY_DESCRIPTION: the code or the HTTP status an error carries, kept
 * only in a shape a provider mints them in: a short lower-case identifier, or a
 * number from the failure range. Everything else the error holds is its own
 * text. */
function recognizedFailure(args: readonly unknown[]): {
  code?: string;
  status?: number;
} {
  for (const arg of args) {
    if (arg === null || typeof arg !== "object") continue;
    const held = arg as {
      code?: unknown;
      status?: unknown;
      statusCode?: unknown;
      error_code?: unknown;
      data?: { error?: unknown };
    };
    for (const value of [held.data?.error, held.code]) {
      if (typeof value === "string" && CODE.test(value)) return { code: value };
    }
    for (const value of [held.status, held.statusCode, held.error_code]) {
      if (typeof value === "number" && value >= 400 && value < 600) {
        return { status: value };
      }
    }
  }
  return {};
}

/* UNIT_BOUNDARY_DESCRIPTION: the logger the Slack and Telegram clients are
 * handed. Their own lines carry the error they were given, whose text repeats
 * what the provider said and the call behind it, so this one keeps the level,
 * the event that names the operation, and a recognized code or status when one
 * comes with the error. */
export function fixedTextLogger(
  name: string,
  opts: FixedTextLoggerOptions = {},
): SdkLogger & SlackLogger {
  let level: Level = opts.level ?? "info";
  const write = (
    writeAt: Exclude<Level, "silent">,
    args: readonly unknown[],
  ) => {
    if (RANK[writeAt] < RANK[level]) return;
    const sdkEvent = typeof args[0] === "string" ? args[0] : "";
    const event = opts.events?.[sdkEvent] ?? `${name}.sdk.${writeAt}`;
    getLogger()[writeAt](recognizedFailure(args), event);
  };
  const logger: SdkLogger & SlackLogger = {
    child: () => logger,
    debug: (...args: unknown[]) => write("debug", args),
    info: (...args: unknown[]) => write("info", args),
    warn: (...args: unknown[]) => write("warn", args),
    error: (...args: unknown[]) => write("error", args),
    setLevel: (next) => {
      const named = String(next);
      if (named in RANK) level = named as Level;
    },
    getLevel: () => level as SlackLogLevel,
    setName: () => {},
  };
  return logger;
}
