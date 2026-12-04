import { Hono } from "hono";
import {
  AGENT_SCOPES,
  TELEMETRY_EXPORT_MAX_ROWS,
  telemetryExportQuerySchema,
  type UserIdentity,
} from "api-server-api";

import type { ApiVariables } from "../../core/http-context.js";
import type {
  TelemetryExport,
  TelemetryReader,
} from "./services/telemetry-service.js";
import {
  scopeOwnedAgentIds,
  TELEMETRY_DISABLED_REASON,
} from "./services/telemetry-service.js";

interface TelemetryRoutesDeps {
  reader: TelemetryReader | null;
  listLiveAgentIds: (rawSub: string) => Promise<string[]>;
  listRegisteredAgentIds: (rawSub: string) => Promise<string[]>;
}

type AppEnv = { Variables: ApiVariables };

const EXPORT_QUERY_KEYS = ["agentId", "sessionId", "signal", "sinceHours"];

async function ownedIds(
  deps: TelemetryRoutesDeps,
  user: UserIdentity,
  agentId: string | undefined,
): Promise<string[]> {
  const [liveIds, registeredIds] = await Promise.all([
    deps.listLiveAgentIds(user.sub),
    deps.listRegisteredAgentIds(user.sub),
  ]);
  return scopeOwnedAgentIds({
    liveIds,
    registeredIds,
    granted: user.agentIds,
    agentId,
  });
}

function ndjson(rows: readonly unknown[]): string {
  return rows.map((row) => JSON.stringify(row)).join("\n") + "\n";
}

const encoder = new TextEncoder();

function ndjsonStream(
  rows: AsyncIterable<unknown>,
  stop: AbortController,
): ReadableStream<Uint8Array> {
  const row = rows[Symbol.asyncIterator]();
  let wrote = false;
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const next = await row.next();
        if (next.done) {
          if (!wrote) controller.enqueue(encoder.encode("\n"));
          controller.close();
          return;
        }
        wrote = true;
        controller.enqueue(encoder.encode(JSON.stringify(next.value) + "\n"));
      },
      cancel() {
        stop.abort();
      },
    },
    { highWaterMark: 0 },
  );
}

async function* withFirst(
  first: IteratorResult<unknown>,
  rest: AsyncIterable<unknown>,
): AsyncGenerator<unknown> {
  if (first.done) return;
  yield first.value;
  yield* rest;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the export route answers with the rows the store
 * holds as they arrive, so the api-server never assembles the whole export in
 * memory: the body stream pulls one record at a time, and only into a read the
 * client is waiting on, so a store that fails halfway breaks the download rather
 * than ending the file quietly. A client that hangs up cancels the query
 * instead of draining it. The first record is read before the response starts,
 * which is how a store that cannot answer becomes a JSON error rather than a
 * body that fails halfway, and how a capped export says so in a header. A HEAD
 * asks only for those headers, so the query it opened is closed with the rest
 * of its rows unread.
 */
export function createTelemetryRoutes(deps: TelemetryRoutesDeps) {
  const routes = new Hono<AppEnv>();

  /* UNIT_BOUNDARY_DESCRIPTION: the export asks what reading telemetry asks anywhere else: any scope on Agents. A key that holds none is refused before the query is read; a key bound to some Agents exports only theirs. */
  routes.get("/api/telemetry/export", async (c) => {
    const user = c.get("user");
    if (!AGENT_SCOPES.some((scope) => user.scopes.includes(scope)))
      return c.json(
        {
          error: "forbidden",
          message: `Requires one of: ${AGENT_SCOPES.join(", ")}`,
        },
        403,
      );
    const reader = deps.reader;
    if (!reader) {
      return c.json({ error: TELEMETRY_DISABLED_REASON }, 412);
    }
    const parsed = telemetryExportQuerySchema.safeParse(
      Object.fromEntries(
        EXPORT_QUERY_KEYS.flatMap((key) => {
          const value = c.req.query(key);
          return value === undefined ? [] : [[key, value]];
        }),
      ),
    );
    if (!parsed.success) {
      return c.json({ error: "invalid export query" }, 400);
    }
    const query = parsed.data;
    if (
      query.agentId !== undefined &&
      user.agentIds !== "*" &&
      !user.agentIds.includes(query.agentId)
    )
      return c.json(
        {
          error: "forbidden",
          message: `API key is not bound to agent ${query.agentId}`,
        },
        403,
      );
    const ids = await ownedIds(deps, user, query.agentId);

    const stampFor = new Date().toISOString().slice(0, 10);
    const scopeFor = query.agentId ?? "all-agents";
    const withHeaders = (truncated: boolean) => {
      c.header("content-type", "application/x-ndjson; charset=utf-8");
      c.header(
        "content-disposition",
        `attachment; filename="telemetry-${scopeFor}-${query.signal}-${stampFor}.ndjson"`,
      );
      if (truncated) c.header("x-platform-truncated", "true");
    };

    if (ids.length === 0) {
      withHeaders(false);
      return c.body(ndjson([]));
    }

    const window = {
      hours: query.sinceHours,
      ...(query.sessionId === undefined ? {} : { sessionId: query.sessionId }),
    };

    const stop = new AbortController();
    const abort = AbortSignal.any([c.req.raw.signal, stop.signal]);
    let exported: TelemetryExport<unknown>;
    let first: IteratorResult<unknown>;
    try {
      exported =
        query.signal === "logs"
          ? await reader.exportLogs(
              ids,
              window,
              TELEMETRY_EXPORT_MAX_ROWS,
              abort,
            )
          : await reader.exportSpans(
              ids,
              window,
              TELEMETRY_EXPORT_MAX_ROWS,
              abort,
            );
      first = await exported.rows[Symbol.asyncIterator]().next();
    } catch (err) {
      return c.json({ error: storeFailureMessage(err) }, 502);
    }

    withHeaders(exported.truncated);
    if (c.req.method === "HEAD") {
      await exported.rows[Symbol.asyncIterator]().return?.(undefined);
      return c.body(null);
    }
    return c.body(ndjsonStream(withFirst(first, exported.rows), stop));
  });

  return routes;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the store can be reachable and still unable to
 * answer — most often because its tables have not been created, which is what a
 * collector that started before the store looks like from here. Saying so beats
 * an unexplained failure, since the fix is operational rather than a retry.
 */
function storeFailureMessage(err: unknown): string {
  const detail = err instanceof Error ? err.message : String(err);
  if (detail.includes("Unknown table expression")) {
    return "The telemetry store has no tables yet, so there is nothing to export. Its collector creates them when it starts, and has not done so against this store.";
  }
  return `The telemetry store could not answer the export: ${detail}`;
}
