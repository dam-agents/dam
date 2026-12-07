// @vitest-environment happy-dom
// TEST_OVERVIEW: a panel docked in the chat (a file, an artifact, the browser) shows the sidebar as the icon rail so the panel gets the room, without changing the person's stored choice. The person can expand it again while the panel is open, and closing the panel brings back the sidebar as they left it.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = {
  sidebarExpanded: true,
  setSidebarExpanded: vi.fn((expanded: boolean) => {
    state.sidebarExpanded = expanded;
  }),
  dock: { kind: "artifact", id: "a1" } as object | null,
  view: "chat",
};

vi.mock("../../store.js", () => ({
  useStore: (select: (s: typeof state) => unknown) => select(state),
}));
vi.mock("../../modules/platform/components/sidebar/sidebar-content.js", () => ({
  SidebarContent: () => createElement("div", { "data-testid": "labels" }),
}));
vi.mock("../../modules/platform/components/sidebar/sidebar-header.js", () => ({
  SidebarHeader: ({ onToggle }: { onToggle: () => void }) =>
    createElement("button", { "data-testid": "toggle", onClick: onToggle }),
}));
vi.mock("../../modules/platform/hooks/use-sidebar-destinations.js", () => ({
  useSidebarDestinations: () => ({
    home: { navigate: () => {} },
    primary: [],
    secondary: [],
  }),
}));
vi.mock("../../modules/nav-tree/hooks/use-nav-tree-enabled.js", () => ({
  useNavTreeEnabled: () => false,
}));
vi.mock("../../modules/home/hooks/use-activity-sessions.js", () => ({
  useActivitySessions: () => ({ items: [] }),
}));
vi.mock(
  "../../modules/getting-started/components/getting-started-nav-item.js",
  () => ({ GettingStartedNavItem: () => null }),
);
vi.mock("../../modules/platform/components/sidebar/sidebar-flyout.js", () => ({
  SidebarFlyout: () => null,
}));

const { Sidebar } =
  await import("../../modules/platform/components/sidebar/sidebar.js");

let root: Root | undefined;

function render() {
  if (!root) {
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  }
  act(() => root?.render(createElement(Sidebar)));
}

const labels = () => document.querySelector('[data-testid="labels"]');

beforeEach(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  window.localStorage.clear();
  state.sidebarExpanded = true;
  state.dock = { kind: "artifact", id: "a1" };
  state.view = "chat";
  state.setSidebarExpanded.mockClear();
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

// TEST_SCENARIO: a person with the sidebar expanded opens an artifact in the chat. The sidebar becomes the icon rail, and their stored choice stays expanded, so closing the artifact brings the labels back.
it("shows the rail while a panel is docked and the labels again once it closes", () => {
  render();
  expect(labels()).toBeNull();
  expect(state.setSidebarExpanded).not.toHaveBeenCalled();

  state.dock = null;
  render();
  expect(labels()).not.toBeNull();
});

// TEST_SCENARIO: with an artifact open, the person expands the sidebar on purpose. It stays expanded while that panel is open, rather than snapping back to the rail.
it("keeps the sidebar expanded when the person expands it over a docked panel", () => {
  render();
  act(() =>
    document.querySelector<HTMLElement>('[data-testid="toggle"]')?.click(),
  );
  render();
  expect(labels()).not.toBeNull();
});
