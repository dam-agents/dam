// TEST_OVERVIEW: An agent this tab just created lists no sessions, so its session list starts empty instead of loading. The empty list counts as already stale, so the first read the agent can answer replaces it.
import type { QueryClient } from "@tanstack/react-query";
import { QueryObserver } from "@tanstack/react-query";
import { SESSION_CATEGORIES } from "api-server-api";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const client = vi.hoisted(() => ({ current: null as QueryClient | null }));
vi.mock("../../query-client.js", async () => {
  const { QueryClient } = await import("@tanstack/react-query");
  client.current = new QueryClient();
  return { queryClient: client.current };
});
vi.mock("../../store.js", () => ({ useStore: { getState: () => ({}) } }));
vi.mock("../../api.js", () => ({ api: {} }));
vi.mock("../../modules/agents/agent-trpc.js", () => ({ agentTrpc: vi.fn() }));

const { acpSessionsKeys } = await import("../../modules/sessions/api/keys.js");
const { seedEmptySessionList, useAgentsWithUnreadListedSessions } =
  await import("../../modules/sessions/api/queries.js");

it("lists nothing at once, then reads the agent's real list", async () => {
  const queryClient = client.current as QueryClient;
  const key = acpSessionsKeys.pagesOf("agent-new", SESSION_CATEGORIES);
  seedEmptySessionList("agent-new", SESSION_CATEGORIES);

  expect(queryClient.getQueryData(key)).toEqual({
    pages: [{ sessions: [], nextCursor: null }],
    pageParams: [null],
  });

  const real = { pages: [{ sessions: [{ sessionId: "s1" }] }] };
  const queryFn = vi.fn(async () => real);
  const observer = new QueryObserver(queryClient, {
    queryKey: key,
    queryFn,
    staleTime: 5_000,
  });
  const unsubscribe = observer.subscribe(() => {});
  await vi.waitFor(() => expect(queryClient.getQueryData(key)).toEqual(real), {
    interval: 1,
  });
  expect(queryFn).toHaveBeenCalledOnce();
  unsubscribe();
});

describe("acpSessionsKeys.pagesOf", () => {
  // TEST_SCENARIO: Turning a filter off and on again appends it to the end of the filter; the same set must keep its cache entry, so the pages loaded with "Show older sessions" stay.
  it("gives the same key to the same categories in any order", () => {
    expect(acpSessionsKeys.pagesOf("a", ["scheduled", "chats"])).toEqual(
      acpSessionsKeys.pagesOf("a", ["chats", "scheduled"]),
    );
  });
});

it("TEST_SCENARIO: an unread Session on a later page of an Agent's own list marks that Agent, and a read list does not", () => {
  const session = (agentId: string, sessionId: string, unread: boolean) => ({
    agentId,
    sessionId,
    updatedAt: "2026-10-20T10:00:00Z",
    seenAt: unread ? "2026-10-20T09:00:00Z" : "2026-10-20T10:00:00Z",
  });
  function unreadAgents(openSessionId: string | null): string[] {
    let ids: ReadonlySet<string> = new Set();
    renderToStaticMarkup(
      createElement(() => {
        ids = useAgentsWithUnreadListedSessions(openSessionId);
        return null;
      }),
    );
    return [...ids].sort();
  }
  client.current!.setQueryData(
    acpSessionsKeys.pagesOf("a", SESSION_CATEGORIES),
    {
      pages: [
        { sessions: [session("a", "a1", false)], nextCursor: "c" },
        { sessions: [session("a", "a2", true)], nextCursor: null },
      ],
      pageParams: [null, "c"],
    },
  );
  client.current!.setQueryData(
    acpSessionsKeys.pagesOf("b", SESSION_CATEGORIES),
    {
      pages: [{ sessions: [session("b", "b1", false)], nextCursor: null }],
      pageParams: [null],
    },
  );
  expect(unreadAgents(null)).toEqual(["a"]);
  expect(unreadAgents("a2")).toEqual([]);
});
