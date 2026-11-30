import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { SessionView } from "api-server-api";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { acpSessionsKeys } from "../../modules/sessions/api/keys.js";
import { useListedRepositories } from "../../modules/sessions/api/queries.js";
import type { AgentView } from "../../types.js";

/**
 * TEST_OVERVIEW: The All agents rows ask an awake Agent's own Session list for
 * their pull requests, and show what it answers. A sleeping Agent gets no
 * query at all, so drawing its rows never wakes it.
 */

const h = vi.hoisted(() => ({ awake: new Set<string>() }));

vi.mock("../../modules/agents/api/queries.js", () => ({
  untilAgentOperable: async () => {},
  useAgentLacksLiveUpdates: () => false,
  useOperableAgentIds: () => h.awake,
}));
vi.mock("../../query-client.js", () => ({ queryClient: {} }));
vi.mock("../../trpc.js", () => ({ trpc: {} }));
vi.mock("../../store.js", () => ({
  useStore: Object.assign(() => null, { getState: () => ({}) }),
}));
vi.mock("../../modules/agents/lib/agent-start.js", () => ({
  askAgainWhenReady: async () => {},
}));
vi.mock("../../modules/assistants/api/assistant-state.js", () => ({
  markAssistantUsed: () => {},
}));
vi.mock("../../modules/sessions/api/acp-session-ops.js", () => ({
  findAgentSession: async () => null,
  listAgentSessionPage: async () => ({ sessions: [], nextCursor: null }),
  readSessionHistory: async () => [],
}));

const repositories = [
  { repository: "acme/web", pullRequests: [{ number: 7, state: "open" }] },
] as unknown as SessionView["repositories"];

const agents = [{ id: "awake" }, { id: "asleep" }] as AgentView[];
const rows = [
  { agentId: "awake", sessionId: "s1" },
  { agentId: "asleep", sessionId: "s2" },
];

function render(client: QueryClient) {
  let read!: ReturnType<typeof useListedRepositories>;
  function Probe() {
    read = useListedRepositories(rows, agents);
    return null;
  }
  renderToStaticMarkup(
    createElement(QueryClientProvider, { client }, createElement(Probe)),
  );
  return read;
}

const agentsAsked = (client: QueryClient) =>
  new Set(
    client
      .getQueryCache()
      .findAll({ queryKey: acpSessionsKeys.all })
      .map((q) => acpSessionsKeys.agentIdOf(q.queryKey)),
  );

describe("pull requests read for All agents rows", () => {
  // TEST_SCENARIO: with one awake and one sleeping Agent, only the awake Agent's list is queried, and the sleeping Agent has no query to wake it.
  it("never queries a sleeping Agent", () => {
    h.awake = new Set(["awake"]);
    const client = new QueryClient();
    render(client);
    expect(agentsAsked(client)).toEqual(new Set(["awake"]));
  });

  // TEST_SCENARIO: once the awake Agent's first page holds the row's Session, the row reads that Session's pull requests; the sleeping Agent's row reads none.
  it("shows the awake Agent's answer", () => {
    h.awake = new Set(["awake"]);
    const client = new QueryClient();
    client.setQueryData(acpSessionsKeys.query("awake", { limit: 50 }), [
      { sessionId: "s1", repositories } as SessionView,
    ]);
    const read = render(client);
    expect(read(rows[0]!)).toBe(repositories);
    expect(read(rows[1]!)).toBeUndefined();
  });
});
