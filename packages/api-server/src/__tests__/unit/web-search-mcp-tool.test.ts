// TEST_OVERVIEW: the platform's own search tool, as an agent sees it. An allowed search returns the results as JSON, and the query reaches the search provider only then. A refused search is an error result that carries the reason, and a search that still waits for the owner is a normal result that tells the agent to call again with the same query, so a harness does not treat the wait as a failure. A provider failure is an error result in the platform's own words. One search the provider answered is recorded once for spend, and a refused, waiting or failed one is not. A client that asked for progress hears from the tool while it waits. A call from a Session that cannot be resolved does not run.
import { describe, expect, it } from "vitest";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  MAX_QUERY_CHARS,
  registerWebSearchTool,
} from "../../modules/web-search/mcp-tools.js";
import {
  type AgentSearchGate,
  createAgentWebSearch,
  type SearchDecision,
  type SearchRequest,
} from "../../modules/web-search/services/platform-search.js";
import {
  type WebSearchProvider,
  WebSearchProviderError,
} from "../../modules/web-search/domain/search-provider.js";
import { z } from "zod";

interface Extra {
  signal: AbortSignal;
  _meta?: { progressToken?: string };
  sendNotification: (notification: unknown) => Promise<void>;
}

type Handler = (
  args: { query: string },
  extra: Extra,
) => Promise<{
  content: { type: "text"; text: string }[];
  isError?: boolean;
}>;

const RESULTS = [
  { title: "Dam", url: "https://example.com/dam", snippet: "About dams." },
];

function setup(options: {
  decide: (request: SearchRequest) => Promise<SearchDecision>;
  provider?: WebSearchProvider["search"];
  sessionId?: () => Promise<string | null>;
}) {
  let handler: Handler | undefined;
  let inputSchema: z.ZodRawShape | undefined;
  const server = {
    registerTool: (
      name: string,
      config: { inputSchema: z.ZodRawShape },
      registered: Handler,
    ) => {
      expect(name).toBe("web_search");
      inputSchema = config.inputSchema;
      handler = registered;
    },
  } as unknown as McpServer;
  const decided: SearchRequest[] = [];
  const searched: string[] = [];
  const recorded: { sessionId: string | null }[] = [];
  const notifications: unknown[] = [];
  const gate: AgentSearchGate = {
    decide: (request) => {
      decided.push(request);
      return options.decide(request);
    },
  };
  registerWebSearchTool(server, {
    webSearch: createAgentWebSearch({
      gate,
      provider: {
        search: (query, signal) => {
          searched.push(query);
          return options.provider
            ? options.provider(query, signal)
            : Promise.resolve(RESULTS);
        },
      },
      recordSearch: (search) => recorded.push(search),
    }),
    sessionId: options.sessionId ?? (async () => "session-1"),
    waitMs: 50,
    progressIntervalMs: 5,
  });
  const call = (query: string, progressToken?: string) =>
    handler!(
      { query },
      {
        signal: new AbortController().signal,
        ...(progressToken ? { _meta: { progressToken } } : {}),
        sendNotification: async (notification) => {
          notifications.push(notification);
        },
      },
    );
  return {
    call,
    decided,
    searched,
    recorded,
    notifications,
    schema: () => z.object(inputSchema!),
  };
}

const allow = async (): Promise<SearchDecision> => ({ kind: "allow" });

