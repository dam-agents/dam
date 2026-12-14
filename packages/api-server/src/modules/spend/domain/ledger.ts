import type { SpendUnit } from "./units.js";

export interface CallAmounts {
  readonly costMicros: number;
  readonly uncachedInputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWrite5mTokens: number;
  readonly cacheWrite1hTokens: number;
  readonly webSearches: number;
  readonly calls: number;
  readonly estimatedCalls: number;
  readonly awaitingCalls: number;
  readonly durationMs: number;
}

export const AMOUNT_FIELDS = [
  "costMicros",
  "uncachedInputTokens",
  "outputTokens",
  "cacheReadTokens",
  "cacheWrite5mTokens",
  "cacheWrite1hTokens",
  "webSearches",
  "calls",
  "estimatedCalls",
  "awaitingCalls",
  "durationMs",
] as const satisfies readonly (keyof CallAmounts)[];

export interface SpendRow {
  readonly day: string;
  readonly payer: string;
  readonly ownerSub: string;
  readonly connectionId: string;
  readonly model: string;
  readonly sessionId: string;
  readonly callingAgentId: string;
  readonly provider: string;
  readonly unit: SpendUnit;
}

export type DayCounter =
  | {
      readonly scope: "agent";
      readonly day: string;
      readonly agentId: string;
      readonly unit: SpendUnit;
    }
  | {
      readonly scope: "owner";
      readonly day: string;
      readonly ownerSub: string;
      readonly unit: SpendUnit;
    }
  | {
      readonly scope: "connection";
      readonly day: string;
      readonly agentId: string;
      readonly connectionId: string;
    }
  | {
      readonly scope: "owner-connection";
      readonly day: string;
      readonly ownerSub: string;
      readonly connectionId: string;
    };

export const UNKNOWN_CONNECTION = "unknown";
// UNIT_BOUNDARY_DESCRIPTION: what a platform search is booked under in the ledger, where every entry names a Connection, a provider and a model. A platform search runs on the install's search key, not on a Connection, so these three names stand in for them and keep its cost apart from every model call's.
export const PLATFORM_SEARCH_CONNECTION = "platform-search";
export const PLATFORM_SEARCH_PROVIDER = "platform-search";
export const PLATFORM_SEARCH_MODEL = "web-search";
export const UNKNOWN_MODEL = "unknown";
export const NO_SESSION = "";

export function mapAmounts(
  value: (field: keyof CallAmounts) => number,
): CallAmounts {
  return {
    costMicros: value("costMicros"),
    uncachedInputTokens: value("uncachedInputTokens"),
    outputTokens: value("outputTokens"),
    cacheReadTokens: value("cacheReadTokens"),
    cacheWrite5mTokens: value("cacheWrite5mTokens"),
    cacheWrite1hTokens: value("cacheWrite1hTokens"),
    webSearches: value("webSearches"),
    calls: value("calls"),
    estimatedCalls: value("estimatedCalls"),
    awaitingCalls: value("awaitingCalls"),
    durationMs: value("durationMs"),
  };
}

export function amountsDelta(
  next: CallAmounts,
  previous: CallAmounts,
): CallAmounts {
  return mapAmounts((field) => next[field] - previous[field]);
}

export function isZero(amounts: CallAmounts): boolean {
  return AMOUNT_FIELDS.every((field) => amounts[field] === 0);
}

/* UNIT_BOUNDARY_DESCRIPTION: the day counters one ledger row moves. An Agent's counter counts the calls the Agent pays for and the calls it makes. So a sub-agent's call, which its parent pays for, moves the counters of both, and each of them once. */
export function dayCountersOf(row: SpendRow): readonly DayCounter[] {
  const agents =
    row.callingAgentId && row.callingAgentId !== row.payer
      ? [row.payer, row.callingAgentId]
      : [row.payer];
  return [
    ...agents.flatMap((agentId): DayCounter[] => [
      { scope: "agent", day: row.day, agentId, unit: row.unit },
      {
        scope: "connection",
        day: row.day,
        agentId,
        connectionId: row.connectionId,
      },
    ]),
    { scope: "owner", day: row.day, ownerSub: row.ownerSub, unit: row.unit },
    {
      scope: "owner-connection",
      day: row.day,
      ownerSub: row.ownerSub,
      connectionId: row.connectionId,
    },
  ];
}

export interface CallWindow {
  readonly fromAt: Date;
  readonly toAt: Date;
}

export function utcDay(at: Date): string {
  return at.toISOString().slice(0, 10);
}

export function daysBefore(day: string, days: number): string {
  const at = new Date(`${day}T00:00:00Z`);
  at.setUTCDate(at.getUTCDate() - days);
  return utcDay(at);
}
