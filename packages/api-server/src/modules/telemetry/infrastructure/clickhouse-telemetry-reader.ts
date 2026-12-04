import type { ClickHouseClient, Row } from "@clickhouse/client";
import type { ClickHouseSettings } from "@clickhouse/client";
import type { TelemetrySpan } from "api-server-api";

import { clampToDateTime64 } from "../../../core/clickhouse-time-bound.js";
import type { UnattachedLog } from "../domain/attach-logs.js";
import type {
  TelemetryExport,
  TelemetryLogFilter,
  TelemetryReader,
  TelemetryWindow,
} from "../services/telemetry-service.js";

const OWNER = "ResourceAttributes['platform.agent.id']";
const INVOCATION = "ResourceAttributes['platform.invocation.id']";

const MAX_EXECUTION_SECONDS = 20;
const MAX_ROWS_TO_READ = 200_000_000;

const readGuards = {
  max_execution_time: MAX_EXECUTION_SECONDS,
  max_rows_to_read: String(MAX_ROWS_TO_READ),
  read_overflow_mode: "throw",
} as const;

const exportGuards = {
  ...readGuards,
  readonly: "2",
  cancel_http_readonly_queries_on_client_close: 1,
} as const;

function windowClauses(w: TelemetryWindow): string[] {
  return [
    ...(w.invocationIds === undefined
      ? []
      : [`${INVOCATION} IN {invocationIds:Array(String)}`]),
    ...(w.hours === undefined
      ? []
      : ["Timestamp >= now() - toIntervalHour({hours:UInt32})"]),
    ...(w.fromIso === undefined
      ? []
      : ["Timestamp >= parseDateTime64BestEffort({fromIso:String}, 9)"]),
    ...(w.toIso === undefined
      ? []
      : ["Timestamp < parseDateTime64BestEffort({toIso:String}, 9)"]),
  ];
}

const MODEL_CALL_BODY = "platform.model_call";

export const ownedSpans = (w: TelemetryWindow): string =>
  [
    `${OWNER} IN {agentIds:Array(String)}`,
    ...windowClauses(w),
    ...(w.sessionId === undefined
      ? []
      : ["SpanAttributes['session.id'] = {sessionId:String}"]),
  ].join("\n  AND ");

export const ownedLogs = (f: TelemetryLogFilter): string =>
  [
    `${OWNER} IN {agentIds:Array(String)}`,
    ...windowClauses(f),
    ...(f.traceId === undefined ? [] : ["TraceId = {traceId:String}"]),
    ...(f.sessionId === undefined
      ? []
      : ["LogAttributes['session.id'] = {sessionId:String}"]),
    ...(f.promptId === undefined
      ? []
      : [
          f.routerCallsWithin === undefined
            ? "LogAttributes['prompt.id'] = {promptId:String}"
            : `(LogAttributes['prompt.id'] = {promptId:String}
   OR (Body = '${MODEL_CALL_BODY}'
     AND Timestamp >= parseDateTime64BestEffort({callsFromIso:String}, 9)
     AND Timestamp < parseDateTime64BestEffort({callsToIso:String}, 9)))`,
        ]),
    ...(f.event === undefined ? [] : ["Body = {event:String}"]),
    ...(f.contains === undefined
      ? []
      : [
          `(positionCaseInsensitiveUTF8(Body, {contains:String}) > 0
   OR arrayExists(v -> positionCaseInsensitiveUTF8(v, {contains:String}) > 0, mapValues(LogAttributes)))`,
        ]),
  ].join("\n  AND ");

const windowParams = (agentIds: readonly string[], w: TelemetryWindow) => ({
  agentIds,
  ...(w.invocationIds === undefined ? {} : { invocationIds: w.invocationIds }),
  ...(w.hours === undefined ? {} : { hours: w.hours }),
  ...(w.fromIso === undefined ? {} : { fromIso: clampToDateTime64(w.fromIso) }),
  ...(w.toIso === undefined ? {} : { toIso: clampToDateTime64(w.toIso) }),
  ...(w.sessionId === undefined ? {} : { sessionId: w.sessionId }),
});

const logParams = (agentIds: readonly string[], f: TelemetryLogFilter) => ({
  ...windowParams(agentIds, f),
  ...(f.traceId === undefined ? {} : { traceId: f.traceId }),
  ...(f.promptId === undefined ? {} : { promptId: f.promptId }),
  ...(f.routerCallsWithin === undefined
    ? {}
    : {
        callsFromIso: clampToDateTime64(f.routerCallsWithin.fromIso),
        callsToIso: clampToDateTime64(f.routerCallsWithin.toIso),
      }),
  ...(f.event === undefined ? {} : { event: f.event }),
  ...(f.contains === undefined ? {} : { contains: f.contains }),
});

const n = (v: unknown): number => Number(v ?? 0);
const s = (v: unknown): string => String(v ?? "");

const CLICKHOUSE_NAIVE =
  /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}(?:\.\d+)?)$/;

export const toIsoUtc = (v: unknown): string => {
  const raw = s(v).trim();
  if (raw === "") return raw;
  const naive = CLICKHOUSE_NAIVE.exec(raw);
  return naive ? `${naive[1]}T${naive[2]}Z` : raw;
};
const attrs = (v: unknown): Record<string, string> =>
  v !== null && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(
        Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, s(x)]),
      )
    : {};
const nullable = (v: unknown): string | null => {
  const value = s(v);
  return value === "" ? null : value;
};

type RawRow = Record<string, unknown>;

