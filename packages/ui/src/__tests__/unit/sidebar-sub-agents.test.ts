// TEST_OVERVIEW: the sidebar's Agents and Shared with me sections draw a sub-agent's row one level in under its parent's, in a list a screen reader names as the parent's sub-agents. An Agent with no sub-agent has no list under it, so a list with no sub-agents looks as it did. In an agent view the sections keep the open Agent's family in view: its parent when it is a sub-agent, with the parent's sub-agents under it, and the open one highlighted.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

import type { AgentView } from "../../types.js";

const fake = vi.hoisted(() => ({
  agents: [] as unknown[],
  shared: [] as unknown[],
  sidebarAgent: null as string | null,
}));

vi.hoisted(() => vi.stubGlobal("window", new EventTarget()));
vi.mock("../../store.js", () => ({
  useStore: (select: (s: unknown) => unknown) =>
    select({
      view: "home",
      sidebarAgent: fake.sidebarAgent,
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
    sidebarAgent: fake.sidebarAgent,
    unreadAgentIds: new Set(),
  }),
  useSidebarSharedAgents: () => ({
    shared: fake.shared,
    openAgentId: null,
    sidebarAgent: fake.sidebarAgent,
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

beforeEach(() => {
  fake.sidebarAgent = null;
});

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

const shownRows = (markup: string) =>
  [...markup.matchAll(/data-agent-id="([^"]+)"/g)].map(([, id]) => id);

// TEST_SCENARIO: the user opens builder; its view lists builder with tester and checker under it, and not scratch.
it("keeps an open Agent's sub-agents under it", () => {
  fake.agents = [
    agent("builder"),
    agent("tester", "builder"),
    agent("scratch"),
    agent("checker", "builder"),
  ];
  fake.sidebarAgent = "builder";
  const markup = render();
  expect(subList(markup, "builder")).toContain('data-agent-id="tester"');
  expect(subList(markup, "builder")).toContain('data-agent-id="checker"');
  expect(shownRows(markup)).toEqual(["builder", "tester", "checker"]);
});

// TEST_SCENARIO: the user picks tester under builder; the view still lists builder with both sub-agents, and only tester's row is the selected one.
it("keeps the family in view when a sub-agent is open", () => {
  fake.agents = [
    agent("builder"),
    agent("tester", "builder"),
    agent("scratch"),
    agent("checker", "builder"),
  ];
  fake.sidebarAgent = "tester";
  const markup = render();
  expect(shownRows(markup)).toEqual(["builder", "tester", "checker"]);
  expect(subList(markup, "builder")).toContain('data-agent-id="tester"');
  const selected = [
    ...markup.matchAll(
      /<div class="group group\/agent relative flex items-center rounded-lg transition-colors bg-muted"[^>]*>[^]*?data-agent-id="([^"]+)"/g,
    ),
  ].map(([, id]) => id);
  expect(selected).toEqual(["tester"]);
});

// TEST_SCENARIO: an editor of builder opens tester under Shared with me; the view lists the shared parent builder with tester under it.
it("keeps a shared sub-agent's shared parent in view", () => {
  fake.shared = [agent("builder"), agent("tester", "builder")];
  fake.sidebarAgent = "tester";
  const markup = renderToStaticMarkup(
    createElement(SidebarSharedAgents, { stickyHeaderClassName: "" }),
  );
  expect(subList(markup, "builder")).toContain("tester");
});
