import type { ClickHouseClient } from "@clickhouse/client";
import type {
  CallContext,
  SessionRuntime,
  SpendByAgent,
  SpendByDay,
  TokenSpendByModel,
  TokenSpendByProvider,
} from "api-server-api";

import { clampToDateTime64 } from "../../../core/clickhouse-time-bound.js";
import type {
  MetricsReader,
  MetricsWindow,
  SessionSpend,
  TelemetryEvent,
  TraceSpan,
} from "../services/metrics-service.js";

const AGENT_GATE =
  "ResourceAttributes['platform.agent.id'] IN {agentIds:Array(String)}";
const CALLING_AGENT_GATE = `(${AGENT_GATE} OR ResourceAttributes['platform.invocation.id'] IN {agentIds:Array(String)})`;
const CALLING_AGENT_ID =
  "if(ResourceAttributes['platform.invocation.id'] != '', ResourceAttributes['platform.invocation.id'], ResourceAttributes['platform.agent.id'])";

const HARNESS_CALL =
  "Body IN ('claude_code.api_request', 'pi.api_request', 'codex.response_completed')";
const ROUTER_CALL = "Body = 'platform.model_call'";
const NATIVE_HARNESS_CALL =
  "(Body = 'claude_code.api_request' AND LogAttributes['model'] NOT LIKE 'claude/%')";
const BEDROCK_ROUTER_CALL = `${ROUTER_CALL} AND LogAttributes['platform.provider.alias'] = 'bedrock'`;

const CALL_KEY_TEXT =
  "concat(ResourceAttributes['platform.agent.id'], '|', ResourceAttributes['platform.invocation.id'])";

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
const callRows = (w: MetricsWindow, gate = AGENT_GATE): string => {
  const callFilter = [
    `(${ROUTER_CALL} OR ${HARNESS_CALL})`,
    gate,
    ...timeBounds(w),
  ].join(" AND ");
  const cutover = (threshold: string): string =>
    `(SELECT mapFromArrays(groupArray(k), groupArray(m)) FROM (SELECT ${CALL_KEY_TEXT} AS k, ${threshold} AS m FROM otel_logs WHERE ${callFilter} GROUP BY k))[${CALL_KEY_TEXT}]`;
  const lastCall = "max(Timestamp) + toIntervalSecond(1)";
  const routerCutover = `if(countIf(${ROUTER_CALL}) = 0, ${lastCall}, minIf(Timestamp, ${ROUTER_CALL}))`;
  const bedrockCutover = `if(countIf(${BEDROCK_ROUTER_CALL}) = 0, ${lastCall}, minIf(Timestamp, ${BEDROCK_ROUTER_CALL}))`;
  return `(${ROUTER_CALL} OR (${HARNESS_CALL} AND Timestamp < if(${NATIVE_HARNESS_CALL}, ${cutover(bedrockCutover)}, ${cutover(routerCutover)})))`;
};

