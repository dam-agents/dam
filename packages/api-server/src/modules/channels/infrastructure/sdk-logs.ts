import type {
  LogLevel as SlackLogLevel,
  Logger as SlackLogger,
} from "@slack/bolt";
import type { LogLevel as ChatLogLevel, Logger as ChatLogger } from "chat";
import { getLogger } from "../../../core/logger.js";

const RANK = { debug: 0, info: 1, warn: 2, error: 3 } as const;

type Level = keyof typeof RANK;

export interface SdkLogger extends ChatLogger {
  setLevel(level: SlackLogLevel): void;
  getLevel(): SlackLogLevel;
  setName(name: string): void;
}

/* UNIT_BOUNDARY_DESCRIPTION: the logger the Slack and Telegram clients are
 * handed. Their own lines carry the error they were given, whose text repeats
 * what the provider said and the call behind it, so this one keeps the level
 * and that a line was written, and drops every argument. */
export function fixedTextLogger(
  name: string,
  at: ChatLogLevel = "info",
): SdkLogger & SlackLogger {
  let level: Level = at === "silent" ? "error" : at;
  const write = (writeAt: Level) => {
    if (RANK[writeAt] < RANK[level]) return;
    const log = getLogger();
    if (writeAt === "debug") log.debug({}, `${name}.sdk.debug`);
    if (writeAt === "info") log.info({}, `${name}.sdk.info`);
    if (writeAt === "warn") log.warn({}, `${name}.sdk.warn`);
    if (writeAt === "error") log.error({}, `${name}.sdk.error`);
  };
  const logger: SdkLogger & SlackLogger = {
    child: () => logger,
    debug: () => write("debug"),
    info: () => write("info"),
    warn: () => write("warn"),
    error: () => write("error"),
    setLevel: (next) => {
      const named = String(next);
      if (named in RANK) level = named as Level;
    },
    getLevel: () => level as SlackLogLevel,
    setName: () => {},
  };
  return logger;
}
