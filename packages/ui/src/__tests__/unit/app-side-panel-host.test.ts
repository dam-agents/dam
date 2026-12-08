// @vitest-environment happy-dom
// TEST_OVERVIEW: Pages outside an Agent's chat take the full window until an artifact docks on the Artifacts page. Docking, maximizing, hiding a dirty draft, closing on mobile, and closing the dock never remount the page.
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { TooltipProvider } from "../../components/ui/tooltip.js";

const fake = vi.hoisted(() => ({
  desktop: true,
  store: {
    dock: null as { kind: string; id: string } | null,
    dockDirty: false,
    artifactPanelOpen: false,
    sidePanelMaximized: null as string | null,
    view: "home",
    setArtifactPanelOpen: vi.fn((open: boolean) => {
      fake.store.artifactPanelOpen = open;
    }),
    setSidePanelMaximized: vi.fn((view: string | null) => {
      fake.store.sidePanelMaximized = view;
    }),
    setMobileScreen: vi.fn(),
  },
}));

const page = vi.hoisted(() => ({ mounts: 0 }));

vi.mock("../../store.js", () => ({
  useStore: (select: (s: unknown) => unknown) => select(fake.store),
}));
vi.mock("@/hooks/use-is-desktop", () => ({
  useIsDesktop: () => fake.desktop,
}));
vi.mock("../../modules/artifacts/components/docked-artifact-panel.js", () => ({
  DockedArtifactPanel: () => createElement("div", { "data-testid": "docked" }),
}));

const { AppSidePanelHost } =
  await import("../../modules/sessions/components/app-side-panel.js");

function Page() {
  const [mount] = useState(() => {
    page.mounts += 1;
    return page.mounts;
  });
  return createElement("div", {
    "data-testid": "page",
    "data-mount": String(mount),
  });
}

const roots: ReturnType<typeof createRoot>[] = [];
let resizeCallback: ResizeObserverCallback | null = null;

function triggerHostWidth(width: number) {
  act(() => {
    resizeCallback?.(
      [{ contentRect: { width } } as ResizeObserverEntry],
      {} as ResizeObserver,
    );
  });
}

function mountHost(): {
  container: HTMLElement;
  render: () => void;
} {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  const render = () =>
    act(() =>
      root.render(
        createElement(
          TooltipProvider,
          null,
          createElement(AppSidePanelHost, null, createElement(Page)),
        ),
      ),
    );
  render();
  return { container, render };
}

beforeEach(() => {
  resizeCallback = null;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(cb: ResizeObserverCallback) {
        resizeCallback = cb;
      }
      observe() {}
      disconnect() {}
    },
  );
  window.localStorage.clear();
  fake.desktop = true;
  fake.store.dock = null;
  fake.store.dockDirty = false;
  fake.store.artifactPanelOpen = false;
  fake.store.sidePanelMaximized = null;
  fake.store.view = "home";
  fake.store.setArtifactPanelOpen.mockClear();
  fake.store.setSidePanelMaximized.mockClear();
  fake.store.setMobileScreen.mockClear();
  page.mounts = 0;
});

afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop()!;
    act(() => root.unmount());
  }
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

// TEST_SCENARIO: with nothing docked, a page fills the window and no column or rail stands beside it.
it("leaves the page the whole window while nothing is docked", () => {
  const { container } = mountHost();
  expect(container.querySelector('[data-testid="page"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="side-panel"]')).toBeNull();
  expect(container.querySelector('[data-testid="side-panel-bar"]')).toBeNull();
});

// TEST_SCENARIO: opening and closing a docked artifact shows and hides the panel without remounting the page or rendering a side-panel rail.
it("docks and closes an artifact without remounting the page", () => {
  const { container, render } = mountHost();
  expect(page.mounts).toBe(1);

  fake.store.dock = { kind: "artifact", id: "artifact-1" };
  fake.store.artifactPanelOpen = true;
  fake.store.view = "artifacts";
  render();
  expect(container.querySelector('[data-testid="side-panel"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="side-panel-bar"]')).toBeNull();
  expect(page.mounts).toBe(1);

  fake.store.dock = null;
  fake.store.artifactPanelOpen = false;
  render();
  expect(container.querySelector('[data-testid="side-panel"]')).toBeNull();
  expect(page.mounts).toBe(1);
});