const timeBounds = (w: MetricsWindow): string[] => [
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

const ownedCallRows = (w: MetricsWindow, gate: string): string =>
  [callRows(w, gate), gate, ...timeBounds(w)].join(" AND ");

const sessionMatch = (w: MetricsWindow): string | undefined => {
  if (w.sessionId !== undefined)
    return "LogAttributes['session.id'] = {sessionId:String}";
  return undefined;
};

const literalSessionTraceIds = (
  w: MetricsWindow,
  match: string,
  gate: string,
): string =>
  `SELECT DISTINCT TraceId FROM otel_logs
       WHERE ${ownedCallRows(w, gate)}
         AND ${match}
         AND TraceId != ''`;

const ownedLogRows = (
  w: MetricsWindow,
  body: string[],
  gate = AGENT_GATE,
): string => {
  const base = [...body, gate, ...timeBounds(w)];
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

export const ownedApiRequests = (w: MetricsWindow, gate = AGENT_GATE): string =>
  ownedLogRows(w, [callRows(w, gate)], gate);

export const ownedAgentLogs = (w: MetricsWindow): string =>
  ownedLogRows(w, [], CALLING_AGENT_GATE);

export const ownedAgentSpans = (w: MetricsWindow): string => {
  const base = [CALLING_AGENT_GATE, ...timeBounds(w)];
  if (sessionMatch(w) === undefined) return base.join("\n  AND ");
  return [
    ...base,
    `TraceId IN (\n       SELECT DISTINCT TraceId FROM otel_logs
       WHERE ${ownedApiRequests(w, CALLING_AGENT_GATE)}
         AND TraceId != '')`,
  ].join("\n  AND ");
};

const windowParams = (agentIds: readonly string[], w: MetricsWindow) => ({
  agentIds,
  ...(w.hours === undefined ? {} : { hours: w.hours }),
  ...(w.fromIso === undefined ? {} : { fromIso: clampToDateTime64(w.fromIso) }),
  ...(w.toIso === undefined ? {} : { toIso: clampToDateTime64(w.toIso) }),
  ...(w.sessionId === undefined ? {} : { sessionId: w.sessionId }),
});

const INVOCATION_ID = "ResourceAttributes['platform.invocation.id']";

const IN = (a: string) => `toInt64OrZero(LogAttributes[${a}])`;
const TOK_IN = IN("'input_tokens'");
const TOK_CACHE_R = IN("'cache_read_tokens'");
const TOK_CACHE_C = IN("'cache_creation_tokens'");
const COST_USD = `${IN("'cost_usd_micros'")} / 1e6`;
const UNCOUNTED = "countIf(LogAttributes['platform.uncounted'] != '')";

const n = (v: unknown): number => Number(v ?? 0);

const attrs = (v: unknown): Record<string, string> =>
  v === null || typeof v !== "object"
    ? {}
    : Object.fromEntries(
        Object.entries(v as Record<string, unknown>).map(([k, value]) => [
          k,
          String(value ?? ""),
        ]),
      );

export function createClickhouseReader(
  client: ClickHouseClient,
): MetricsReader {
  const rows = async (
    query: string,
    query_params: Record<string, unknown>,
  ): Promise<Record<string, unknown>[]> => {
    const rs = await client.query({
      query,
      query_params,
      format: "JSONEachRow",
    });
    return rs.json();
  };

  return {
    async tokenSpendByModel(agentIds, window) {
      const r = await rows(
        `SELECT
           LogAttributes['model'] AS model,
           count() AS calls,
           ${UNCOUNTED} AS uncountedCalls,
           sum(${TOK_IN}) AS inputTokens,
           sum(${IN("'output_tokens'")}) AS outputTokens,
           sum(${TOK_CACHE_R}) AS cacheReadTokens,
           sum(${TOK_CACHE_C}) AS cacheCreationTokens,
           sum(${COST_USD}) AS costUsd,
           sum(${IN("'duration_ms'")}) AS durationMs
         FROM otel_logs
         WHERE ${ownedApiRequests(window)}
         GROUP BY model
         ORDER BY costUsd DESC`,
        windowParams(agentIds, window),
      );
      return r.map((x) => ({
        model: String(x.model ?? ""),
        calls: n(x.calls),
        uncountedCalls: n(x.uncountedCalls),
        inputTokens: n(x.inputTokens),
        outputTokens: n(x.outputTokens),
        cacheReadTokens: n(x.cacheReadTokens),
        cacheCreationTokens: n(x.cacheCreationTokens),
        costUsd: n(x.costUsd),
        durationMs: n(x.durationMs),
      })) satisfies TokenSpendByModel[];
    },

    async tokenSpendByProvider(agentIds, window) {
      const r = await rows(
        `SELECT
           LogAttributes['platform.provider.alias'] AS provider,
           LogAttributes['platform.connection.id'] AS connectionId,
           count() AS calls,
           ${UNCOUNTED} AS uncountedCalls,
           sum(${TOK_IN}) AS inputTokens,
           sum(${IN("'output_tokens'")}) AS outputTokens,
           sum(${TOK_CACHE_R}) AS cacheReadTokens,
           sum(${TOK_CACHE_C}) AS cacheCreationTokens,
           sum(${COST_USD}) AS costUsd
         FROM otel_logs
         WHERE ${ownedApiRequests(window)}
         GROUP BY provider, connectionId
         ORDER BY costUsd DESC, calls DESC`,
        windowParams(agentIds, window),
      );
      return r.map((x) => ({
        provider: String(x.provider ?? ""),
        connectionId: String(x.connectionId ?? ""),
        connectionName: null,
        calls: n(x.calls),
        uncountedCalls: n(x.uncountedCalls),
        inputTokens: n(x.inputTokens),
        outputTokens: n(x.outputTokens),
        cacheReadTokens: n(x.cacheReadTokens),
        cacheCreationTokens: n(x.cacheCreationTokens),
        costUsd: n(x.costUsd),
      })) satisfies TokenSpendByProvider[];
    },

    async spendByAgent(agentIds, window) {
      const r = await rows(
        `SELECT
           ResourceAttributes['platform.agent.id'] AS agentId,
           argMaxIf(ResourceAttributes['platform.agent.name'], Timestamp, ${INVOCATION_ID} = '') AS agentName,
           sum(${COST_USD}) AS costUsd
         FROM otel_logs
         WHERE ${ownedApiRequests(window)}
         GROUP BY agentId
         ORDER BY costUsd DESC`,
        windowParams(agentIds, window),
      );
      return r.map((x) => ({
        agentId: String(x.agentId ?? ""),
        agentName: String(x.agentName ?? ""),
        costUsd: n(x.costUsd),
      })) satisfies SpendByAgent[];
    },

    async spendByDay(agentIds, window, timeZone) {
      const r = await rows(
        `SELECT
           toDate(toTimeZone(Timestamp, {timeZone:String})) AS day,
           sum(${COST_USD}) AS costUsd
         FROM otel_logs
         WHERE ${ownedApiRequests(window)}
         GROUP BY day
         ORDER BY day`,
        { ...windowParams(agentIds, window), timeZone },
      );
      return r.map((x) => ({
        day: String(x.day ?? ""),
        costUsd: n(x.costUsd),
      })) satisfies SpendByDay[];
    },

    async spendBySession(agentIds, window) {
      const base = ownedApiRequests({ ...window, sessionId: undefined });
      const r = await rows(
        `WITH trace_root AS (
           SELECT TraceId,
                  argMin(LogAttributes['session.id'], Timestamp) AS rootSid
           FROM otel_logs
           WHERE ${base} AND TraceId != '' AND LogAttributes['session.id'] != ''
           GROUP BY TraceId
         ),
         session_root AS (
           SELECT sid, argMin(rootSid, firstAt) AS rootSid
           FROM (
             SELECT LogAttributes['session.id'] AS sid,
                    TraceId,
                    min(Timestamp) AS firstAt
             FROM otel_logs
             WHERE ${base} AND TraceId != '' AND LogAttributes['session.id'] != ''
             GROUP BY sid, TraceId
           ) AS st
           INNER JOIN trace_root USING (TraceId)
           GROUP BY sid
         )
         SELECT
           coalesce(nullIf(rootSid, ''), sid) AS sessionId,
           sum(rowCostUsd) AS costUsd
         FROM (
           SELECT
             LogAttributes['session.id'] AS sid,
             ${COST_USD} AS rowCostUsd
           FROM otel_logs
           WHERE ${ownedApiRequests(window)}
         ) AS calls_rows
         LEFT JOIN session_root USING (sid)
         GROUP BY sessionId`,
        windowParams(agentIds, window),
      );
      return r.map((x) => ({
        sessionId: String(x.sessionId ?? ""),
        costUsd: n(x.costUsd),
      })) satisfies SessionSpend[];
    },

    async runtimeBySession(agentIds, window) {
      const base = ownedApiRequests({
        ...window,
        sessionId: undefined,
      });
      const r = await rows(
        `WITH trace_root AS (
           SELECT TraceId,
                  argMin(LogAttributes['session.id'], Timestamp) AS rootSid
           FROM otel_logs
           WHERE ${base} AND TraceId != '' AND LogAttributes['session.id'] != ''
           GROUP BY TraceId
         ),
         session_root AS (
           SELECT sid, argMin(rootSid, firstAt) AS rootSid
           FROM (
             SELECT LogAttributes['session.id'] AS sid,
                    TraceId,
                    min(Timestamp) AS firstAt
             FROM otel_logs
             WHERE ${base} AND TraceId != '' AND LogAttributes['session.id'] != ''
             GROUP BY sid, TraceId
           ) AS st
           INNER JOIN trace_root USING (TraceId)
           GROUP BY sid
         )
         SELECT
           coalesce(nullIf(rootSid, ''), sid) AS sessionId,
           agentId,
           count() AS calls,
           sum(durationMs) AS totalDurationMs,
           sum(rowInputTokens) AS inputTokens,
           sum(rowOutputTokens) AS outputTokens,
           sum(rowCacheReadTokens) AS cacheReadTokens,
           sum(rowCacheCreationTokens) AS cacheCreationTokens,
           sum(rowCostUsd) AS costUsd,
           min(ts) AS firstAt,
           max(ts) AS lastAt
         FROM (
           SELECT
             LogAttributes['session.id'] AS sid,
             ResourceAttributes['platform.agent.id'] AS agentId,
             ${IN("'duration_ms'")} AS durationMs,
             ${TOK_IN} AS rowInputTokens,
             ${IN("'output_tokens'")} AS rowOutputTokens,
             ${TOK_CACHE_R} AS rowCacheReadTokens,
             ${TOK_CACHE_C} AS rowCacheCreationTokens,
             ${COST_USD} AS rowCostUsd,
             Timestamp AS ts
           FROM otel_logs
           WHERE ${ownedApiRequests(window)} AND LogAttributes['session.id'] != ''
         ) AS calls_rows
         LEFT JOIN session_root USING (sid)
         GROUP BY sessionId, agentId
         ORDER BY lastAt DESC`,
        windowParams(agentIds, window),
      );
      return r.map((x) => ({
        sessionId: String(x.sessionId ?? ""),
        agentId: String(x.agentId ?? ""),
        calls: n(x.calls),
        totalDurationMs: n(x.totalDurationMs),
        inputTokens: n(x.inputTokens),
        outputTokens: n(x.outputTokens),
        cacheReadTokens: n(x.cacheReadTokens),
        cacheCreationTokens: n(x.cacheCreationTokens),
        costUsd: n(x.costUsd),
        firstAt: String(x.firstAt ?? ""),
        lastAt: String(x.lastAt ?? ""),
      })) satisfies SessionRuntime[];
    },

    async contextPerCall(agentIds, window, limit) {
      const r = await rows(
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
      );
      return r.map((x) => ({
        at: String(x.at ?? ""),
        requestId: String(x.requestId ?? ""),
        routerCallId: String(x.routerCallId ?? ""),
        agentId: String(x.agentId ?? ""),
        model: String(x.model ?? ""),
        inputTokens: n(x.inputTokens),
        cacheReadTokens: n(x.cacheReadTokens),
        cacheCreationTokens: n(x.cacheCreationTokens),
        outputTokens: n(x.outputTokens),
        contextTokens: n(x.contextTokens),
        costUsd: n(x.costUsd),
        durationMs: n(x.durationMs),
      })) satisfies CallContext[];
    },

    async telemetryEvents(agentIds, window, limit) {
      const r = await rows(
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
      );
      return r.map((x) => ({
        at: String(x.at ?? ""),
        body: String(x.body ?? ""),
        severity: String(x.severity ?? ""),
        sessionId: String(x.sessionId ?? ""),
        traceId: String(x.traceId ?? ""),
        attributes: attrs(x.attributes),
      })) satisfies TelemetryEvent[];
    },

    async sessionResolves(agentIds, window) {
      const r = await rows(
        `SELECT 1 AS present FROM otel_logs
         WHERE ${ownedApiRequests(window, CALLING_AGENT_GATE)}
           AND TraceId != ''
         LIMIT 1`,
        windowParams(agentIds, window),
      );
      return r.length > 0;
    },

    async traceSpans(agentIds, window, limit) {
      const r = await rows(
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
      );
      return r.map((x) => ({
        at: String(x.at ?? ""),
        traceId: String(x.traceId ?? ""),
        spanId: String(x.spanId ?? ""),
        parentSpanId: String(x.parentSpanId ?? ""),
        name: String(x.name ?? ""),
        kind: String(x.kind ?? ""),
        serviceName: String(x.serviceName ?? ""),
        durationMs: n(x.durationMs),
        statusCode: String(x.statusCode ?? ""),
        statusMessage: String(x.statusMessage ?? ""),
        attributes: attrs(x.attributes),
      })) satisfies TraceSpan[];
    },
  };
}
