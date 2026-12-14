// TEST_OVERVIEW: how a platform search runs on Tavily's search API. One call sends one query as a basic search with the install's search key in the Authorization header, and asks for no generated answer and no page text. Of the reply, only each result's title, link and snippet come back, at most eight results, with the snippet cut short and a link that is not http or https dropped. A failure is a kind and a status: a bad key or a used-up plan is "rejected", a broken or unreachable provider is "unavailable", a slow one is "timeout", and the provider's own text never leaves the adapter.
import { describe, expect, it } from "vitest";
import {
  MAX_SEARCH_RESULTS,
  MAX_SNIPPET_LENGTH,
  WebSearchProviderError,
} from "../../modules/web-search/domain/search-provider.js";
import { createTavilySearch } from "../../modules/web-search/infrastructure/tavily-search.js";

interface SentRequest {
  url: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

function fakeTavily(reply: (init: RequestInit) => Promise<Response>) {
  const sent: SentRequest[] = [];
  const fetchImpl = ((url: string, init: RequestInit) => {
    sent.push({
      url,
      headers: init.headers as Record<string, string>,
      body: JSON.parse(init.body as string) as Record<string, unknown>,
    });
    return reply(init);
  }) as typeof fetch;
  return { fetchImpl, sent };
}

function json(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve(Response.json(body, { status }));
}

function result(n: number, extra: object = {}) {
  return {
    title: `Title ${String(n)}`,
    url: `https://example.com/${String(n)}`,
    content: `Snippet ${String(n)}`,
    score: 0.5,
    raw_content: "the whole page",
    ...extra,
  };
}

async function failureOf(run: Promise<unknown>) {
  const err: unknown = await run.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(WebSearchProviderError);
  const { kind, status, message } = err as WebSearchProviderError;
  return { kind, status, message };
}

describe("a platform search on Tavily", () => {
  // TEST_SCENARIO: the request is a basic search, one Tavily credit, with the key in the Authorization header and not in the body, and it asks for neither an answer nor page text.
  it("sends the query as a basic search with the key as a bearer token", async () => {
    const tavily = fakeTavily(() => json({ results: [] }));
    const provider = createTavilySearch({
      apiKey: "test-key",
      fetchImpl: tavily.fetchImpl,
    });

    await provider.search("dam agents", new AbortController().signal);

    expect(tavily.sent).toEqual([
      {
        url: "https://api.tavily.com/search",
        headers: {
          authorization: "Bearer test-key",
          "content-type": "application/json",
        },
        body: {
          query: "dam agents",
          search_depth: "basic",
          max_results: MAX_SEARCH_RESULTS,
          include_answer: false,
          include_raw_content: false,
          include_images: false,
        },
      },
    ]);
  });

  // TEST_SCENARIO: Tavily returns more per result than the agent may get, a score and sometimes page text, so only the title, the link and the snippet are kept.
  it("returns only the title, the link and the snippet of each result", async () => {
    const tavily = fakeTavily(() =>
      json({ answer: "an answer", results: [result(1), result(2)] }),
    );
    const provider = createTavilySearch({
      apiKey: "test-key",
      fetchImpl: tavily.fetchImpl,
    });

    expect(await provider.search("q", new AbortController().signal)).toEqual([
      { title: "Title 1", url: "https://example.com/1", snippet: "Snippet 1" },
      { title: "Title 2", url: "https://example.com/2", snippet: "Snippet 2" },
    ]);
  });

  // TEST_SCENARIO: a reply longer than asked for, a very long snippet and a link the agent could not fetch as a web page are all cut to the tool's limits.
  it("keeps at most eight results, cuts a long snippet and drops a link that is not a web link", async () => {
    const tavily = fakeTavily(() =>
      json({
        results: [
          result(0, { url: "javascript:alert(1)" }),
          result(1, { content: "x".repeat(MAX_SNIPPET_LENGTH + 50) }),
          ...Array.from({ length: 12 }, (_, n) => result(n + 2)),
        ],
      }),
    );
    const provider = createTavilySearch({
      apiKey: "test-key",
      fetchImpl: tavily.fetchImpl,
    });

    const results = await provider.search("q", new AbortController().signal);

    expect(results).toHaveLength(MAX_SEARCH_RESULTS);
    expect(results[0]?.url).toBe("https://example.com/1");
    expect(results[0]?.snippet).toHaveLength(MAX_SNIPPET_LENGTH);
  });

  // TEST_SCENARIO: Tavily's error body names the account's plan and can repeat the request, so a refusal carries only its kind and status. 401 is a bad key; 429, 432 and 433 are a rate or plan limit.
  it.each([400, 401, 429, 432, 433])(
    "reports HTTP %i as rejected, without the provider's text",
    async (status) => {
      const tavily = fakeTavily(() =>
        json({ detail: { error: "secret provider text" } }, status),
      );
      const provider = createTavilySearch({
        apiKey: "test-key",
        fetchImpl: tavily.fetchImpl,
      });

      const failure = await failureOf(
        provider.search("q", new AbortController().signal),
      );

      expect(failure).toMatchObject({ kind: "rejected", status });
      expect(failure.message).not.toContain("secret provider text");
    },
  );

  // TEST_SCENARIO: a provider that is down, unreachable or answers something that is not its documented JSON is unavailable: the agent may try again later.
  it("reports a 5xx reply, a network error and an unexpected body as unavailable", async () => {
    const replies: Array<() => Promise<Response>> = [
      () => json({ detail: { error: "down" } }, 500),
      () => Promise.reject(new TypeError("fetch failed")),
      () => json({ results: "none" }),
      () => Promise.resolve(new Response("<html>", { status: 200 })),
    ];
    for (const reply of replies) {
      const provider = createTavilySearch({
        apiKey: "test-key",
        fetchImpl: fakeTavily(reply).fetchImpl,
      });
      expect(
        (await failureOf(provider.search("q", new AbortController().signal)))
          .kind,
      ).toBe("unavailable");
    }
  });

  // TEST_SCENARIO: a provider that does not answer in time must not hold the tool call until its own cap, so the adapter gives up after its timeout.
  it("reports a provider that does not answer in time as a timeout", async () => {
    const tavily = fakeTavily(
      (init) =>
        new Promise((_, reject) => {
          init.signal?.addEventListener("abort", () => {
            reject(new DOMException("aborted", "AbortError"));
          });
        }),
    );
    const provider = createTavilySearch({
      apiKey: "test-key",
      fetchImpl: tavily.fetchImpl,
      timeoutMs: 20,
    });

    expect(
      await failureOf(provider.search("q", new AbortController().signal)),
    ).toMatchObject({ kind: "timeout", status: null });
  });

  // TEST_SCENARIO: when the agent's tool call goes away, the search is abandoned, and that is the caller's abort, not a provider failure to log.
  it("passes the caller's abort through as it is", async () => {
    const caller = new AbortController();
    const tavily = fakeTavily(
      (init) =>
        new Promise((_, reject) => {
          init.signal?.addEventListener("abort", () => {
            reject(new DOMException("aborted", "AbortError"));
          });
        }),
    );
    const provider = createTavilySearch({
      apiKey: "test-key",
      fetchImpl: tavily.fetchImpl,
    });

    const run = provider.search("q", caller.signal);
    caller.abort();

    await expect(run).rejects.toMatchObject({ name: "AbortError" });
  });
});
