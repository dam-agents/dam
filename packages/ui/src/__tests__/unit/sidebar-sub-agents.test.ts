// TEST_OVERVIEW: the sidebar's Agents and Shared with me sections draw a sub-agent's row one level in under its parent's, in a list a screen reader names as the parent's sub-agents. An Agent with no sub-agent has no list under it, so a list with no sub-agents looks as it did.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

import type { AgentView } from "../../types.js";

const fake = vi.hoisted(() => ({
  agents: [] as unknown[],
  shared: [] as unknown[],
}));

vi.hoisted(() => vi.stubGlobal("window", new EventTarget()));
vi.mock("../../store.js", () => ({
  useStore: (select: (s: unknown) => unknown) =>
    select({
      view: "home",
      sidebarAgent: null,
      openAgentSettings: () => {},
      setSidebarAgent: () => {},
      setSidebarBackFrom: () => {},
      selectAgent: () => {},
    }),
}));
vi.mock("../../modules/agents/hooks/use-sidebar-agents.js", () => ({
  useSidebarAgents: () => ({
    agents: fake.agents,
    openAgentId: null,
    sidebarAgent: null,
    unreadAgentIds: new Set(),
  }),
  useSidebarSharedAgents: () => ({
    shared: fake.shared,
    openAgentId: null,
    sidebarAgent: null,
  }),
}));
vi.mock("../../modules/agents/hooks/use-sidebar-order-actions.js", () => ({
  useSidebarOrderActions: () => ({
    ready: true,
    moveAgent: () => {},
    stepAgent: () => {},
  }),
}));
vi.mock("../../modules/home/hooks/use-activity-sessions.js", () => ({
  useActivitySessions: () => ({ items: [], unreadable: false }),
}));
vi.mock("../../modules/agents/api/queries.js", () => ({
  useAgents: () => ({ data: undefined }),
  findAgent: () => null,
}));
vi.mock("../../modules/sessions/api/queries.js", () => ({
  useAgentsWithUnreadListedSessions: () => new Set(),
}));
vi.mock("../../modules/sessions/hooks/use-start-session.js", () => ({
  useStartSession: () => () => {},
}));
vi.mock("../../modules/sessions/lib/agent-session-filters.js", () => ({
  useAgentSessionFilters: () => new Set(),
}));
vi.mock("../../modules/spend/hooks/use-stopped-agents.js", () => ({
  useStoppedAgents: () => new Map(),
}));
vi.mock("../../modules/agents/components/sidebar-agent-actions.js", () => ({
  SidebarAgentActions: () => null,
}));
vi.mock("../../modules/agents/components/create-agent-menu.js", () => ({
  CreateAgentMenu: () => null,
}));
vi.mock("../../modules/agents/hooks/use-auto-wake-on-sidebar-open.js", () => ({
  useAutoWakeOnSidebarOpen: () => {},
}));
vi.mock("../../modules/agents/hooks/use-order-drag.js", () => ({
  useOrderDrag: () => ({ dragProps: {}, indicator: null }),
}));

const { SidebarAgents } =
  await import("../../modules/agents/components/sidebar-agents.js");
const { SidebarSharedAgents } =
  await import("../../modules/agents/components/sidebar-shared-agents.js");

const agent = (id: string, parentId: string | null = null) =>
  ({
    id,
    name: id,
    parentId,
    avatar: null,
    access: { role: "owner", editors: [], permissions: [] },
  }) as unknown as AgentView;

const render = () =>
  renderToStaticMarkup(
    createElement(SidebarAgents, { stickyHeaderClassName: "" }),
  );

const subList = (markup: string, parent: string) =>
  new RegExp(`<ul aria-label="Sub-agents of ${parent}"[^>]*>(.*?)</ul>`).exec(
    markup,
  )?.[1] ?? null;

// TEST_SCENARIO: builder holds tester; tester's row is in the list named "Sub-agents of builder", inside builder's item, and scratch has no list under it.
it("draws a sub-agent's row under its parent's", () => {
  fake.agents = [
    agent("builder"),
    agent("tester", "builder"),
    agent("scratch"),
  ];
  const markup = render();
  const under = subList(markup, "builder");
  expect(under).toContain('data-agent-id="tester"');
  expect(under).not.toContain('data-agent-id="scratch"');
  expect(markup).not.toContain('aria-label="Sub-agents of scratch"');
  expect(markup.match(/data-testid="sidebar-agent-row"/g)).toHaveLength(3);
});

// TEST_SCENARIO: with no sub-agents, nothing is nested.
it("draws no list under an Agent with none", () => {
  fake.agents = [agent("builder"), agent("scratch")];
  expect(render()).not.toContain('data-testid="sidebar-sub-agents"');
});

// TEST_SCENARIO: an editor of builder sees builder and tester under Shared with me; tester's row is under builder's there too.
it("draws a shared sub-agent's row under its shared parent's", () => {
  fake.shared = [agent("builder"), agent("tester", "builder")];
  const markup = renderToStaticMarkup(
    createElement(SidebarSharedAgents, { stickyHeaderClassName: "" }),
  );
  expect(subList(markup, "builder")).toContain('data-agent-id="tester"');
});