describe("the platform search tool", () => {
  // TEST_SCENARIO: an allowed search asks the provider for exactly the agent's query and returns the results as JSON. The gate is asked with the Session the call came from and the tool's wait cap, and the search is recorded once.
  it("returns the results of an allowed search", async () => {
    const t = setup({ decide: allow });

    const result = await t.call("dam agents");

    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0]!.text)).toEqual({ results: RESULTS });
    expect(t.searched).toEqual(["dam agents"]);
    expect(t.decided[0]).toMatchObject({
      query: "dam agents",
      sessionId: "session-1",
      waitMs: 50,
    });
    expect(t.recorded).toEqual([{ sessionId: "session-1" }]);
  });

  // TEST_SCENARIO: a refused search never reaches the provider, so the query stays in the cluster, and the agent reads the reason as a failed tool call.
  it("answers a refused search with the reason and sends nothing out", async () => {
    const t = setup({
      decide: async () => ({ kind: "refuse", text: "The owner denied it." }),
    });

    const result = await t.call("dam agents");

    expect(result).toMatchObject({
      isError: true,
      content: [{ text: "The owner denied it." }],
    });
    expect(t.searched).toEqual([]);
    expect(t.recorded).toEqual([]);
  });

  // TEST_SCENARIO: the owner has not answered within the tool's wait. That is not a failure: the agent is told to call again with the same query, and nothing was searched or recorded.
  it("tells the agent to call again while the owner has not answered", async () => {
    const t = setup({ decide: async () => ({ kind: "waiting" }) });

    const result = await t.call("dam agents");

    expect(result.isError).toBeUndefined();
    expect(result.content[0]!.text).toContain("still waiting");
    expect(result.content[0]!.text).toContain("exactly the same query");
    expect(t.searched).toEqual([]);
    expect(t.recorded).toEqual([]);
  });

  // TEST_SCENARIO: the provider fails after the search was allowed. The agent gets the platform's own sentence for the kind of failure, and the install is not charged a search it did not get.
  it.each([
    ["rejected", "refused this search"],
    ["unavailable", "not reachable"],
    ["timeout", "did not answer in time"],
  ] as const)(
    "reports a provider failure (%s) in its own words",
    async (kind, text) => {
      const t = setup({
        decide: allow,
        provider: async () => {
          throw new WebSearchProviderError(kind, 500);
        },
      });

      const result = await t.call("dam agents");

      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).toContain(text);
      expect(t.recorded).toEqual([]);
    },
  );

  // TEST_SCENARIO: a search with no results is still a search the provider ran, so it is returned as an empty list and recorded.
  it("records a search that found nothing", async () => {
    const t = setup({ decide: allow, provider: async () => [] });

    const result = await t.call("dam agents");

    expect(JSON.parse(result.content[0]!.text)).toEqual({ results: [] });
    expect(t.recorded).toHaveLength(1);
  });

  // TEST_SCENARIO: a harness that asked for progress would otherwise see a silent call for minutes and could give up, so the tool sends a progress notification while it waits for the owner, and stops when the call ends.
  it("sends progress while it waits, to a client that asked for it", async () => {
    const t = setup({
      decide: () =>
        new Promise((resolve) => {
          setTimeout(() => {
            resolve({ kind: "waiting" });
          }, 30);
        }),
    });

    await t.call("dam agents", "token-1");
    const sent = t.notifications.length;
    expect(sent).toBeGreaterThanOrEqual(2);
    expect(t.notifications[0]).toMatchObject({
      method: "notifications/progress",
      params: { progressToken: "token-1", progress: 1 },
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(t.notifications).toHaveLength(sent);

    const silent = setup({ decide: async () => ({ kind: "waiting" }) });
    await silent.call("dam agents");
    expect(silent.notifications).toEqual([]);
  });

  // TEST_SCENARIO: a call names a Session that the runtime cannot resolve right now. Whether the run is scheduled is then unknown, and holding a scheduled run's search would wait for nobody, so the search does not run and the gate is not asked.
  it("does not search when the calling Session cannot be resolved", async () => {
    const t = setup({
      decide: allow,
      sessionId: async () => {
        throw new Error("runtime unreachable");
      },
    });

    const result = await t.call("dam agents");

    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toContain("which session is searching");
    expect(t.decided).toEqual([]);
    expect(t.searched).toEqual([]);
  });

  // TEST_SCENARIO: the tool takes a query and nothing else, trimmed, not empty and not longer than the limit, so an agent cannot pass site limits or provider options through it.
  it("takes only a query of a sane length", () => {
    const schema = setup({ decide: allow }).schema();

    expect(schema.parse({ query: "  dam agents  " })).toEqual({
      query: "dam agents",
    });
    expect(Object.keys(schema.shape)).toEqual(["query"]);
    expect(schema.safeParse({ query: "   " }).success).toBe(false);
    expect(
      schema.safeParse({ query: "x".repeat(MAX_QUERY_CHARS + 1) }).success,
    ).toBe(false);
  });
});
