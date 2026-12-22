// @vitest-environment happy-dom
// TEST_OVERVIEW: what the web app tells an owner about how a sub-agent holds what its parent holds. The sub-agents and the parent are read from the Agents the caller sees. A notice on the Providers and Connections pages says a sub-agent holds them only as its parent holds them and loses one when its parent does; on the network page it says the web search control was copied, and that a change on it does not reach the other side. Switching a Connection or a provider off on a parent reads, at that moment and for that one Connection, the sub-agents whose Connections the caller may read: those that hold it are named as losing it too, one that could not be read is named apart, and with nothing to name a Connection is removed with no dialog, as before. The page removes it from the parent alone: the server takes it from the sub-agents. Where the owner sets what one grant reaches, and where the Connections page lists the Agents that hold a Connection, a sub-agent is marked as one, so those places offer no change of its grant.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ConnectionHolders } from "../../modules/connections/hooks/use-connection-holders.js";
import type { AgentView } from "../../types.js";

const state = vi.hoisted(() => ({
  agents: [] as unknown[],
  grants: new Map<string, string[] | "fails">(),
  confirm: vi.fn(async (..._args: unknown[]) => true),
  mutate: vi.fn(),
}));

vi.mock("../../brand.js", () => ({ getBrand: () => ({ name: "DAM" }) }));
vi.mock("../../store.js", () => ({
  useStore: (select: (s: Record<string, unknown>) => unknown) =>
    select({ showConfirm: state.confirm, openAgentSettings: vi.fn() }),
}));
vi.mock("../../modules/agents/api/queries.js", () => ({
  useAgents: () => ({ data: { list: state.agents, shared: [] } }),
  useAgent: (id: string) =>
    (state.agents as AgentView[]).find((a) => a.id === id) ?? null,
}));
vi.mock("../../modules/agents/api/mutations.js", () => ({
  useChangeAgentConnections: () => ({ mutate: state.mutate }),
}));
vi.mock("../../trpc.js", () => ({
  trpc: {
    connections: {
      getAgentConnections: {
        queryOptions: ({ agentId }: { agentId: string }) => ({
          agentId,
          queryKey: ["agent-connections", agentId],
          queryFn: async () => ({
            connections: ((state.grants.get(agentId) ?? []) as string[]).map(
              (connectionId) => ({ connectionId }),
            ),
          }),
        }),
      },
    },
  },
}));
vi.mock("../../query-client.js", () => ({
  queryClient: {
    fetchQuery: async ({ agentId }: { agentId: string }) => {
      const held = state.grants.get(agentId) ?? [];
      if (held === "fails") throw new Error("unavailable");
      return { connections: held.map((connectionId) => ({ connectionId })) };
    },
  },
}));

const { subAgentsOf, parentOf } =
  await import("../../modules/agents/lib/sub-agents.js");
const { SubAgentCopyNotice } =
  await import("../../modules/agents/components/sub-agent-copy-notice.js");
const { useRemoveFromSubAgents } =
  await import("../../modules/agents/hooks/use-remove-from-sub-agents.js");
const { useGrantScopeAgent } =
  await import("../../modules/connections/hooks/use-grant-scope-agent.js");
const { useConnectionHolders } =
  await import("../../modules/connections/hooks/use-connection-holders.js");

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

const agent = (
  id: string,
  parentId: string | null,
  permissions: string[] = ["connections:read", "connections:manage"],
) =>
  ({
    id,
    name: id,
    parentId,
    access: { role: "owner", permissions },
  }) as unknown as AgentView;

/* UNIT_BOUNDARY_DESCRIPTION: the words an element shows, as the browser reads them from its markup. */
const text = (element: ReactElement) => {
  const holder = document.createElement("div");
  holder.innerHTML = renderToStaticMarkup(element);
  return holder.textContent ?? "";
};

const notice = (
  agentId: string,
  section: "providers" | "connections" | "network",
) => text(createElement(SubAgentCopyNotice, { agentId, section }));

beforeEach(() => {
  state.agents = [
    agent("builder", null),
    agent("tester", "builder"),
    agent("checker", "builder"),
    agent("viewer", "builder", ["connections:read"]),
    agent("scratch", null),
  ];
  state.grants = new Map();
});
afterEach(() => vi.clearAllMocks());

