import { TRPCError } from "@trpc/server";
import {
  TELEMETRY_MAX_SINCE_HOURS,
  type CallContext,
  type MetricsQuery,
  type MetricsService,
  type TelemetryInvocationTurnsQuery,
  type TelemetryInvocationTurnsResult,
  type TelemetryService,
  type TelemetrySpan,
  type TelemetryTurnQuery,
  type TelemetryTurnResult,
  type TelemetryTurnsQuery,
  type TelemetryTurnsResult,
  type TurnSummary,
} from "api-server-api";

import {
  attachLogsToSpans,
  type UnattachedLog,
} from "../domain/attach-logs.js";
import {
  BOUNDARY_DEBOUNCE_MS,
  groupIntoTurns,
  summariseRun,
} from "../domain/group-turns.js";

export const TELEMETRY_DISABLED_REASON =
  "The telemetry backend is not enabled on this deployment, so agent traces and logs are not recorded here.";

export interface TelemetryWindow {
  hours?: number;
  fromIso?: string;
  toIso?: string;
  sessionId?: string;
  invocationIds?: readonly string[];
}

export interface TelemetryLogFilter extends TelemetryWindow {
  promptId?: string;
  routerCallsWithin?: { fromIso: string; toIso: string };
}

const shiftIso = (iso: string, deltaMs: number): string => {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? iso : new Date(ms + deltaMs).toISOString();
};

const END_TRUNCATION_MS = 1;
export const TELEMETRY_INVOCATION_ROWS = 20_000;

/**
 * UNIT_BOUNDARY_DESCRIPTION: the window one turn is read through. The listing
 * reports a turn's end at millisecond precision while the store keeps
 * nanoseconds, so a half-open window ending exactly there drops the turn's own
 * last record; every window therefore runs one millisecond past the end it was
 * given, which reaches that record and nothing later — turns are cut seconds
 * apart. A turn addressed by its prompt id is padded further, by the marker
 * slack on both sides: the id already narrows the records to the one turn, so
 * the padding cannot admit a neighbour's, and what it admits is the turn's own
 * root span, which opens a few milliseconds before the first record.
 */
