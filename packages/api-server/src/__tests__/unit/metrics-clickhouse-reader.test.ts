import { describe, expect, it } from "vitest";
import type { ClickHouseClient } from "@clickhouse/client";
import { createClickhouseTelemetryReader } from "../../modules/telemetry/index.js";

function fakeClient(returnRows: Record<string, unknown>[]): {
  client: ClickHouseClient;
  queries: string[];
  params: Record<string, unknown>[];
  settings: unknown[];
} {
  const queries: string[] = [];
  const params: Record<string, unknown>[] = [];
  const settings: unknown[] = [];
  const client = {
    query: async ({
      query,
      query_params,
      clickhouse_settings,
    }: {
      query: string;
      query_params: Record<string, unknown>;
      clickhouse_settings?: unknown;
    }) => {
      queries.push(query);
      params.push(query_params);
      settings.push(clickhouse_settings);
      return {
        close: () => {},
        stream: () =>
          (async function* () {
            yield returnRows.map((row) => ({ json: () => row }));
          })(),
      };
    },
  } as unknown as ClickHouseClient;
  return { client, queries, params, settings };
}

describe("a bound the store's column cannot hold", () => {
  // TEST_SCENARIO: the API accepts any ISO datetime, and a year-9999 bound is past the column's end, where the store's parse refuses the query instead of answering it. The bound is bound to the query inside the column's range, and as an upper bound that admits every record.
  it("binds a year-9999 upper bound inside the column's range", async () => {
    const { client, params } = fakeClient([]);
    await createClickhouseTelemetryReader(client).contextPerCall(
      ["a-1"],
      {
        fromIso: "2026-01-01T00:00:00Z",
        toIso: "9999-12-31T00:00:00Z",
      },
      10,
    );
    expect(params[0].fromIso).toBe("2026-01-01T00:00:00Z");
    expect(params[0].toIso).toBe("2262-04-10T00:00:00.000Z");
  });
});

describe("modelsRanBy orders models by output tokens", () => {
  it("groups owned call records by model and orders by output tokens descending", async () => {
    const { client, queries, params, settings } = fakeClient([
      { model: "claude/claude-sonnet-4-6" },
      { model: "openai/gpt-5" },
    ]);
    const out = await createClickhouseTelemetryReader(client).modelsRanBy(
      ["a-1"],
      {
        hours: 24,
      },
    );
    expect(out).toEqual(["claude/claude-sonnet-4-6", "openai/gpt-5"]);
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain("GROUP BY model");
    expect(queries[0]).toContain(
      "ORDER BY sum(toInt64OrZero(LogAttributes['output_tokens'])) DESC, sum(toInt64OrZero(LogAttributes['cost_usd_micros']) / 1e6) DESC",
    );
    expect(params[0]).toEqual({ agentIds: ["a-1"], hours: 24 });
    expect(settings[0]).toBeUndefined();
  });
});