describe("the sub-agents and the parent of an Agent", () => {
  // TEST_SCENARIO: builder's sub-agents are the Agents whose stored parent it is; tester's parent is builder; an Agent with no parent, and one whose parent the caller does not see, have none.
  it("are read from the Agents the caller sees", () => {
    const agents = [...(state.agents as AgentView[]), agent("orphan", "gone")];
    expect(subAgentsOf("builder", agents).map((a) => a.id)).toEqual([
      "tester",
      "checker",
      "viewer",
    ]);
    expect(parentOf("tester", agents)?.id).toBe("builder");
    expect(parentOf("scratch", agents)).toBeNull();
    expect(parentOf("orphan", agents)).toBeNull();
  });
});

describe("the notice", () => {
  // TEST_SCENARIO: on builder's network page the notice names its three sub-agents, says they reach only what the rules here allow too, and that the web search control was copied and a change to it here does not reach them; on tester's network page it names builder; an Agent with neither shows nothing.
  it("says what was copied of the network page, on the parent and on the sub-agent", () => {
    expect(notice("builder", "network")).toBe(
      "Its sub-agents tester, checker and viewer each have network rules of their own, and reach only what the rules here allow too. They got a copy of this agent's web search control when they were made, and a change to that here does not reach them.",
    );
    expect(notice("tester", "network")).toBe(
      "This agent is a sub-agent of builder. Its network rules are its own, and it reaches only what its parent's rules allow too: allow a host on its parent first. It got a copy of its parent's web search control when it was made, and a change to that on its parent does not reach it.",
    );
    expect(notice("scratch", "providers")).toBe("");
  });

  // TEST_SCENARIO: a provider is no copy: on tester's Providers page the notice says tester holds only providers builder holds and loses one when builder does; on builder's it says so of its three sub-agents.
  it("says a sub-agent holds only providers its parent holds", () => {
    expect(notice("tester", "providers")).toBe(
      "This agent is a sub-agent of builder. It holds only providers its parent holds, and it loses a provider when its parent does.",
    );
    expect(notice("builder", "providers")).toBe(
      "Its sub-agents tester, checker and viewer hold only providers this agent holds, and lose a provider when this agent does.",
    );
  });

  // TEST_SCENARIO: on tester's Connections page the notice says tester holds each connection as builder holds it, that what one reaches and its tool access are changed on builder, and that the platform's own connection is the exception; on builder's it says a change there reaches its sub-agents at once.
  it("says a sub-agent holds each connection as its parent holds it", () => {
    expect(notice("tester", "connections")).toBe(
      "This agent is a sub-agent of builder. It holds each connection as its parent holds it. Change what a connection reaches, or its tool access, on its parent: this agent follows at once. It loses a connection when its parent does. The DAM connection is each agent's own.",
    );
    expect(notice("builder", "connections")).toBe(
      "Its sub-agents tester, checker and viewer hold connections only as this agent holds them. A change here reaches them at once, and they lose a connection when this agent does. The DAM connection is each agent's own.",
    );
  });

  // TEST_SCENARIO: a parent with one sub-agent is told of it in the singular.
  it("speaks of one sub-agent as one", () => {
    state.agents = [agent("builder", null), agent("tester", "builder")];
    expect(notice("builder", "providers")).toBe(
      "Its sub-agent tester holds only providers this agent holds, and loses a provider when this agent does.",
    );
    expect(notice("builder", "connections")).toBe(
      "Its sub-agent tester holds connections only as this agent holds them. A change here reaches it at once, and it loses a connection when this agent does. The DAM connection is each agent's own.",
    );
  });
});

