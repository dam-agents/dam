import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { match } from "ts-pattern";
import { z } from "zod";
import {
  errorResult,
  json,
  run,
  textResult,
} from "../../core/mcp-tool-result.js";
import { MAX_SEARCH_RESULTS } from "./domain/search-provider.js";
import type { AgentWebSearch } from "./services/platform-search.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: how long one call of the search tool waits for the
 * owner's answer. It sits under Node's own 300s request timeout, which the
 * harness server does not override, for the same reason as the sub-agent wait:
 * a call running the full 300s would have its socket torn down instead of
 * answering "still waiting".
 */
export const PLATFORM_SEARCH_WAIT_MS = 240_000;

const PROGRESS_INTERVAL_MS = 20_000;

export const MAX_QUERY_CHARS = 400;

const DESCRIPTION = `Search the web. Returns up to ${String(MAX_SEARCH_RESULTS)} results as JSON, each with a title, a url and a short snippet; fetch a result's url yourself when you need the page. Your owner may have to approve the search first, so a call can take a few minutes. If the answer is that the search is still waiting for your owner, call web_search again with exactly the same query to keep waiting, or go on without it; do not change the query, because a changed query asks your owner again. A refused search says why.`;

const STILL_WAITING =
  "This web search is still waiting for your owner's answer. The request stays open for them. Call web_search again with exactly the same query to keep waiting, or go on without the search for now.";

const FAILED = {
  rejected:
    "The search service refused this search. It did not run. This is a problem with the platform's search service, not with your query's approval; tell your owner if it keeps happening, and find the information another way for now.",
  unavailable:
    "The search service is not reachable right now, so the search did not run. Try again in a moment, or find the information another way.",
  timeout:
    "The search service did not answer in time, so there are no results. Try again in a moment, or find the information another way.",
} as const;

const SESSION_UNKNOWN =
  "The platform could not tell which session is searching, so the search did not run. Try again in a moment.";

/**
 * UNIT_BOUNDARY_DESCRIPTION: the platform MCP tool through which an agent with
 * web search control on searches the web, on an install with a search key. The
 * api-server runs the search, so the agent's web search rule and its owner's
 * approval apply on every harness, which a search that a model provider runs
 * inside its reply never allows. The tool takes the query and nothing else. A
 * call waits at most `waitMs` for the owner and then answers "still waiting"
 * as a normal result, and a client that asked for progress gets a notification
 * every twenty seconds while it waits. `sessionId` names the Session the call
 * came from, so a scheduled run is told from a chat; when the call names a
 * Session that cannot be resolved, the search is not run, because holding a
 * scheduled run's search would leave it waiting for nobody.
 */
export function registerWebSearchTool(
  server: McpServer,
  deps: {
    webSearch: AgentWebSearch;
    sessionId: () => Promise<string | null>;
    requestSignal?: AbortSignal;
    waitMs?: number;
    progressIntervalMs?: number;
  },
): void {
  const waitMs = deps.waitMs ?? PLATFORM_SEARCH_WAIT_MS;
  const progressIntervalMs = deps.progressIntervalMs ?? PROGRESS_INTERVAL_MS;
  server.registerTool(
    "web_search",
    {
      title: "Web search",
      description: DESCRIPTION,
      inputSchema: {
        query: z
          .string()
          .trim()
          .min(1)
          .max(MAX_QUERY_CHARS)
          .describe(
            "What to search for, as you would type it into a search engine.",
          ),
      },
    },
    ({ query }, extra) =>
      run(async () => {
        const signal = deps.requestSignal
          ? AbortSignal.any([extra.signal, deps.requestSignal])
          : extra.signal;
        let sessionId: string | null;
        try {
          sessionId = await deps.sessionId();
        } catch {
          return errorResult(SESSION_UNKNOWN);
        }
        const progressToken = extra._meta?.progressToken;
        let beats = 0;
        const heartbeat =
          progressToken === undefined
            ? undefined
            : setInterval(() => {
                beats += 1;
                void extra
                  .sendNotification({
                    method: "notifications/progress",
                    params: {
                      progressToken,
                      progress: beats,
                      message: "Still waiting for this web search",
                    },
                  })
                  .catch(() => {});
              }, progressIntervalMs);
        try {
          const outcome = await deps.webSearch.search({
            query,
            sessionId,
            waitMs,
            signal,
          });
          return match(outcome)
            .with({ kind: "results" }, ({ results }) => json({ results }))
            .with({ kind: "waiting" }, () => textResult(STILL_WAITING))
            .with({ kind: "refused" }, ({ text }) => errorResult(text))
            .with({ kind: "failed" }, ({ cause }) => errorResult(FAILED[cause]))
            .exhaustive();
        } finally {
          clearInterval(heartbeat);
        }
      }),
  );
}
