import type { ClickHouseClient } from "@clickhouse/client";
import { describe, expect, it } from "vitest";

import { createClickhouseTelemetryReader } from "../../modules/telemetry/index.js";

/**
 * TEST_OVERVIEW: a row cap must remove the OLDEST rows of a window, never the
 * newest — the newest turns are the ones beside the reply a reader is looking
 * at. The reader asks the store for the newest rows under the cap and for them
 * oldest first, so it never has to reverse a result in memory, and it hands the
 * rows back in the order the store returned them.
 */

function fakeClient(rows: Record<string, unknown>[]): {
  client: ClickHouseClient;
  queries: string[];
} {
  const queries: string[] = [];
  const client = {
    query: async ({ query }: { query: string }) => {
      queries.push(query);
      return {
        stream: () =>
          (async function* () {
            yield rows.map((row) => ({ json: () => row }));
          })(),
      };
    },
  } as unknown as ClickHouseClient;
  return { client, queries };
}

const at = (clock: string) => `2026-09-16 ${clock}`;

describe("createClickhouseTelemetryReader ordering", () => {
  it("reads spans newest-first under the cap and ascending overall", async () => {
    /**
     * TEST_SCENARIO: the store answers an ascending read as asked — the newest
     * two of a busier window, oldest of them first. The reader must neither
     * re-sort them nor ask for a second query.
     */
    const { client, queries } = fakeClient([
      { spanId: "b", startedAt: at("12:00:02"), durationNs: "0" },
      { spanId: "c", startedAt: at("12:00:03"), durationNs: "0" },
    ]);
    const reader = createClickhouseTelemetryReader(client);

    const spans = await reader.sessionSpans(["a1"], { hours: 24 }, 2);

    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain("ORDER BY Timestamp DESC");
    expect(queries[0]).toMatch(/ORDER BY startedAt ASC$/);
    expect(spans.map((s) => s.spanId)).toEqual(["b", "c"]);
    expect(spans.map((s) => s.startedAt)).toEqual([
      "2026-09-16T12:00:02Z",
      "2026-09-16T12:00:03Z",
    ]);
  });

  it("reads log records newest-first under the cap and ascending overall", async () => {
    const { client, queries } = fakeClient([
      { at: at("12:00:01"), event: "a" },
      { at: at("12:00:02"), event: "b" },
    ]);
    const reader = createClickhouseTelemetryReader(client);

    const logs = await reader.logRecords(["a1"], { hours: 24 }, 2);

    expect(queries[0]).toContain("ORDER BY Timestamp DESC");
    expect(queries[0]).toMatch(/ORDER BY at ASC$/);
    expect(logs.map((l) => l.event)).toEqual(["a", "b"]);
  });
});
