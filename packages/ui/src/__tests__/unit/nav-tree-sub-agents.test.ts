// TEST_OVERVIEW: the tree draws the groups of an Agent's sub-agents one level in under the Agent's own group, in a group a screen reader names as the Agent's sub-agents, in the own Agents and in Shared with me alike. An Agent with no sub-agent has nothing under it.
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
    select({ setSidebarAgent: () => {} }),
}));
vi.mock("../../modules/agents/hooks/use-sidebar-agents.js", () => ({
  useSidebarAgents: () => ({ agents: fake.agents }),
  useSidebarSharedAgents: () => ({ shared: fake.shared }),
}));
vi.mock("../../modules/agents/api/queries.js", () => ({
  useAgents: () => ({ isPending: false }),
}));
vi.mock("../../modules/agents/components/create-agent-menu.js", () => ({
  CreateAgentMenu: () => null,
}));
vi.mock("../../modules/agents/hooks/use-sidebar-order-actions.js", () => ({
  useSidebarOrderActions: () => ({ ready: true }),
}));
vi.mock("../../modules/sessions/api/session-pins.js", () => ({
  useSessionPins: () => ({ pins: [] }),
}));
vi.mock("../../modules/spend/hooks/use-stopped-agents.js", () => ({
  useStoppedAgents: () => new Map(),
}));
vi.mock("../../modules/nav-tree/hooks/use-fold-state.js", () => ({
  useFoldState: () => ({}),
}));
vi.mock("../../modules/nav-tree/hooks/use-shared-unfold.js", () => ({
  useSharedUnfold: () => ({ isUnfolded: () => false }),
}));
vi.mock("../../modules/nav-tree/hooks/use-tree-read.js", () => ({
  useTreeRead: () => ({ state: "ready" }),
}));
vi.mock("../../modules/nav-tree/hooks/use-group-rows.js", () => ({
  useGroupRows: (agents: AgentView[]) =>
    new Map(agents.map((a) => [a.id, { pinned: [], recent: [], more: null }])),
}));
vi.mock("../../modules/nav-tree/components/nav-tree-group.js", () => ({
  NavTreeGroup: ({ agent }: { agent: AgentView }) =>
    createElement("section", { "data-agent-id": agent.id }),
}));
vi.mock("../../modules/nav-tree/components/nav-tree-shared-group.js", () => ({
  NavTreeSharedGroup: ({ agent }: { agent: AgentView }) =>
    createElement("section", { "data-agent-id": agent.id }),
}));

const { NavTree } =
  await import("../../modules/nav-tree/components/nav-tree.js");
const { NavTreeShared } =
  await import("../../modules/nav-tree/components/nav-tree-shared.js");

const agent = (id: string, parentId: string | null = null) =>
  ({ id, name: id, parentId }) as unknown as AgentView;

const under = (markup: string, parent: string) =>
  new RegExp(
    `<div role="group" aria-label="Sub-agents of ${parent}"[^>]*>(.*?)</div>`,
  ).exec(markup)?.[1] ?? null;

// TEST_SCENARIO: builder holds tester; tester's group follows builder's, inside the group named "Sub-agents of builder"; scratch has none.
it("puts a sub-agent's group under its parent's", () => {
  fake.agents = [
    agent("builder"),
    agent("scratch"),
    agent("tester", "builder"),
  ];
  const markup = renderToStaticMarkup(
    createElement(NavTree, { stickyHeaderClassName: "" }),
  );
  expect(under(markup, "builder")).toBe(
    '<section data-agent-id="tester"></section>',
  );
  expect(markup).not.toContain("Sub-agents of scratch");
  expect(markup.indexOf('"builder"')).toBeLessThan(markup.indexOf('"tester"'));
  expect(markup.indexOf('"tester"')).toBeLessThan(markup.indexOf('"scratch"'));
});

// TEST_SCENARIO: an editor of builder sees builder and tester under Shared with me; tester sits under builder there too.
it("puts a shared sub-agent's group under its shared parent's", () => {
  fake.shared = [agent("builder"), agent("tester", "builder")];
  const markup = renderToStaticMarkup(
    createElement(NavTreeShared, { stickyHeaderClassName: "" }),
  );
  expect(under(markup, "builder")).toBe(
    '<section data-agent-id="tester"></section>',
  );
});

// TEST_SCENARIO: no Agent has a sub-agent; the tree has no sub-agents group.
it("adds nothing when no Agent has a sub-agent", () => {
  fake.agents = [agent("builder"), agent("scratch")];
  expect(
    renderToStaticMarkup(createElement(NavTree, { stickyHeaderClassName: "" })),
  ).not.toContain("Sub-agents of");
});
