import type { ClickHouseClient, Row } from "@clickhouse/client";
import type { ClickHouseSettings } from "@clickhouse/client";
import type { CallContext, TelemetrySpan } from "api-server-api";

import { clampToDateTime64 } from "../../../core/clickhouse-time-bound.js";
import type { UnattachedLog } from "../domain/attach-logs.js";
import type {
  MetricsReader,
  TelemetryEvent,
  TelemetryExport,
  TelemetryLogFilter,
  TelemetryReader,
  TelemetryWindow,
  TraceSpan,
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
const AGENT_GATE = `${OWNER} IN {agentIds:Array(String)}`;
const CALLING_AGENT_GATE = `(${AGENT_GATE} OR ${INVOCATION} IN {agentIds:Array(String)})`;
const CALLING_AGENT_ID = `if(${INVOCATION} != '', ${INVOCATION}, ${OWNER})`;

const HARNESS_CALL =
  "Body IN ('claude_code.api_request', 'pi.api_request', 'codex.response_completed')";
const ROUTER_CALL = `Body = '${MODEL_CALL_BODY}'`;
const NATIVE_HARNESS_CALL =
  "(Body = 'claude_code.api_request' AND LogAttributes['model'] NOT LIKE 'claude/%')";
const BEDROCK_ROUTER_CALL = `${ROUTER_CALL} AND LogAttributes['platform.provider.alias'] = 'bedrock'`;
const CALL_KEY_TEXT = `concat(${OWNER}, '|', ${INVOCATION})`;

/**
 * UNIT_BOUNDARY_DESCRIPTION: Claude Code writes its own record beside the
 * Model Router's, so a harness record is left out where the router's record
 * stands in for it: the same agent and invocation (a sub-agent reports under
 * its driver's id, on a runtime of its own) from that key's own first router
 * record in the window on, so an image updated mid-window keeps its earlier
 * harness records whenever the owner's other agents moved. ClickHouse has no
 * correlated subquery, so the first records are one map looked up per row,
 * a kind per map; a key with no such record answers with a threshold after
 * its last call, which keeps a router export that never arrived counting
 * from the harness. A Bedrock call reaches the router only from the release
 * that routes it, so a native Claude Code record takes the Bedrock map: it
 * counts until the agent's own first Bedrock router record in the window, so
 * a regular router record does not stand in for it and history from before
 * that cutover stays counted once.
 */
const callRows = (w: TelemetryWindow, gate = AGENT_GATE): string => {
  const callFilter = [
    `(${ROUTER_CALL} OR ${HARNESS_CALL})`,
    gate,
    ...windowClauses(w),
  ].join(" AND ");
  const cutover = (threshold: string): string =>
    `(SELECT mapFromArrays(groupArray(k), groupArray(m)) FROM (SELECT ${CALL_KEY_TEXT} AS k, ${threshold} AS m FROM otel_logs WHERE ${callFilter} GROUP BY k))[${CALL_KEY_TEXT}]`;
  const lastCall = "max(Timestamp) + toIntervalSecond(1)";
  const routerCutover = `if(countIf(${ROUTER_CALL}) = 0, ${lastCall}, minIf(Timestamp, ${ROUTER_CALL}))`;
  const bedrockCutover = `if(countIf(${BEDROCK_ROUTER_CALL}) = 0, ${lastCall}, minIf(Timestamp, ${BEDROCK_ROUTER_CALL}))`;
  return `(${ROUTER_CALL} OR (${HARNESS_CALL} AND Timestamp < if(${NATIVE_HARNESS_CALL}, ${cutover(bedrockCutover)}, ${cutover(routerCutover)})))`;
};

const ownedCallRows = (w: TelemetryWindow, gate: string): string =>
  [callRows(w, gate), gate, ...windowClauses(w)].join(" AND ");

const sessionMatch = (w: TelemetryWindow): string | undefined =>
  w.sessionId !== undefined
    ? "LogAttributes['session.id'] = {sessionId:String}"
    : undefined;

const literalSessionTraceIds = (
  w: TelemetryWindow,
  match: string,
  gate: string,
): string =>
  `SELECT DISTINCT TraceId FROM otel_logs
       WHERE ${ownedCallRows(w, gate)}
         AND ${match}
         AND TraceId != ''`;

const ownedLogRows = (
  w: TelemetryWindow,
  body: string[],
  gate = AGENT_GATE,
): string => {
  const base = [...body, gate, ...windowClauses(w)];
  const match = sessionMatch(w);
  if (match === undefined) return base.join("\n  AND ");
  const owned = ownedCallRows(w, gate);
  return [
    ...base,
    `(${match}
   OR LogAttributes['session.id'] IN (
     SELECT DISTINCT LogAttributes['session.id'] FROM otel_logs
     WHERE ${owned} AND LogAttributes['session.id'] != '' AND TraceId IN (
       ${literalSessionTraceIds(w, match, gate)})))`,
  ].join("\n  AND ");
};

export const ownedApiRequests = (
  w: TelemetryWindow,
  gate = AGENT_GATE,
): string => ownedLogRows(w, [callRows(w, gate)], gate);

export const ownedAgentLogs = (w: TelemetryWindow): string =>
  ownedLogRows(w, [], CALLING_AGENT_GATE);

export const ownedAgentSpans = (w: TelemetryWindow): string => {
  const base = [CALLING_AGENT_GATE, ...windowClauses(w)];
  if (sessionMatch(w) === undefined) return base.join("\n  AND ");
  return [
    ...base,
    `TraceId IN (\n       SELECT DISTINCT TraceId FROM otel_logs
       WHERE ${ownedApiRequests(w, CALLING_AGENT_GATE)}
         AND TraceId != '')`,
  ].join("\n  AND ");
};

const IN = (a: string) => `toInt64OrZero(LogAttributes[${a}])`;
const TOK_IN = IN("'input_tokens'");
const TOK_CACHE_R = IN("'cache_read_tokens'");
const TOK_CACHE_C = IN("'cache_creation_tokens'");
const COST_USD = `${IN("'cost_usd_micros'")} / 1e6`;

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
  ...(f.promptId === undefined ? {} : { promptId: f.promptId }),
  ...(f.routerCallsWithin === undefined
    ? {}
    : {
        callsFromIso: clampToDateTime64(f.routerCallsWithin.fromIso),
        callsToIso: clampToDateTime64(f.routerCallsWithin.toIso),
      }),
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
): TelemetryReader & MetricsReader {
  const raw = async function* (
    query: string,
    query_params: Record<string, unknown>,
    settings?: ClickHouseSettings,
    abort?: AbortSignal,
  ): AsyncGenerator<RawRow> {
    abort?.throwIfAborted();
    const rs = await client.query({
      query,
      query_params,
      abort_signal: abort,
      format: "JSONEachRow",
      ...(settings === undefined ? {} : { clickhouse_settings: settings }),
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
    settings?: ClickHouseSettings,
  ): Promise<T[]> => {
    const out: T[] = [];
    for await (const row of raw(query, query_params, settings)) {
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
        readGuards,
      );
    },

    async logRecords(agentIds, filter, limit) {
      return read(
        cappedAscending(logSelect(filter), "at"),
        { ...logParams(agentIds, filter), limit },
        logFrom,
        readGuards,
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

    async modelsRanBy(agentIds, window) {
      return read(
        `SELECT LogAttributes['model'] AS model
         FROM otel_logs
         WHERE ${ownedApiRequests(window)}
         GROUP BY model
         ORDER BY sum(${IN("'output_tokens'")}) DESC, sum(${COST_USD}) DESC`,
        windowParams(agentIds, window),
        (x) => s(x.model),
      );
    },

    async contextPerCall(agentIds, window, limit) {
      return read(
        `SELECT
           Timestamp AS at,
           LogAttributes['request_id'] AS requestId,
           LogAttributes['platform.call.id'] AS routerCallId,
           ${CALLING_AGENT_ID} AS agentId,
           LogAttributes['model'] AS model,
           ${TOK_IN} AS inputTokens,
           ${TOK_CACHE_R} AS cacheReadTokens,
           ${TOK_CACHE_C} AS cacheCreationTokens,
           ${IN("'output_tokens'")} AS outputTokens,
           ${TOK_IN} + ${TOK_CACHE_R} + ${TOK_CACHE_C} AS contextTokens,
           ${COST_USD} AS costUsd,
           ${IN("'duration_ms'")} AS durationMs
         FROM otel_logs
         WHERE ${ownedApiRequests(window, CALLING_AGENT_GATE)}
         ORDER BY Timestamp DESC
         LIMIT {limit:UInt32}`,
        { ...windowParams(agentIds, window), limit },
        (x): CallContext => ({
          at: s(x.at),
          requestId: s(x.requestId),
          routerCallId: s(x.routerCallId),
          agentId: s(x.agentId),
          model: s(x.model),
          inputTokens: n(x.inputTokens),
          cacheReadTokens: n(x.cacheReadTokens),
          cacheCreationTokens: n(x.cacheCreationTokens),
          outputTokens: n(x.outputTokens),
          contextTokens: n(x.contextTokens),
          costUsd: n(x.costUsd),
          durationMs: n(x.durationMs),
        }),
      );
    },

    async telemetryEvents(agentIds, window, limit) {
      return read(
        `SELECT
           Timestamp AS at,
           Body AS body,
           SeverityText AS severity,
           LogAttributes['session.id'] AS sessionId,
           TraceId AS traceId,
           LogAttributes AS attributes
         FROM otel_logs
         WHERE ${ownedAgentLogs(window)}
         ORDER BY Timestamp DESC
         LIMIT {limit:UInt32}`,
        { ...windowParams(agentIds, window), limit },
        (x): TelemetryEvent => ({
          at: s(x.at),
          body: s(x.body),
          severity: s(x.severity),
          sessionId: s(x.sessionId),
          traceId: s(x.traceId),
          attributes: attrs(x.attributes),
        }),
      );
    },

    async sessionResolves(agentIds, window) {
      const r = await read(
        `SELECT 1 AS present FROM otel_logs
         WHERE ${ownedApiRequests(window, CALLING_AGENT_GATE)}
           AND TraceId != ''
         LIMIT 1`,
        windowParams(agentIds, window),
        () => true,
      );
      return r.length > 0;
    },

    async traceSpans(agentIds, window, limit) {
      return read(
        `SELECT
           Timestamp AS at,
           TraceId AS traceId,
           SpanId AS spanId,
           ParentSpanId AS parentSpanId,
           SpanName AS name,
           SpanKind AS kind,
           ServiceName AS serviceName,
           Duration / 1e6 AS durationMs,
           StatusCode AS statusCode,
           StatusMessage AS statusMessage,
           SpanAttributes AS attributes
         FROM otel_traces
         WHERE ${ownedAgentSpans(window)}
         ORDER BY Timestamp DESC
         LIMIT {limit:UInt32}`,
        { ...windowParams(agentIds, window), limit },
        (x): TraceSpan => ({
          at: s(x.at),
          traceId: s(x.traceId),
          spanId: s(x.spanId),
          parentSpanId: s(x.parentSpanId),
          name: s(x.name),
          kind: s(x.kind),
          serviceName: s(x.serviceName),
          durationMs: n(x.durationMs),
          statusCode: s(x.statusCode),
          statusMessage: s(x.statusMessage),
          attributes: attrs(x.attributes),
        }),
      );
    },
  };
}
