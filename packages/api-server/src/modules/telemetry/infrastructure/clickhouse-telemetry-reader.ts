import type { ClickHouseClient, Row } from "@clickhouse/client";
import type { TelemetrySpan } from "api-server-api";

import type { UnattachedLog } from "../domain/attach-logs.js";
import type {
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
      : ["Timestamp >= parseDateTimeBestEffort({fromIso:String})"]),
    ...(w.toIso === undefined
      ? []
      : ["Timestamp < parseDateTimeBestEffort({toIso:String})"]),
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
     AND Timestamp >= parseDateTimeBestEffort({callsFromIso:String})
     AND Timestamp < parseDateTimeBestEffort({callsToIso:String})))`,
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
  ...(w.fromIso === undefined ? {} : { fromIso: w.fromIso }),
  ...(w.toIso === undefined ? {} : { toIso: w.toIso }),
  ...(w.sessionId === undefined ? {} : { sessionId: w.sessionId }),
});

const logParams = (agentIds: readonly string[], f: TelemetryLogFilter) => ({
  ...windowParams(agentIds, f),
  ...(f.traceId === undefined ? {} : { traceId: f.traceId }),
  ...(f.promptId === undefined ? {} : { promptId: f.promptId }),
  ...(f.routerCallsWithin === undefined
    ? {}
    : {
        callsFromIso: f.routerCallsWithin.fromIso,
        callsToIso: f.routerCallsWithin.toIso,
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

/**
 * UNIT_BOUNDARY_DESCRIPTION: the cap keeps the newest rows of its window, and
 * every read hands them out oldest first. Both are the store's work: the inner
 * read takes the newest rows under the limit, the outer sort restores the
 * order. Sorted above instead, the store would have to hold the whole result to
 * reverse it, and that result is what the cap exists to bound.
 */
const cappedAscending = (
  select: string,
  timestampAlias: string,
): string => `SELECT * FROM (
${select}
         ORDER BY Timestamp DESC
         LIMIT {limit:UInt32}
)
ORDER BY ${timestampAlias} ASC`;

/**
 * UNIT_BOUNDARY_DESCRIPTION: whether a read will stop at its cap, which the
 * export has to say before its first row goes out. The probe counts rows under
 * the same predicate with its own limit, so it stops reading at the cap instead
 * of counting the window; an export at the cap therefore reads its window
 * twice. The count cannot ride in the stream itself: an HTTP header is fixed by
 * the time the first row leaves.
 */
const overCap = async (
  client: ClickHouseClient,
  table: string,
  where: string,
  query_params: Record<string, unknown>,
  limit: number,
): Promise<boolean> => {
  const rs = await client.query({
    query: `SELECT count() AS n FROM (
               SELECT 1 FROM ${table} WHERE ${where} LIMIT {limit:UInt32})`,
    query_params: { ...query_params, limit },
    format: "JSONEachRow",
    clickhouse_settings: readGuards,
  });
  const [row] = await rs.json<RawRow>();
  return n(row?.n) >= limit;
};

export function createClickhouseTelemetryReader(
  client: ClickHouseClient,
): TelemetryReader {
  const stream = async function* <T>(
    query: string,
    query_params: Record<string, unknown>,
    parse: (row: RawRow) => T,
    abort?: AbortSignal,
  ): AsyncGenerator<T> {
    const rs = await client.query({
      query,
      query_params,
      abort_signal: abort,
      format: "JSONEachRow",
      clickhouse_settings: readGuards,
    });
    for await (const chunk of rs.stream() as AsyncIterable<Row[]>) {
      for (const row of chunk) yield parse(row.json<RawRow>());
    }
  };

  const collected = async <T>(stream: AsyncIterable<T>): Promise<T[]> => {
    const out: T[] = [];
    for await (const row of stream) out.push(row);
    return out;
  };

  return {
    async sessionSpans(agentIds, window, limit) {
      return collected(
        stream(
          cappedAscending(spanSelect(window), "startedAt"),
          { ...windowParams(agentIds, window), limit },
          spanFrom,
        ),
      );
    },

    async logRecords(agentIds, filter, limit) {
      return collected(
        stream(
          cappedAscending(logSelect(filter), "at"),
          { ...logParams(agentIds, filter), limit },
          logFrom,
        ),
      );
    },

    async exportSpans(agentIds, window, limit, abort) {
      const params = windowParams(agentIds, window);
      return {
        truncated: await overCap(
          client,
          "otel_traces",
          ownedSpans(window),
          params,
          limit,
        ),
        rows: stream(
          cappedAscending(spanSelect(window), "startedAt"),
          { ...params, limit },
          spanFrom,
          abort,
        ),
      };
    },

    async exportLogs(agentIds, filter, limit, abort) {
      const params = logParams(agentIds, filter);
      return {
        truncated: await overCap(
          client,
          "otel_logs",
          ownedLogs(filter),
          params,
          limit,
        ),
        rows: stream(
          cappedAscending(logSelect(filter), "at"),
          { ...params, limit },
          logFrom,
          abort,
        ),
      };
    },
  };
}