// TEST_SCENARIO: maximizing a docked artifact toggles its maximize key and hides the main column on desktop.
it("toggles maximize on a docked artifact", () => {
  fake.store.dock = { kind: "artifact", id: "artifact-1" };
  fake.store.artifactPanelOpen = true;
  fake.store.view = "artifacts";
  const { container, render } = mountHost();

  const toggle = container.querySelector<HTMLButtonElement>(
    '[data-testid="side-panel-maximize"]',
  );
  expect(toggle).not.toBeNull();
  act(() => toggle!.click());
  expect(fake.store.setSidePanelMaximized).toHaveBeenCalledWith(
    "artifact:artifact-1",
  );

  render();
  const panel = container.querySelector('[data-testid="side-panel"]');
  expect(panel?.className).toContain("md:flex-1");
});

// TEST_SCENARIO: on a phone, a docked artifact opens as a full-screen overlay, typing into it keeps focus in the editor, and Escape hides it without clearing the dock.
it("shows a full-screen mobile overlay, preserves focus when dirty flips, and hides on Escape", () => {
  fake.desktop = false;
  fake.store.dock = { kind: "artifact", id: "artifact-1" };
  fake.store.artifactPanelOpen = true;
  fake.store.view = "artifacts";
  const { container, render } = mountHost();

  const panel = container.querySelector('[data-testid="side-panel"]');
  expect(panel?.className).toContain("max-md:inset-0");
  expect(
    container.querySelector('button[aria-label="Close side panel"]'),
  ).not.toBeNull();

  const input = document.createElement("input");
  panel!.append(input);
  input.focus();
  expect(document.activeElement).toBe(input);

  fake.store.dockDirty = true;
  render();
  expect(document.activeElement).toBe(input);

  act(() => {
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });
  expect(fake.store.setArtifactPanelOpen).toHaveBeenCalledWith(false);
  expect(fake.store.setMobileScreen).toHaveBeenCalledWith("chat");
});

// TEST_SCENARIO: a dirty artifact stays mounted while hidden so its unsaved draft survives closing the panel.
it("keeps a dirty docked artifact mounted while hidden", () => {
  fake.store.dock = { kind: "artifact", id: "artifact-1" };
  fake.store.dockDirty = true;
  fake.store.artifactPanelOpen = false;
  fake.store.view = "artifacts";
  const { container } = mountHost();

  const panel = container.querySelector('[data-testid="side-panel"]');
  expect(panel).not.toBeNull();
  expect(panel?.className.split(" ")).toContain("hidden");
  expect(container.querySelector('[data-testid="docked"]')).not.toBeNull();
});

// TEST_SCENARIO: on a narrow desktop host (660 px, where hostWidth - MAIN_MIN_W < PANEL_MIN_W), the dock fills the full host width and hides the main column and resize handle.
it("fills the host on narrow desktop widths where main and dock do not fit", () => {
  fake.store.dock = { kind: "artifact", id: "artifact-1" };
  fake.store.artifactPanelOpen = true;
  fake.store.view = "artifacts";
  const { container } = mountHost();

  triggerHostWidth(660);

  const panel = container.querySelector('[data-testid="side-panel"]');
  const pageCol = container.querySelector(
    '[data-testid="page"]',
  )?.parentElement;
  expect(panel?.className).toContain("md:flex-1");
  expect(panel?.className).toContain("md:min-w-0");
  expect(pageCol?.className).toContain("md:!hidden");
  expect(container.querySelector('[role="separator"]')).toBeNull();
  expect(
    container.querySelector('[data-testid="side-panel-maximize"]'),
  ).toBeNull();
});

// TEST_SCENARIO: with no saved width on a tight desktop host (700 px), the dock clamps its rendered width to hostWidth - MAIN_MIN_W (340 px) so dragging never snaps smaller.
it("clamps an unsaved dock to the available max width on tight desktop hosts", () => {
  fake.store.dock = { kind: "artifact", id: "artifact-1" };
  fake.store.artifactPanelOpen = true;
  fake.store.view = "artifacts";
  const { container } = mountHost();

  triggerHostWidth(700);

  const panel = container.querySelector<HTMLElement>(
    '[data-testid="side-panel"]',
  );
  const separator = container.querySelector<HTMLElement>('[role="separator"]');
  expect(panel?.style.getPropertyValue("--file-max-w")).toBe("340px");
  expect(panel?.className).toContain("md:max-w-[var(--file-max-w)]");
  expect(separator).not.toBeNull();

  Object.defineProperty(panel!, "offsetWidth", {
    value: 340,
    configurable: true,
  });
  act(() => {
    separator!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
    );
  });
  expect(panel?.style.getPropertyValue("--file-w")).toBe("340px");
});