describe("removing a Connection from a parent", () => {
  let remove: ReturnType<typeof useRemoveFromSubAgents>;
  const mount = (agentId = "builder") => {
    function Probe() {
      remove = useRemoveFromSubAgents(agentId);
      return null;
    }
    const container = document.createElement("div");
    const root = createRoot(container);
    act(() => root.render(createElement(Probe)));
    return () => act(() => root.unmount());
  };
  const request = {
    connectionId: "github",
    title: "Remove GitHub from this agent?",
    confirmLabel: "Remove",
  };
  const asked = () => text(state.confirm.mock.calls[0]![0] as ReactElement);

  // TEST_SCENARIO: no sub-agent of builder holds GitHub, so switching it off asks nothing and removes it from builder alone, as before sub-agents.
  it("asks nothing when no sub-agent holds it", async () => {
    const unmount = mount();
    state.grants.set("tester", ["slack"]);
    expect(await remove(request)).toBe(true);
    expect(state.confirm).not.toHaveBeenCalled();
    expect(state.mutate).not.toHaveBeenCalled();
    unmount();
  });

  // TEST_SCENARIO: tester holds GitHub, checker does not, and viewer holds it though the caller may only read viewer's Connections. Both lose it with builder, so the dialog names both and offers no choice. A sub-agent whose Connections the caller may not read is not read, so it is named nowhere. Confirming lets builder's removal go ahead and removes nothing from them here: the server takes it from them.
  it("names the sub-agents that lose it, and removes nothing from them itself", async () => {
    state.agents = [...state.agents, agent("hidden", "builder", [])];
    const unmount = mount();
    state.grants.set("tester", ["github"]);
    state.grants.set("viewer", ["github"]);
    state.grants.set("hidden", "fails");
    expect(await remove(request)).toBe(true);
    expect(state.confirm).toHaveBeenCalledWith(
      expect.anything(),
      "Remove GitHub from this agent?",
      { kind: "destructive", confirmLabel: "Remove" },
    );
    expect(asked()).toBe("Its sub-agents tester and viewer lose it too.");
    expect(state.mutate).not.toHaveBeenCalled();
    unmount();
  });

  // TEST_SCENARIO: one sub-agent holds it, and the dialog speaks of it as one.
  it("speaks of one sub-agent that loses it as one", async () => {
    const unmount = mount();
    state.grants.set("tester", ["github"]);
    expect(await remove(request)).toBe(true);
    expect(asked()).toBe("Its sub-agent tester loses it too.");
    unmount();
  });

  // TEST_SCENARIO: the owner cancels: the removal from builder does not go ahead.
  it("stops the removal when the owner cancels", async () => {
    const unmount = mount();
    state.grants.set("tester", ["github"]);
    state.confirm.mockResolvedValueOnce(false);
    expect(await remove(request)).toBe(false);
    unmount();
  });

  // TEST_SCENARIO: checker's Connections cannot be read. The dialog says so by name instead of treating it as holding nothing, and says what happens if it does hold it.
  it("names a sub-agent it could not read apart", async () => {
    const unmount = mount();
    state.grants.set("checker", "fails");
    expect(await remove(request)).toBe(true);
    expect(asked()).toBe(
      "Could not check checker. If it holds it, it loses it too.",
    );
    unmount();
  });

  // TEST_SCENARIO: the Providers page always asks before a provider leaves an Agent, so with no sub-agent holding it the dialog still shows, with its own words and nothing about sub-agents.
  it("still asks when the page always asks", async () => {
    const unmount = mount();
    expect(
      await remove({
        ...request,
        alwaysAsk: true,
        body: "Its schedules stop.",
      }),
    ).toBe(true);
    expect(asked()).toBe("Its schedules stop.");
    unmount();
  });
});

describe("a sub-agent where a grant is changed", () => {
  // TEST_SCENARIO: the owner opens tester's Connections, and builder's. The Agent whose grants the dialogs change is marked a sub-agent for tester, which holds its connections as builder holds them, and not for builder.
  it("is marked on the Agent whose grants the owner sets", () => {
    expect(useGrantScopeAgent("tester")).toEqual({
      id: "tester",
      name: "tester",
      subAgent: true,
    });
    expect(useGrantScopeAgent("builder")).toEqual({
      id: "builder",
      name: "builder",
    });
  });

  // TEST_SCENARIO: builder and its sub-agent tester both hold GitHub. The Agents that hold it, as the Connections page lists them, mark tester a sub-agent and builder not.
  it("is marked among the Agents that hold a Connection", async () => {
    state.grants.set("builder", ["github"]);
    state.grants.set("tester", ["github"]);
    let holders: ConnectionHolders | null = null;
    function Probe() {
      holders = useConnectionHolders();
      return null;
    }
    const root = createRoot(document.createElement("div"));
    await act(async () =>
      root.render(
        createElement(
          QueryClientProvider,
          { client: new QueryClient() },
          createElement(Probe),
        ),
      ),
    );
    await act(async () => {
      await vi.waitFor(() => expect(holders).not.toBeNull());
    });
    expect(holders!.get("github")).toEqual([
      { id: "builder", name: "builder" },
      { id: "tester", name: "tester", subAgent: true },
    ]);
    act(() => root.unmount());
  });
});
