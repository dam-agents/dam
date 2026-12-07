import type { ClickHouseClient } from "@clickhouse/client";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";

import type { ApiVariables } from "../../core/http-context.js";
import {
  createClickhouseTelemetryReader,
  createTelemetryRoutes,
} from "../../modules/telemetry/index.js";

/**
 * TEST_OVERVIEW: the export answers with a stream of newline-delimited
 * records, not a file assembled in memory: the first record goes out while the
 * store is still reading, a client that hangs up stops the query, a HEAD answers
 * the headers and leaves the rows unread, a store that fails halfway breaks the
 * download, and the bytes are the ones the assembled form wrote — oldest row
 * first, every attribute a string.
 */

type RawRow = Record<string, unknown>;

const at = (clock: string) => `2026-09-16 ${clock}`;

interface Store {
  client: ClickHouseClient;
  queries: string[];
  handedOver: number;
  closed: number;
  querySignal?: AbortSignal;
  release: () => void;
}

function fakeStore(
  newestFirst: readonly RawRow[],
  { failSecond = false }: { failSecond?: boolean } = {},
): Store {
  const queries: string[] = [];
  let opened = false;
  let unblock: (() => void) | undefined;

  const store: Store = {
    client: undefined as unknown as ClickHouseClient,
    queries,
    handedOver: 0,
    closed: 0,
    release: () => {
      opened = true;
      unblock?.();
    },
  };

  const hold = (signal?: AbortSignal): Promise<void> =>
    opened
      ? Promise.resolve()
      : new Promise<void>((resolve, reject) => {
          unblock = resolve;
          signal?.addEventListener(
            "abort",
            () => reject(new Error("query cancelled")),
            { once: true },
          );
        });

  store.client = {
    query: async ({
      query,
      abort_signal,
    }: {
      query: string;
      abort_signal?: AbortSignal;
    }) => {
      queries.push(query);
      store.querySignal = abort_signal;
      const ranked = newestFirst.map((record, index) => ({
        ...record,
        ord: String(newestFirst.length - index),
      }));
      const ordered = /ORDER BY ord DESC$/.test(query)
        ? [...ranked].reverse()
        : ranked;
      return {
        close: () => {
          store.closed += 1;
        },
        stream: () =>
          (async function* () {
            for (const [i, record] of ordered.entries()) {
              if (failSecond && i > 0) throw new Error("the store went away");
              if (i > 0) await hold(abort_signal);
              store.handedOver += 1;
              yield [{ json: () => record }];
            }
          })(),
      };
    },
  } as unknown as ClickHouseClient;

  return store;
}

function appFor(store: Store) {
  const app = new Hono<{ Variables: ApiVariables }>();
  app.use("*", async (c, next) => {
    c.set("user", {
      sub: "u1",
      preferredUsername: "tester",
      holder: { kind: "person" },
      agentIds: "*",
    });
    await next();
  });
  app.route(
    "/",
    createTelemetryRoutes({
      reader: createClickhouseTelemetryReader(store.client),
      listLiveAgentIds: async () => ["a1"],
      listRegisteredAgentIds: async () => [],
    }),
  );
  return app;
}

const exportUrl = (signal: string) =>
  `/api/telemetry/export?agentId=a1&signal=${signal}&sinceHours=1`;

const text = (chunk: Uint8Array | undefined) => new TextDecoder().decode(chunk);

async function rest(reader: ReadableStreamDefaultReader<Uint8Array>) {
  let out = "";
  for (;;) {
    const next = await reader.read();
    if (next.done) return out;
    out += text(next.value);
  }
}

const LOGS: RawRow[] = [
  {
    at: at("12:00:02"),
    spanId: "s2",
    traceId: "t1",
    event: "claude_code.api_request",
    severity: "INFO",
    service: "claude-code",
    agentId: "a1",
    invocationId: "",
    attributes: { "session.id": "sess-1", "http.response.status_code": 200 },
  },
  {
    at: at("12:00:01"),
    spanId: "s1",
    traceId: "t1",
    event: "claude_code.tool_result",
    severity: "INFO",
    service: "claude-code",
    agentId: "a1",
    invocationId: "inv-1",
    attributes: {},
  },
];

const LOG_LINES = [
  {
    at: "2026-09-16T12:00:01Z",
    spanId: "s1",
    traceId: "t1",
    event: "claude_code.tool_result",
    severity: "INFO",
    service: "claude-code",
    agentId: "a1",
    invocationId: "inv-1",
    attributes: {},
  },
  {
    at: "2026-09-16T12:00:02Z",
    spanId: "s2",
    traceId: "t1",
    event: "claude_code.api_request",
    severity: "INFO",
    service: "claude-code",
    agentId: "a1",
    invocationId: null,
    attributes: { "session.id": "sess-1", "http.response.status_code": "200" },
  },
];

const SPANS: RawRow[] = [
  {
    spanId: "b",
    parentSpanId: "",
    traceId: "t1",
    name: "claude_code.llm_request",
    kind: "SPAN_KIND_INTERNAL",
    service: "claude-code",
    startedAt: at("12:00:02"),
    durationNs: "1500000",
    statusCode: "STATUS_CODE_UNSET",
    statusMessage: "",
    agentId: "a1",
    invocationId: "",
    attributes: { "gen_ai.request.model": "opus" },
  },
  {
    spanId: "a",
    parentSpanId: "",
    traceId: "t1",
    name: "claude_code.llm_request",
    kind: "SPAN_KIND_INTERNAL",
    service: "claude-code",
    startedAt: at("12:00:01"),
    durationNs: "1000000",
    statusCode: "STATUS_CODE_UNSET",
    statusMessage: "",
    agentId: "a1",
    invocationId: "inv-1",
    attributes: {},
  },
];