export function turnWindow(query: TelemetryTurnQuery): TelemetryWindow {
  const markerPadMs = query.promptId === undefined ? 0 : BOUNDARY_DEBOUNCE_MS;
  return {
    fromIso: shiftIso(query.from, -markerPadMs),
    toIso: shiftIso(query.to, markerPadMs + END_TRUNCATION_MS),
    ...(query.sessionId === undefined ? {} : { sessionId: query.sessionId }),
    ...(query.invocationId === undefined
      ? {}
      : { invocationIds: [query.invocationId] }),
  };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: what an export will contain, split from the rows
 * themselves so the caller can say how the export ends before any of it goes
 * out: `truncated` says the store held at least `limit` rows, and `rows` hands
 * them over one at a time, oldest first.
 */
export interface TelemetryExport<T> {
  truncated: boolean;
  rows: AsyncIterable<T>;
}

export interface TelemetryEvent {
  at: string;
  body: string;
  severity: string;
  sessionId: string;
  traceId: string;
  attributes: Record<string, string>;
}

export interface TraceSpan {
  at: string;
  traceId: string;
  spanId: string;
  parentSpanId: string;
  name: string;
  kind: string;
  serviceName: string;
  durationMs: number;
  statusCode: string;
  statusMessage: string;
  attributes: Record<string, string>;
}

export interface MetricsReader {
  modelsRanBy(
    agentIds: readonly string[],
    window: TelemetryWindow,
  ): Promise<string[]>;
  contextPerCall(
    agentIds: readonly string[],
    window: TelemetryWindow,
    limit: number,
  ): Promise<CallContext[]>;
  telemetryEvents(
    agentIds: readonly string[],
    window: TelemetryWindow,
    limit: number,
  ): Promise<TelemetryEvent[]>;
  sessionResolves(
    agentIds: readonly string[],
    window: TelemetryWindow,
  ): Promise<boolean>;
  traceSpans(
    agentIds: readonly string[],
    window: TelemetryWindow,
    limit: number,
  ): Promise<TraceSpan[]>;
}

export interface TelemetryReader {
  sessionSpans(
    agentIds: readonly string[],
    window: TelemetryWindow,
    limit: number,
  ): Promise<TelemetrySpan[]>;
  logRecords(
    agentIds: readonly string[],
    filter: TelemetryLogFilter,
    limit: number,
  ): Promise<UnattachedLog[]>;
  exportSpans(
    agentIds: readonly string[],
    window: TelemetryWindow,
    limit: number,
    abort: AbortSignal,
  ): Promise<TelemetryExport<TelemetrySpan>>;
  exportLogs(
    agentIds: readonly string[],
    filter: TelemetryLogFilter,
    limit: number,
    abort: AbortSignal,
  ): Promise<TelemetryExport<UnattachedLog>>;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the one rule that decides which agents a caller may
 * read telemetry for, so every transport resolves the same set. The readable
 * set is the caller's live agents unioned with the ones the owner table still
 * remembers — a deleted agent stays readable while the store retains it —
 * intersected with the key's granted scope, then narrowed to one agent when the
 * caller named one. The narrowing yields an empty allowlist for an agent the
 * caller cannot read, which the caller turns into no rows without a query.
 */
export function scopeOwnedAgentIds(input: {
  liveIds: readonly string[];
  registeredIds: readonly string[];
  granted: readonly string[] | "*";
  agentId?: string;
}): string[] {
  const owned = [...new Set([...input.liveIds, ...input.registeredIds])];
  const scoped =
    input.granted === "*"
      ? owned
      : owned.filter((id) => input.granted.includes(id));
  if (input.agentId === undefined) return scoped;
  return scoped.includes(input.agentId) ? [input.agentId] : [];
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: session housekeeping records — a connection
 * opening, a sweep — are not an exchange, and listing them as turns puts rows
 * in front of the reader that no message in the conversation corresponds to.
 */
export function isExchange(turn: TurnSummary): boolean {
  return turn.calls > 0 || turn.spanCount > 0 || turn.errorCount > 0;
}

export function newestTurns(
  turns: readonly TurnSummary[],
  limit: number,
): TurnSummary[] {
  return turns.slice(Math.max(0, turns.length - limit));
}

function groupByInvocation<T extends { invocationId: string | null }>(
  rows: readonly T[],
): Map<string, T[]> {
  const byId = new Map<string, T[]>();
  for (const row of rows) {
    const id = row.invocationId;
    if (id === null) continue;
    const bucket = byId.get(id);
    if (bucket === undefined) byId.set(id, [row]);
    else bucket.push(row);
  }
  return byId;
}

export function createTelemetryService(deps: {
  reader: TelemetryReader;
  ownedAgentIds: () => Promise<readonly string[]>;
  isLiveOwnedAgent: (agentId: string) => Promise<boolean>;
  isRegisteredAgent: (agentId: string) => Promise<boolean>;
  granted: readonly string[] | "*";
}): TelemetryService {
  async function readableIds(agentId: string | undefined): Promise<string[]> {
    if (agentId === undefined) return [...(await deps.ownedAgentIds())];
    if (agentId.includes("\u0000")) return [];
    const [live, registered] = await Promise.all([
      deps.isLiveOwnedAgent(agentId),
      deps.isRegisteredAgent(agentId),
    ]);
    return scopeOwnedAgentIds({
      liveIds: live ? [agentId] : [],
      registeredIds: registered ? [agentId] : [],
      granted: deps.granted,
      agentId,
    });
  }

  return {
    async turns(query: TelemetryTurnsQuery): Promise<TelemetryTurnsResult> {
      const ids = await readableIds(query.agentId);
      if (ids.length === 0) {
        return { available: true, turns: [], truncated: false };
      }

      const window: TelemetryWindow = {
        hours: query.sinceHours,
        sessionId: query.sessionId,
      };
      const [logs, spans] = await Promise.all([
        deps.reader.logRecords(ids, window, query.logLimit),
        deps.reader.sessionSpans(ids, window, query.spanLimit),
      ]);

      const grouped = groupIntoTurns(logs, spans).filter(isExchange);
      return {
        available: true,
        turns: newestTurns(grouped, query.limit),
        truncated:
          grouped.length > query.limit ||
          logs.length >= query.logLimit ||
          spans.length >= query.spanLimit,
      };
    },

    async turn(query: TelemetryTurnQuery): Promise<TelemetryTurnResult> {
      const ids = await readableIds(query.agentId);
      const window = turnWindow(query);
      const recordFilter: TelemetryLogFilter =
        query.promptId === undefined
          ? window
          : {
              ...window,
              promptId: query.promptId,
              routerCallsWithin: {
                fromIso: query.from,
                toIso: shiftIso(query.to, END_TRUNCATION_MS),
              },
            };
      const [logs, spans] =
        ids.length === 0
          ? [[] as UnattachedLog[], [] as TelemetrySpan[]]
          : await Promise.all([
              deps.reader.logRecords(ids, recordFilter, query.logLimit),
              deps.reader.sessionSpans(ids, window, query.spanLimit),
            ]);

      const startedMs = Date.parse(query.from);
      const endedMs = Date.parse(query.to);
      return {
        available: true,
        turn: {
          turnId: query.promptId ?? query.from,
          promptId: query.promptId ?? null,
          startedAt: query.from,
          durationMs:
            Number.isNaN(startedMs) || Number.isNaN(endedMs)
              ? 0
              : Math.max(0, endedMs - startedMs),
          spans,
          logs: attachLogsToSpans(spans, logs),
          spansTruncated: spans.length >= query.spanLimit,
          logsTruncated: logs.length >= query.logLimit,
        },
      };
    },

    async invocationTurns(
      query: TelemetryInvocationTurnsQuery,
    ): Promise<TelemetryInvocationTurnsResult> {
      const ids = await readableIds(undefined);
      if (ids.length === 0) {
        return { available: true, turns: {}, truncatedIds: [] };
      }

      const window: TelemetryWindow = {
        hours: TELEMETRY_MAX_SINCE_HOURS,
        invocationIds: query.ids,
      };
      const [logs, spans] = await Promise.all([
        deps.reader.logRecords(ids, window, TELEMETRY_INVOCATION_ROWS),
        deps.reader.sessionSpans(ids, window, TELEMETRY_INVOCATION_ROWS),
      ]);

      const logsById = groupByInvocation(logs);
      const spansById = groupByInvocation(spans);
      const turns: Record<string, TurnSummary> = {};
      for (const id of query.ids) {
        const run = summariseRun(
          id,
          logsById.get(id) ?? [],
          spansById.get(id) ?? [],
        );
        if (run) turns[id] = run;
      }
      const capped =
        logs.length >= TELEMETRY_INVOCATION_ROWS ||
        spans.length >= TELEMETRY_INVOCATION_ROWS;
      return {
        available: true,
        turns,
        truncatedIds: capped ? [...new Set(query.ids)] : [],
      };
    },
  };
}

export function createDisabledTelemetryService(): TelemetryService {
  const unavailable = {
    available: false,
    reason: TELEMETRY_DISABLED_REASON,
  } as const;
  return {
    turns: async () => unavailable,
    turn: async () => unavailable,
    invocationTurns: async () => unavailable,
  };
}

export function createMetricsService(deps: {
  reader: Pick<MetricsReader, "contextPerCall">;
  listOwnedAgentIds: () => Promise<readonly string[]>;
}): MetricsService {
  return {
    async overview(query: MetricsQuery) {
      const owned = await deps.listOwnedAgentIds();
      const ids = query.agentId
        ? owned.includes(query.agentId)
          ? [query.agentId]
          : []
        : [...owned];
      if (ids.length === 0) return { contextPerCall: [] };
      const contextPerCall = await deps.reader.contextPerCall(
        ids,
        { hours: query.sinceHours, sessionId: query.sessionId },
        query.limit,
      );
      return { contextPerCall };
    },
  };
}

export function createDisabledMetricsService(): MetricsService {
  const fail = async (): Promise<never> => {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Agent metrics backend is not enabled on this deployment.",
    });
  };
  return { overview: fail };
}
