import type { ClickHouseClient } from "@clickhouse/client";
import { describe, expect, it } from "vitest";

import { createClickhouseTelemetryReader } from "../../modules/telemetry/index.js";

/**
 * TEST_OVERVIEW: a row cap must remove the OLDEST rows of a window, never the
 * newest — the newest turns are the ones beside the reply a reader is looking
 * at. The reader asks the store for the newest rows under the cap, ranked in the
 * order the store returned them, and reversed by that rank, so it never holds a
 * result to reverse it; an export reads whether the cap bound from the rank of
 * the first row it gets back.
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
        close: () => {},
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

const abort = new AbortController().signal;

describe("createClickhouseTelemetryReader ordering", () => {
  it("reads spans newest-first under the cap and reversed by rank", async () => {
    /**
     * TEST_SCENARIO: the store answers an ascending read as asked — the newest
     * two of a busier window, oldest of them first. The reader must neither
     * re-sort them nor ask for a second query.
     */
    const { client, queries } = fakeClient([
      { spanId: "b", startedAt: at("12:00:02"), durationNs: "0", ord: "1" },
      { spanId: "c", startedAt: at("12:00:03"), durationNs: "0", ord: "2" },
    ]);
    const reader = createClickhouseTelemetryReader(client);

    const spans = await reader.sessionSpans(["a1"], { hours: 24 }, 2);

    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain("ORDER BY Timestamp DESC");
    expect(queries[0]).toContain("row_number() OVER");
    expect(queries[0]).toMatch(/ORDER BY ord DESC$/);
    expect(spans.map((s) => s.spanId)).toEqual(["b", "c"]);
    expect(spans.map((s) => s.startedAt)).toEqual([
      "2026-09-16T12:00:02Z",
      "2026-09-16T12:00:03Z",
    ]);
  });

  it("reads log records newest-first under the cap and reversed by rank", async () => {
    const { client, queries } = fakeClient([
      { at: at("12:00:01"), event: "a", ord: "1" },
      { at: at("12:00:02"), event: "b", ord: "2" },
    ]);
    const reader = createClickhouseTelemetryReader(client);

    const logs = await reader.logRecords(["a1"], { hours: 24 }, 2);

    expect(queries[0]).toContain("ORDER BY Timestamp DESC");
    expect(queries[0]).toMatch(/ORDER BY ord DESC$/);
    expect(logs.map((l) => l.event)).toEqual(["a", "b"]);
  });
});

describe("createClickhouseTelemetryReader export", () => {
  /**
   * TEST_SCENARIO: the rank of the row an export gets first is the number of
   * rows the cap returned, so a full cap is a truncated export without a count
   * query of its own.
   */
  it("says an export is truncated when its rank reaches the cap", async () => {
    const fill = fakeClient([
      { at: at("12:00:01"), event: "a", ord: "2" },
      { at: at("12:00:02"), event: "b", ord: "1" },
    ]);
    const short = fakeClient([{ at: at("12:00:01"), event: "a", ord: "1" }]);

    const capped = await createClickhouseTelemetryReader(
      fill.client,
    ).exportLogs(["a1"], { hours: 24 }, 2, abort);
    const under = await createClickhouseTelemetryReader(
      short.client,
    ).exportLogs(["a1"], { hours: 24 }, 2, abort);

    expect(capped.truncated).toBe(true);
    expect(under.truncated).toBe(false);
    const handed = [];
    for await (const row of capped.rows) handed.push(row.event);
    expect(handed).toEqual(["a", "b"]);
  });

  /**
   * TEST_SCENARIO: an export hands its rows over one at a time, so a caller
   * that stops after the first leaves the store's result set closed instead of
   * reading the rest for nobody.
   */
  it("closes the store's result set when the caller stops reading", async () => {
    let closed = 0;
    const client = {
      query: async () => ({
        close: () => {
          closed += 1;
        },
        stream: () =>
          (async function* () {
            yield [{ json: () => ({ at: at("12:00:01"), ord: "1" }) }];
            yield [{ json: () => ({ at: at("12:00:02"), ord: "2" }) }];
          })(),
      }),
    } as unknown as ClickHouseClient;

    const exported = await createClickhouseTelemetryReader(client).exportLogs(
      ["a1"],
      { hours: 24 },
      2,
      abort,
    );
    const rows = exported.rows[Symbol.asyncIterator]();
    await rows.next();
    await rows.return?.(undefined);

    expect(closed).toBeGreaterThan(0);
  });
});