const SPAN_LINES = [
  {
    spanId: "a",
    parentSpanId: "",
    traceId: "t1",
    name: "claude_code.llm_request",
    kind: "SPAN_KIND_INTERNAL",
    service: "claude-code",
    startedAt: "2026-09-16T12:00:01Z",
    durationMs: 1,
    statusCode: "STATUS_CODE_UNSET",
    statusMessage: "",
    agentId: "a1",
    invocationId: "inv-1",
    attributes: {},
  },
  {
    spanId: "b",
    parentSpanId: "",
    traceId: "t1",
    name: "claude_code.llm_request",
    kind: "SPAN_KIND_INTERNAL",
    service: "claude-code",
    startedAt: "2026-09-16T12:00:02Z",
    durationMs: 1.5,
    statusCode: "STATUS_CODE_UNSET",
    statusMessage: "",
    agentId: "a1",
    invocationId: null,
    attributes: { "gen_ai.request.model": "opus" },
  },
];

const ndjson = (lines: readonly unknown[]) =>
  lines.map((line) => `${JSON.stringify(line)}\n`).join("");

describe("telemetry export stream", () => {
  /**
   * TEST_SCENARIO: the store holds everything after the first record. The
   * response must already carry that record, which it only can if the route
   * writes rows as they arrive instead of building the file first.
   */
  it("writes the first record before the store has finished reading", async () => {
    const store = fakeStore(LOGS);
    const res = await appFor(store).request(exportUrl("logs"));
    const reader = res.body?.getReader();
    if (!reader) throw new Error("the export answered without a body");

    const first = await reader.read();

    expect(text(first.value)).toBe(`${JSON.stringify(LOG_LINES[0])}\n`);
    expect(store.handedOver).toBe(1);

    store.release();
    expect(`${text(first.value)}${await rest(reader)}`).toBe(ndjson(LOG_LINES));
  });

  /**
   * TEST_SCENARIO: the client takes one record and disconnects. The query must
   * be cancelled rather than read to its end for nobody, and the store's result
   * set closed, so the store stops working on rows no one will read.
   */
  it("cancels the query and closes its result when the client hangs up", async () => {
    const store = fakeStore(LOGS);
    const res = await appFor(store).request(exportUrl("logs"));
    const reader = res.body?.getReader();
    if (!reader) throw new Error("the export answered without a body");

    await reader.read();
    await reader.cancel();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(store.querySignal?.aborted).toBe(true);
    expect(store.closed).toBeGreaterThan(0);
    expect(store.handedOver).toBe(1);
  });

  /**
   * TEST_SCENARIO: a HEAD asks for the export's headers alone. It must answer
   * them and close the query it opened, leaving the rows it would have written
   * unread.
   */
  it("answers a HEAD with the export's headers and no body", async () => {
    const store = fakeStore(LOGS);
    const res = await appFor(store).request(exportUrl("logs"), {
      method: "HEAD",
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe(
      "application/x-ndjson; charset=utf-8",
    );
    expect(res.headers.get("content-disposition")).toContain(
      'filename="telemetry-a1-logs-',
    );
    expect(await res.text()).toBe("");
    expect(store.handedOver).toBe(1);
    expect(store.closed).toBe(1);
  });

  /**
   * TEST_SCENARIO: the store fails after the first record, which is large
   * enough to have left the api-server before the failure. The client must see
   * the download break, not a file that ends as if it were complete.
   */
  it("breaks a download whose store fails after the first record", async () => {
    const big = {
      ...LOGS[0],
      attributes: { "gen_ai.prompt": "x".repeat(256 * 1024) },
    };
    const store = fakeStore([big, LOGS[1]], { failSecond: true });
    const server = serve({ fetch: appFor(store).fetch, port: 0 });
    const { port } = server.address() as AddressInfo;
    let failure: unknown;
    try {
      const res = await fetch(`http://127.0.0.1:${port}${exportUrl("logs")}`);
      expect(res.status).toBe(200);
      const reader = res.body?.getReader();
      if (!reader) throw new Error("the export answered without a body");
      try {
        while (!(await reader.read()).done);
      } catch (err) {
        failure = err;
      }
    } finally {
      server.close();
    }

    expect(failure).toBeInstanceOf(Error);
  });

  /**
   * TEST_SCENARIO: the file a user downloads must stay the newline-delimited
   * JSON the export always wrote: oldest row first, keys in the record's own
   * order, attributes as strings.
   */
  it("writes the same bytes for log records as the joined form", async () => {
    const store = fakeStore(LOGS);
    store.release();
    const res = await appFor(store).request(exportUrl("logs"));

    expect(await res.text()).toBe(ndjson(LOG_LINES));
    expect(res.headers.get("content-type")).toBe(
      "application/x-ndjson; charset=utf-8",
    );
    expect(res.headers.get("content-disposition")).toContain(
      'filename="telemetry-a1-logs-',
    );
    expect(res.headers.get("x-platform-truncated")).toBeNull();
  });

  it("writes the same bytes for spans as the joined form", async () => {
    const store = fakeStore(SPANS);
    store.release();
    const res = await appFor(store).request(exportUrl("spans"));

    expect(await res.text()).toBe(ndjson(SPAN_LINES));
  });
});