const spanFrom = (x: RawRow): TelemetrySpan => ({
  spanId: s(x.spanId),
  parentSpanId: s(x.parentSpanId),
  traceId: s(x.traceId),
  name: s(x.name),
  kind: s(x.kind),
  service: s(x.service),
  startedAt: toIsoUtc(x.startedAt),
  durationMs: n(x.durationNs) / 1e6,
  statusCode: s(x.statusCode),
  statusMessage: s(x.statusMessage),
  agentId: s(x.agentId),
  invocationId: nullable(x.invocationId),
  attributes: attrs(x.attributes),
});

const logFrom = (x: RawRow): UnattachedLog => ({
  at: toIsoUtc(x.at),
  spanId: s(x.spanId),
  traceId: s(x.traceId),
  event: s(x.event),
  severity: s(x.severity),
  service: s(x.service),
  agentId: s(x.agentId),
  invocationId: nullable(x.invocationId),
  attributes: attrs(x.attributes),
});

const spanSelect = (window: TelemetryWindow): string => `SELECT
           SpanId AS spanId,
           ParentSpanId AS parentSpanId,
           TraceId AS traceId,
           toString(SpanName) AS name,
           toString(SpanKind) AS kind,
           toString(ServiceName) AS service,
           Timestamp AS startedAt,
           Duration AS durationNs,
           toString(StatusCode) AS statusCode,
           StatusMessage AS statusMessage,
           ${OWNER} AS agentId,
           ${INVOCATION} AS invocationId,
           SpanAttributes AS attributes
         FROM otel_traces
         WHERE ${ownedSpans(window)}`;

const logSelect = (filter: TelemetryLogFilter): string => `SELECT
           Timestamp AS at,
           SpanId AS spanId,
           TraceId AS traceId,
           Body AS event,
           toString(SeverityText) AS severity,
           toString(ServiceName) AS service,
           ${OWNER} AS agentId,
           ${INVOCATION} AS invocationId,
           LogAttributes AS attributes
         FROM otel_logs
         WHERE ${ownedLogs(filter)}`;

const cappedAscending = (
  select: string,
  timestampAlias: string,
): string => `SELECT * FROM (
  SELECT *, row_number() OVER (ORDER BY ${timestampAlias} DESC) AS ord
  FROM (
${select}
         ORDER BY Timestamp DESC
         LIMIT {limit:UInt32}
  )
)
ORDER BY ord DESC`;

/**
 * UNIT_BOUNDARY_DESCRIPTION: the read path over the store. Every read takes the
 * newest rows of its window under the cap and hands them out oldest first, with
 * the order and the cap both in the query: the rows are ranked in the order the
 * store returned them and emitted by that rank, which reverses the ranking
 * exactly and never holds a result to reverse it. The ranking is the store's
 * work over at most the cap, so the store holds the capped set while the
 * api-server holds one record. The first row of that ranking carries the number
 * of rows the cap returned, so an export learns whether the cap bound without a
 * second query. An export reads the rows as the store produces them and closes
 * the store's result set when the caller stops reading, whether it stopped on
 * its own or because its request was cancelled.
 */
export function createClickhouseTelemetryReader(
  client: ClickHouseClient,
): TelemetryReader {
  const raw = async function* (
    query: string,
    query_params: Record<string, unknown>,
    settings: ClickHouseSettings,
    abort?: AbortSignal,
  ): AsyncGenerator<RawRow> {
    abort?.throwIfAborted();
    const rs = await client.query({
      query,
      query_params,
      abort_signal: abort,
      format: "JSONEachRow",
      clickhouse_settings: settings,
    });
    const close = () => rs.close();
    abort?.addEventListener("abort", close, { once: true });
    try {
      for await (const chunk of rs.stream() as AsyncIterable<Row[]>) {
        for (const row of chunk) yield row.json<RawRow>();
      }
    } finally {
      abort?.removeEventListener("abort", close);
      rs.close();
    }
  };

  const read = async <T>(
    query: string,
    query_params: Record<string, unknown>,
    parse: (row: RawRow) => T,
  ): Promise<T[]> => {
    const out: T[] = [];
    for await (const row of raw(query, query_params, readGuards)) {
      out.push(parse(row));
    }
    return out;
  };

  const exported = async <T>(
    query: string,
    query_params: Record<string, unknown>,
    limit: number,
    parse: (row: RawRow) => T,
    abort: AbortSignal,
  ): Promise<TelemetryExport<T>> => {
    const source = raw(query, query_params, exportGuards, abort);
    const first = await source.next();
    const rows = (async function* () {
      try {
        if (first.done) return;
        yield parse(first.value);
        for await (const row of source) yield parse(row);
      } finally {
        await source.return?.(undefined);
      }
    })();
    return {
      truncated: !first.done && n(first.value.ord) >= limit,
      rows,
    };
  };

  return {
    async sessionSpans(agentIds, window, limit) {
      return read(
        cappedAscending(spanSelect(window), "startedAt"),
        { ...windowParams(agentIds, window), limit },
        spanFrom,
      );
    },

    async logRecords(agentIds, filter, limit) {
      return read(
        cappedAscending(logSelect(filter), "at"),
        { ...logParams(agentIds, filter), limit },
        logFrom,
      );
    },

    async exportSpans(agentIds, window, limit, abort) {
      return exported(
        cappedAscending(spanSelect(window), "startedAt"),
        { ...windowParams(agentIds, window), limit },
        limit,
        spanFrom,
        abort,
      );
    },

    async exportLogs(agentIds, filter, limit, abort) {
      return exported(
        cappedAscending(logSelect(filter), "at"),
        { ...logParams(agentIds, filter), limit },
        limit,
        logFrom,
        abort,
      );
    },
  };
}
