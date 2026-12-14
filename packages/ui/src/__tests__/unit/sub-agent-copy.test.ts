// @vitest-environment happy-dom
// TEST_OVERVIEW: what the web app tells an owner about a sub-agent's copy of its parent's grants. The sub-agents and the parent are read from the Agents the caller sees. A notice on the Providers and network pages says which part of the page was copied, and that a change on it does not reach the other side. Switching a Connection or a provider off on a parent reads, at that moment and for that one Connection, the sub-agents the caller may change Connections on: those that hold it are named with "remove it from them too" ticked, one that could not be read is named apart, and with nothing to name a Connection is removed with no dialog, as before.
import { act, createElement, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentView } from "../../types.js";

const state = vi.hoisted(() => ({
  agents: [] as unknown[],
  grants: new Map<string, string[] | "fails">(),
  confirm: vi.fn(async (..._args: unknown[]) => true),
  mutate: vi.fn(),
  untick: false,
}));

vi.mock("../../brand.js", () => ({ getBrand: () => ({ name: "DAM" }) }));
vi.mock("../../store.js", () => ({
  useStore: (select: (s: Record<string, unknown>) => unknown) =>
    select({ showConfirm: state.confirm, openAgentSettings: vi.fn() }),
}));
vi.mock("../../modules/agents/api/queries.js", () => ({
  useAgents: () => ({ data: { list: state.agents, shared: [] } }),
}));
vi.mock("../../modules/agents/api/mutations.js", () => ({
  useChangeAgentConnections: () => ({ mutate: state.mutate }),
}));
vi.mock("../../trpc.js", () => ({
  trpc: {
    connections: {
      getAgentConnections: {
        queryOptions: ({ agentId }: { agentId: string }) => ({ agentId }),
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

const agent = (
  id: string,
  parentId: string | null,
  permissions: string[] = ["connections:manage"],
) =>
  ({ id, name: id, parentId, access: { permissions } }) as unknown as AgentView;

/* UNIT_BOUNDARY_DESCRIPTION: the words an element shows, as the browser reads them from its markup. */
const text = (element: ReactElement) => {
  const holder = document.createElement("div");
  holder.innerHTML = renderToStaticMarkup(element);
  return holder.textContent ?? "";
};

const notice = (agentId: string, section: "providers" | "network") =>
  text(createElement(SubAgentCopyNotice, { agentId, section }));

beforeEach(() => {
  state.agents = [
    agent("builder", null),
    agent("tester", "builder"),
    agent("checker", "builder"),
    agent("viewer", "builder", ["connections:read"]),
    agent("scratch", null),
  ];
  state.grants = new Map();
  state.untick = false;
  state.confirm.mockImplementation(async (message: unknown) => {
    if (!state.untick) return true;
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    act(() => root.render(message as ReactElement));
    act(() =>
      container
        .querySelector<HTMLElement>('[data-testid="remove-from-sub-agents"]')!
        .click(),
    );
    act(() => root.unmount());
    container.remove();
    return true;
  });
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

describe("the copy notice", () => {
  // TEST_SCENARIO: on builder's network page the notice names its three sub-agents, says only the web search control was copied and that a change here does not reach them; on tester's network page it names builder; an Agent with neither shows nothing.
  it("says what was copied, on the parent and on the sub-agent", () => {
    expect(notice("builder", "network")).toBe(
      "Its sub-agents tester, checker and viewer each got a copy of this agent's web search control when they were made. A change here does not reach them. No network rule was copied.",
    );
    expect(notice("tester", "network")).toBe(
      "This agent is a sub-agent of builder. It got a copy of its parent's web search control when it was made, and a change to its parent does not reach it. No network rule was copied.",
    );
    expect(notice("scratch", "providers")).toBe("");
  });

  // TEST_SCENARIO: a parent with one sub-agent is told of it in the singular.
  it("speaks of one sub-agent as one", () => {
    state.agents = [agent("builder", null), agent("tester", "builder")];
    expect(notice("builder", "providers")).toBe(
      "Its sub-agent tester got a copy of one of this agent's providers when it was made. A change here does not reach it.",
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
    section: "connections" as const,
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

  // TEST_SCENARIO: tester holds GitHub, checker does not, and viewer holds it but the caller may not change viewer's Connections. The dialog names tester alone, with the box ticked, and confirming removes GitHub from tester too.
  it("names the sub-agents that hold it and removes it from them", async () => {
    const unmount = mount();
    state.grants.set("tester", ["github"]);
    state.grants.set("viewer", ["github"]);
    expect(await remove(request)).toBe(true);
    expect(state.confirm).toHaveBeenCalledWith(
      expect.anything(),
      "Remove GitHub from this agent?",
      { kind: "destructive", confirmLabel: "Remove" },
    );
    expect(asked()).toContain(
      "Its sub-agent tester holds it too. Removing it from this agent leaves it on that sub-agent.",
    );
    expect(asked()).not.toContain("viewer");
    expect(state.mutate).toHaveBeenCalledTimes(1);
    expect(state.mutate).toHaveBeenCalledWith({
      agentId: "tester",
      grant: [],
      revoke: ["github"],
    });
    unmount();
  });

  // TEST_SCENARIO: the owner unticks the box: GitHub leaves builder, and tester keeps its copy.
  it("leaves the sub-agents their copy when the box is unticked", async () => {
    const unmount = mount();
    state.grants.set("tester", ["github"]);
    state.untick = true;
    expect(await remove(request)).toBe(true);
    expect(state.mutate).not.toHaveBeenCalled();
    unmount();
  });

  // TEST_SCENARIO: the owner cancels: nothing is removed anywhere.
  it("removes nothing when the owner cancels", async () => {
    const unmount = mount();
    state.grants.set("tester", ["github"]);
    state.confirm.mockResolvedValueOnce(false);
    expect(await remove(request)).toBe(false);
    expect(state.mutate).not.toHaveBeenCalled();
    unmount();
  });

  // TEST_SCENARIO: checker's Connections cannot be read. The dialog says so by name instead of treating it as holding nothing, and removes nothing from it.
  it("names a sub-agent it could not read apart", async () => {
    const unmount = mount();
    state.grants.set("checker", "fails");
    expect(await remove(request)).toBe(true);
    expect(asked()).toContain(
      "Could not check checker: look at its Connections page.",
    );
    expect(state.mutate).not.toHaveBeenCalled();
    unmount();
  });

  // TEST_SCENARIO: the Providers page always asks before a provider leaves an Agent, so with no sub-agent holding it the dialog still shows, with its own words and no offer.
  it("still asks when the page always asks", async () => {
    const unmount = mount();
    expect(
      await remove({
        ...request,
        section: "providers",
        alwaysAsk: true,
        body: "Its schedules stop.",
      }),
    ).toBe(true);
    expect(asked()).toBe("Its schedules stop.");
    unmount();
  });
});
