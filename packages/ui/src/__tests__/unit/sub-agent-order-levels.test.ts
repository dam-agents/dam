// @vitest-environment happy-dom
// TEST_OVERVIEW: a sub-agent's row moves only among the rows at its own level, in today's nav and in the tree. A drag from a sub-agent onto a top-level row, or the other way, shows no drop indicator and moves nothing, so the stored order is unchanged; a drag between two sub-agents of one parent still shows the indicator and moves the row.
import { act, createElement, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentView } from "../../types.js";

const fake = vi.hoisted(() => ({
  agents: [] as unknown[],
  moved: [] as unknown[][],
}));

vi.mock("../../store.js", () => ({
  useStore: (select: (s: unknown) => unknown) =>
    select({
      view: "home",
      sidebarAgent: null,
      openAgentSettings: () => {},
      setSidebarAgent: () => {},
      setSidebarBackFrom: () => {},
    }),
}));
vi.mock("../../modules/agents/hooks/use-sidebar-agents.js", () => ({
  useSidebarAgents: () => ({
    agents: fake.agents,
    openAgentId: null,
    sidebarAgent: null,
    unreadAgentIds: new Set(),
  }),
}));
vi.mock("../../modules/agents/hooks/use-sidebar-order-actions.js", () => ({
  useSidebarOrderActions: () => ({
    ready: true,
    moveAgent: (...args: unknown[]) => fake.moved.push(args),
    stepAgent: () => {},
  }),
}));
vi.mock("../../modules/home/hooks/use-activity-sessions.js", () => ({
  useActivitySessions: () => ({ items: [], unreadable: false }),
}));
vi.mock("../../modules/agents/api/queries.js", () => ({
  useAgents: () => ({ data: undefined, isPending: false }),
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
vi.mock("../../modules/sessions/api/session-pins.js", () => ({
  useSessionPins: () => ({ pins: [] }),
}));
vi.mock("../../modules/nav-tree/hooks/use-fold-state.js", () => ({
  useFoldState: () => ({}),
}));
vi.mock("../../modules/nav-tree/hooks/use-tree-read.js", () => ({
  useTreeRead: () => ({ state: "ready" }),
}));
vi.mock("../../modules/nav-tree/hooks/use-group-rows.js", () => ({
  useGroupRows: (agents: AgentView[]) =>
    new Map(agents.map((a) => [a.id, { pinned: [], recent: [], more: null }])),
}));
vi.mock("../../modules/nav-tree/components/nav-tree-group.js", async () => {
  const { NavTreeGroupHeader } =
    await import("../../modules/nav-tree/components/nav-tree-group-header.js");
  return {
    NavTreeGroup: (props: {
      agent: AgentView;
      orderScope: string;
      orderReady: boolean;
      onMove: () => void;
      onStep: () => void;
    }) =>
      createElement(NavTreeGroupHeader, {
        ...props,
        folded: false,
        hasRows: false,
        alert: false,
        stopped: null,
        stickyHeaderClassName: "",
        onToggleFold: () => {},
        onNew: null,
        onOpenPeople: () => {},
        actions: null,
      }),
  };
});

const { TooltipProvider } = await import("@/components/ui/tooltip");
const { SidebarAgents } =
  await import("../../modules/agents/components/sidebar-agents.js");
const { NavTree } =
  await import("../../modules/nav-tree/components/nav-tree.js");

const owner = { role: "owner", editors: [], permissions: [] };
const agent = (id: string, parentId: string | null = null) =>
  ({
    id,
    name: id,
    parentId,
    avatar: null,
    access: owner,
  }) as unknown as AgentView;

let root: ReturnType<typeof createRoot>;
let container: HTMLDivElement;

beforeEach(() => {
  fake.agents = [
    agent("builder"),
    agent("tester", "builder"),
    agent("linter", "builder"),
    agent("scratch"),
  ];
  fake.moved = [];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function mount(element: ReactElement) {
  act(() => root.render(createElement(TooltipProvider, null, element)));
}

/* UNIT_BOUNDARY_DESCRIPTION: the element that carries an Agent's drag in a nav: today's row, or the tree's group header. */
type Draggable = (agentId: string) => HTMLElement;

const sidebarRow: Draggable = (agentId) =>
  container.querySelector<HTMLElement>(
    `[data-testid="sidebar-agent-row"][data-agent-id="${agentId}"]`,
  )!.parentElement!;
const treeHeader: Draggable = (agentId) =>
  container.querySelector<HTMLElement>(
    `[data-testid="nav-tree-group-header"][data-agent-id="${agentId}"]`,
  )!;

function fire(target: HTMLElement, type: string) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.assign(event, {
    dataTransfer: { setData: () => {}, effectAllowed: "", dropEffect: "" },
    clientY: 0,
  });
  act(() => {
    target.dispatchEvent(event);
  });
}

/* UNIT_BOUNDARY_DESCRIPTION: drags one Agent over another and reads whether a drop indicator showed, then drops it there and ends the drag. */
function dragOnto(at: Draggable, from: string, onto: string): boolean {
  fire(at(from), "dragstart");
  fire(at(onto), "dragover");
  const shown =
    container.querySelector('[data-testid="sidebar-drop-indicator"]') !== null;
  fire(at(onto), "drop");
  fire(at(from), "dragend");
  return shown;
}

describe.each([
  [
    "today's nav",
    () => createElement(SidebarAgents, { stickyHeaderClassName: "" }),
    sidebarRow,
  ],
  [
    "the tree",
    () => createElement(NavTree, { stickyHeaderClassName: "" }),
    treeHeader,
  ],
] as const)("in %s", (_nav, element, at) => {
  // TEST_SCENARIO: tester, a sub-agent of builder, is dragged onto scratch at the top level, and scratch onto tester: neither shows an indicator and nothing moves.
  it("refuses a drop across levels", () => {
    mount(element());
    expect(dragOnto(at, "tester", "scratch")).toBe(false);
    expect(dragOnto(at, "scratch", "tester")).toBe(false);
    expect(fake.moved).toEqual([]);
  });

  // TEST_SCENARIO: linter is dragged onto tester, both under builder: the indicator shows and linter moves among builder's sub-agents.
  it("moves a sub-agent among its siblings", () => {
    mount(element());
    expect(dragOnto(at, "linter", "tester")).toBe(true);
    expect(fake.moved).toEqual([
      [["tester", "linter"], "linter", { id: "tester", after: false }],
    ]);
  });
});
