import { describe, expect, it } from "vitest";
import type { ClickHouseClient } from "@clickhouse/client";
import { createClickhouseReader } from "../../modules/metrics/infrastructure/clickhouse-reader.js";

function fakeClient(returnRows: Record<string, unknown>[]): {
  client: ClickHouseClient;
  queries: string[];
  params: Record<string, unknown>[];
} {
  const queries: string[] = [];
  const params: Record<string, unknown>[] = [];
  const client = {
    query: async ({
      query,
      query_params,
    }: {
      query: string;
      query_params: Record<string, unknown>;
    }) => {
      queries.push(query);
      params.push(query_params);
      return { json: async () => returnRows };
    },
  } as unknown as ClickHouseClient;
  return { client, queries, params };
}

describe("runtimeBySession folds sessions under their trace root", () => {
  it("resolves each trace's root as the session with the earliest row", async () => {
    const { client, queries } = fakeClient([]);
    await createClickhouseReader(client).runtimeBySession(["a-1"], {
      hours: 24,
    });
    expect(queries).toHaveLength(1);
    const sql = queries[0];
    expect(sql).toContain(
      "argMin(LogAttributes['session.id'], Timestamp) AS rootSid",
    );
    expect(sql).toContain("coalesce(nullIf(rootSid, ''), sid) AS sessionId");
    expect(sql).toContain("LEFT JOIN session_root USING (sid)");
  });

  it("keeps every fold subquery gated on the owner allowlist", async () => {
    const { client, queries } = fakeClient([]);
    await createClickhouseReader(client).runtimeBySession(["a-1"], {
      hours: 24,
    });
    const gates = queries[0].match(
      /ResourceAttributes\['platform\.agent\.id'\] IN \{agentIds:Array\(String\)\}/g,
    );
    expect(gates).toHaveLength(
      (queries[0].match(/FROM otel_logs/g) ?? []).length,
    );
  });

  it("computes roots session-unfiltered even when the read is session-scoped", async () => {
    const { client, queries } = fakeClient([]);
    await createClickhouseReader(client).runtimeBySession(["a-1"], {
      sessionId: "s-1",
    });
    const sql = queries[0];
    const [traceRootCte] = sql.split("session_root AS");
    expect(traceRootCte).not.toContain("{sessionId:String}");
  });
});

describe("a bound the store's column cannot hold", () => {
  // TEST_SCENARIO: the API accepts any ISO datetime, and a year-9999 bound is past the column's end, where the store's parse refuses the query instead of answering it. The bound is bound to the query inside the column's range, and as an upper bound that admits every record.
  it("binds a year-9999 upper bound inside the column's range", async () => {
    const { client, params } = fakeClient([]);
    await createClickhouseReader(client).runtimeBySession(["a-1"], {
      fromIso: "2026-01-01T00:00:00Z",
      toIso: "9999-12-31T00:00:00Z",
    });
    expect(params[0].fromIso).toBe("2026-01-01T00:00:00Z");
    expect(params[0].toIso).toBe("2262-04-10T00:00:00.000Z");
  });
});

describe("spendByAgent labels the bar from the agent's own rows", () => {
  it("guards the argMax name with the empty-invocation-id predicate", async () => {
    const { client, queries } = fakeClient([]);
    await createClickhouseReader(client).spendByAgent(["a-1"], { hours: 24 });
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain(
      "argMaxIf(ResourceAttributes['platform.agent.name'], Timestamp, ResourceAttributes['platform.invocation.id'] = '') AS agentName",
    );
    expect(queries[0]).toContain(
      "ResourceAttributes['platform.agent.id'] AS agentId",
    );
  });

  it("yields an empty agentName for a bucket whose only in-window rows are child rows", async () => {
    const { client } = fakeClient([
      { agentId: "root-driver", agentName: null, costUsd: "1.5" },
    ]);
    const out = await createClickhouseReader(client).spendByAgent(
      ["root-driver"],
      { hours: 24 },
    );
    expect(out).toEqual([
      { agentId: "root-driver", agentName: "", costUsd: 1.5 },
    ]);
  });
});
