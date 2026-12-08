// @vitest-environment happy-dom
// TEST_OVERVIEW: the sidebar's Shared with me section keeps a disabled Agent, since Home lists only the person's own Agents: its row shows the grey avatar Home gives a disabled Agent and says "disabled" to a screen reader. A click on it opens its chat, where its disabled screen is, without narrowing the sidebar to Sessions that are on its stopped machine. An enabled shared Agent still narrows the sidebar and starts a new chat.
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AgentView } from "../../types.js";

const fake = vi.hoisted(() => ({
  shared: [] as AgentView[],
  state: {
    view: "home",
    selectedAgent: null,
    sidebarAgent: null,
    sessionId: null,
    pendingResumeSessionId: null,
    setSidebarAgent: vi.fn(),
    selectAgent: vi.fn(),
    openAgentSettings: vi.fn(),
  },
  startSession: vi.fn(),
}));

vi.mock("../../store.js", () => ({
  useStore: Object.assign(
    (select: (s: unknown) => unknown) => select(fake.state),
    { getState: () => fake.state },
  ),
}));
vi.mock("../../modules/agents/api/queries.js", () => ({
  useSharedAgents: () => fake.shared,
}));
vi.mock("../../modules/agents/components/sidebar-agent-actions.js", () => ({
  SidebarAgentActions: () => null,
}));
vi.mock("../../modules/agents/hooks/use-auto-wake-on-sidebar-open.js", () => ({
  useAutoWakeOnSidebarOpen: () => {},
}));
vi.mock("../../modules/sessions/hooks/use-start-session.js", () => ({
  useStartSession: () => fake.startSession,
}));
vi.mock("../../modules/sessions/lib/agent-session-filters.js", () => ({
  useAgentSessionFilters: () => new Set<string>(),
}));

const { SidebarSharedAgents } =
  await import("../../modules/agents/components/sidebar-shared-agents.js");

function sharedAgent(id: string, name: string, disabled: boolean): AgentView {
  return {
    id,
    name,
    avatar: null,
    disabled,
    access: {
      role: "editor",
      editors: [],
      permissions: ["sessions:manage", "lifecycle:manage"],
    },
  } as unknown as AgentView;
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  fake.shared = [
    sharedAgent("a-on", "Builder", false),
    sharedAgent("a-off", "Archivist", true),
  ];
  act(() =>
    root.render(
      createElement(SidebarSharedAgents, { stickyHeaderClassName: "" }),
    ),
  );
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
});

const rowOf = (id: string) =>
  container.querySelector<HTMLElement>(
    `[data-testid="sidebar-shared-agent"][data-agent-id="${id}"]`,
  );

function click(id: string) {
  const row = rowOf(id)!.querySelector<HTMLElement>(
    '[data-testid="sidebar-shared-agent-row"]',
  )!;
  act(() => row.click());
}

describe("a disabled Agent shared with this person", () => {
  // TEST_SCENARIO: the disabled shared Agent stays under Shared with me, in name order beside the enabled one.
  it("keeps its row in the Shared with me section", () => {
    const rows = [
      ...container.querySelectorAll<HTMLElement>(
        '[data-testid="sidebar-shared-agent"]',
      ),
    ].map((row) => row.dataset.agentId);
    expect(rows).toEqual(["a-off", "a-on"]);
  });

  // TEST_SCENARIO: its avatar is the grey, disabled one Home shows, and a screen reader hears that it is disabled; the enabled Agent keeps its awake avatar.
  it("shows the disabled avatar", () => {
    const avatar = (id: string) =>
      rowOf(id)!.querySelector<HTMLElement>('[data-testid="agent-avatar"]')!
        .dataset.mood;
    expect(avatar("a-off")).toBe("disabled");
    expect(avatar("a-on")).toBe("awake");
    expect(rowOf("a-off")!.textContent).toContain("(disabled)");
    expect(rowOf("a-on")!.textContent).not.toContain("(disabled)");
  });

  // TEST_SCENARIO: a click opens its chat and does not narrow the sidebar to its Sessions, which are on the stopped machine.
  it("opens its chat without narrowing the sidebar", () => {
    click("a-off");
    expect(fake.state.selectAgent).toHaveBeenCalledWith("a-off");
    expect(fake.state.setSidebarAgent).not.toHaveBeenCalled();
    expect(fake.startSession).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: an enabled shared Agent still narrows the sidebar and starts a new chat.
  it("leaves an enabled one narrowing the sidebar", () => {
    click("a-on");
    expect(fake.state.setSidebarAgent).toHaveBeenCalledWith("a-on");
    expect(fake.startSession).toHaveBeenCalledWith("a-on");
  });
});
