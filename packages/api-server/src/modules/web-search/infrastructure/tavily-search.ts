import { z } from "zod";
import { getLogger } from "../../../core/logger.js";
import {
  MAX_SEARCH_RESULTS,
  MAX_SNIPPET_LENGTH,
  type WebSearchProvider,
  WebSearchProviderError,
  type WebSearchProviderFailure,
  type WebSearchResult,
} from "../domain/search-provider.js";

const TAVILY_SEARCH_URL = "https://api.tavily.com/search";
const SEARCH_TIMEOUT_MS = 20_000;

const replySchema = z.object({
  results: z.array(
    z.object({
      title: z.string().catch(""),
      url: z.string(),
      content: z.string().catch(""),
    }),
  ),
});

function isWebLink(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

function failed(
  kind: WebSearchProviderFailure,
  status: number | null,
): WebSearchProviderError {
  getLogger().warn({ kind, status }, "web_search.provider_failed");
  return new WebSearchProviderError(kind, status);
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: runs one platform search on Tavily's search API
 * with the install's search key. It asks for a basic search, which costs one
 * Tavily credit, with no generated answer and no page text, and reads only the
 * title, the link and the snippet of each result, so nothing else Tavily
 * returns reaches the agent. A result whose link is not http or https is
 * dropped. A 5xx reply, a reply that is not the expected JSON and a network
 * error are "unavailable"; any other non-2xx reply is "rejected", which covers
 * a bad key (401) and a used-up plan (429, 432, 433). The log line of a failure
 * holds the kind and the status only: never the key, the query or the reply.
 */
export function createTavilySearch({
  apiKey,
  fetchImpl = fetch,
  timeoutMs = SEARCH_TIMEOUT_MS,
}: {
  apiKey: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): WebSearchProvider {
  return {
    async search(query, signal): Promise<WebSearchResult[]> {
      const timeout = AbortSignal.timeout(timeoutMs);
      let res: Response;
      let body: unknown;
      try {
        res = await fetchImpl(TAVILY_SEARCH_URL, {
          method: "POST",
          headers: {
            authorization: `Bearer ${apiKey}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            query,
            search_depth: "basic",
            max_results: MAX_SEARCH_RESULTS,
            include_answer: false,
            include_raw_content: false,
            include_images: false,
          }),
          signal: AbortSignal.any([signal, timeout]),
        });
        if (res.ok) body = await res.json();
        else await res.body?.cancel();
      } catch (err) {
        if (signal.aborted) throw err;
        throw failed(timeout.aborted ? "timeout" : "unavailable", null);
      }
      if (!res.ok)
        throw failed(
          res.status >= 500 ? "unavailable" : "rejected",
          res.status,
        );
      const reply = replySchema.safeParse(body);
      if (!reply.success) throw failed("unavailable", res.status);
      return reply.data.results
        .filter((result) => isWebLink(result.url))
        .slice(0, MAX_SEARCH_RESULTS)
        .map((result) => ({
          title: result.title,
          url: result.url,
          snippet: result.content.slice(0, MAX_SNIPPET_LENGTH),
        }));
    },
  };
}
