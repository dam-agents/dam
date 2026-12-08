import { describe, expect, it } from "vitest";
import type { ClickHouseClient } from "@clickhouse/client";
import {
  createClickhouseTelemetryReader,
  ownedAgentLogs,
  ownedAgentSpans,
  ownedApiRequests,
} from "../../modules/telemetry/index.js";

const AGENT_GATE =
  "ResourceAttributes['platform.agent.id'] IN {agentIds:Array(String)}";

const OWNER_ONLY_GATE =
  /ResourceAttributes\['platform\.agent\.id'\] IN \{agentIds:Array\(String\)\}(?! OR ResourceAttributes\['platform\.invocation\.id'\])/;

describe("ownedApiRequests", () => {
  it("matches the exact session by id", () => {
    const sql = ownedApiRequests({ sessionId: "s-1" });
    expect(sql).toContain("LogAttributes['session.id'] = {sessionId:String}");
  });

  it("folds in whole sessions sharing the session's TraceId", () => {
    const sql = ownedApiRequests({ sessionId: "s-1" });
    expect(sql).toContain(
      "OR LogAttributes['session.id'] IN (\n     SELECT DISTINCT LogAttributes['session.id']",
    );
    expect(sql).toContain("SELECT DISTINCT TraceId FROM otel_logs");
    const gates = sql.match(
      /ResourceAttributes\['platform\.agent\.id'\] IN \{agentIds:Array\(String\)\}/g,
    );
    expect(gates).toHaveLength((sql.match(/FROM otel_logs/g) ?? []).length + 1);
  });

  it("scopes to call records by Body, not template ServiceName", () => {
    const sql = ownedApiRequests({ hours: 24 });
    expect(sql).toContain(
      "Body IN ('claude_code.api_request', 'pi.api_request', 'codex.response_completed')",
    );
    expect(sql).toContain("Body = 'platform.model_call'");
    expect(sql).not.toContain("ServiceName");
  });

  /**
   * TEST_SCENARIO: An agent on the Model Router exports one record per call
   * from the router and, on Claude Code, a second from the harness. The read
   * sums the router's records for every agent that has any in the window and
   * the harness's (Claude Code's, Pi's) for the rest, decided from the data,
   * each agent and invocation from its own first router record on. A key the
   * router never recorded answers with a threshold after its last call, so
   * its harness records still count.
   */
  it("prefers the router's records per agent and keeps the harness's records of calls the router never saw", () => {
    const sql = ownedApiRequests({ hours: 24 });
    expect(sql).toContain(
      "if(countIf(Body = 'platform.model_call') = 0, max(Timestamp) + toIntervalSecond(1), minIf(Timestamp, Body = 'platform.model_call'))",
    );
    expect(sql).not.toContain("min(Timestamp) AS m");
    expect(sql).not.toContain("SELECT DISTINCT (ResourceAttributes");
  });

  /**
   * TEST_SCENARIO: #4620 routed regular models, and a later release started
   * routing a Bedrock Connection. One agent therefore has a regular routed
   * call and, after it, a native Bedrock call the router never recorded:
   * both are real calls and both count. A Bedrock call the router did record
   * counts once, from the router's record. Two things pin that: the native
   * branch must take the map whose threshold is the agent's own first Bedrock
   * router record, and the count fixture must show the two calls. The unit
   * suite has no ClickHouse, so the fixture runs against a model of these
   * clauses.
   */
  it("keeps a native Bedrock call from before the agent's Bedrock cutover", () => {
    const sql = ownedApiRequests({ hours: 24 });
    expect(sql).toContain(
      "if(countIf(Body = 'platform.model_call' AND LogAttributes['platform.provider.alias'] = 'bedrock') = 0, max(Timestamp) + toIntervalSecond(1), minIf(Timestamp, Body = 'platform.model_call' AND LogAttributes['platform.provider.alias'] = 'bedrock'))",
    );
    expect(sql).toContain(
      "Timestamp < if((Body = 'claude_code.api_request' AND LogAttributes['model'] NOT LIKE 'claude/%'), (SELECT mapFromArrays",
    );

    interface Record {
      at: number;
      router: boolean;
      bedrockRouter: boolean;
      native: boolean;
    }
    const counted = (records: Record[]): number => {
      const firstAt = (rows: Record[]) =>
        rows.length === 0
          ? Number.POSITIVE_INFINITY
          : Math.min(...rows.map((r) => r.at));
      const routers = records.filter((r) => r.router);
      const bedrockRouters = records.filter((r) => r.bedrockRouter);
      return records.filter((record) => {
        if (record.router) return true;
        const cutover = record.native
          ? firstAt(bedrockRouters)
          : firstAt(routers);
        return record.at < cutover;
      }).length;
    };

    const regularCall = { at: 10, router: true, bedrockRouter: false };
    const nativeBedrock = { at: 20, router: false, bedrockRouter: false };
    const routedBedrock = { at: 30, router: true, bedrockRouter: true };

    expect(
      counted([
        { ...regularCall, native: false },
        { ...nativeBedrock, native: true },
      ]),
      "a regular routed call plus a Bedrock call the router never recorded",
    ).toBe(2);
    expect(
      counted([
        { ...routedBedrock, native: false },
        { at: 30, router: false, bedrockRouter: false, native: true },
      ]),
      "one Bedrock call the router recorded, with Claude Code's record beside it",
    ).toBe(1);
    expect(
      counted([
        { ...regularCall, native: false },
        { ...nativeBedrock, native: true },
        { ...routedBedrock, native: false },
        { at: 31, router: false, bedrockRouter: false, native: true },
      ]),
      "a cutover mid-window: the native call before it and the routed one after it",
    ).toBe(3);
  });

  // TEST_SCENARIO: the Bedrock cutover must not cost more scans than the split it completes. A session-narrowed call read embeds the predicate three times, so every subquery it gains is paid three times.
  it("keeps the scan count of a session-narrowed call read", () => {
    const scans = (sql: string) => (sql.match(/FROM otel_logs/g) ?? []).length;
    expect(scans(ownedApiRequests({ hours: 24 }))).toBe(2);
    expect(scans(ownedApiRequests({ sessionId: "s-1", hours: 24 }))).toBe(8);
  });

  // TEST_SCENARIO: the store keeps nanoseconds, so a bound parsed to the second floors the window and drops the records of a sub-second range.
  it("bounds by the absolute range as half-open [from, to) at the store's precision", () => {
    const sql = ownedApiRequests({
      fromIso: "2026-07-01T00:00:00.100Z",
      toIso: "2026-07-01T00:00:00.301Z",
    });
    expect(sql).toContain(
      "Timestamp >= parseDateTime64BestEffort({fromIso:String}, 9)",
    );
    expect(sql).toContain(
      "Timestamp < parseDateTime64BestEffort({toIso:String}, 9)",
    );
  });

  it("applies no session predicate without a sessionId", () => {
    const sql = ownedApiRequests({ hours: 24 });
    expect(sql).not.toContain("sessionId");
    expect(sql).not.toContain("TraceId");
    expect(sql).not.toContain("session.id");
    expect(sql).toContain("toIntervalHour({hours:UInt32})");
  });
});

describe("agent-scoped record predicates", () => {
  /**
   * TEST_SCENARIO: The trusted, gateway-stamped agent id is the only thing
   * standing between one agent's self-read and another agent's telemetry. Every
   * predicate — including the ones that widen past the LLM-call body shape —
   * must carry it, with and without a session narrowing.
   */
  it("gates every read on the trusted agent attribution", () => {
    for (const window of [{ hours: 24 }, { hours: 24, sessionId: "s-1" }]) {
      for (const sql of [
        ownedApiRequests(window),
        ownedAgentLogs(window),
        ownedAgentSpans(window),
      ]) {
        expect(sql).toContain(AGENT_GATE);
      }
    }
  });

  // TEST_SCENARIO: The events read serves every record the agent emitted — errors and tool decisions included — so unlike the spend reads it must not narrow to the LLM-call body.
  it("reads every emitted record, not only LLM calls", () => {
    expect(ownedAgentLogs({ hours: 24 })).not.toContain("Body IN");
    expect(ownedApiRequests({ hours: 24 })).toContain("Body IN");
  });

  /**
   * TEST_SCENARIO: Spans carry no session id, so a narrowed span read reaches
   * the session through the trace family of its call records. It must resolve
   * that family from the *folded* session set — the queried session plus any run
   * it spawned — because the cost and record reads fold the same way. Resolving
   * from the literal session alone would let one sessionId mean a wider set of
   * runs to the numbers than to the spans, so a spawned run would be counted and
   * not shown.
   */
  it("narrows spans to the folded session's trace family", () => {
    const sql = ownedAgentSpans({ hours: 24, sessionId: "s-1" });
    expect(sql).toContain("TraceId IN (");
    expect(sql).toContain("SELECT DISTINCT TraceId FROM otel_logs");
    expect(sql).toContain(
      "OR LogAttributes['session.id'] IN (\n     SELECT DISTINCT LogAttributes['session.id']",
    );
  });

  // TEST_SCENARIO: The trace family is resolved inside the query, so no unbounded list of trace ids is carried out of the store and injected back into a follow-up read.
  it("resolves the trace family in the query, not through a bound parameter", () => {
    const sql = ownedAgentSpans({ hours: 24, sessionId: "s-1" });
    expect(sql).not.toContain("{traceIds:Array(String)}");
  });

  // TEST_SCENARIO: Without a session the span read is a plain owned-window scan; a stray join here would cost a trace resolution on every call.
  it("applies no trace filter to spans without a sessionId", () => {
    const sql = ownedAgentSpans({ hours: 24 });
    expect(sql).not.toContain("TraceId");
    expect(sql).toContain(AGENT_GATE);
  });

  /**
   * TEST_SCENARIO: An Invocation target's records carry its root Driver's id
   * as the owner and the target's own id in the second trusted attribute, so
   * a predicate that tests the owner id alone answers for a sub-agent with
   * none of its own records: no logs, no spans, and a named Session that
   * never resolves. The records, spans and session resolve take the caller's
   * own predicate, the one the per-call read uses — its owner id or its
   * invocation id, and nothing else — so a sub-agent reads what it emitted
   * and neither its root's own records nor its siblings', while a root
   * Driver's view keeps what it had.
   */
  it("gates the record, span and session reads on the caller's own id", async () => {
    for (const window of [{ hours: 24 }, { hours: 24, sessionId: "s-1" }]) {
      expect(ownedAgentLogs(window)).not.toMatch(OWNER_ONLY_GATE);
      expect(ownedAgentSpans(window)).not.toMatch(OWNER_ONLY_GATE);
    }
    const queries: string[] = [];
    const client = {
      query: async ({ query }: { query: string }) => {
        queries.push(query);
        return {
          close: () => {},
          stream: () => (async function* () {})(),
        };
      },
    } as unknown as ClickHouseClient;
    await createClickhouseTelemetryReader(client).sessionResolves(["child"], {
      hours: 24,
    });
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain(AGENT_GATE);
    expect(queries[0]).not.toMatch(OWNER_ONLY_GATE);
  });
});
