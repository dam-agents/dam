// @vitest-environment happy-dom
// TEST_OVERVIEW: the browser panel's tab bar shows the agent's browser's tabs sized via CSS flex, reveals the active tab when resized, and applies local select/close transitions without waiting on the runtime.
import type { BrowserSnapshot, TabState } from "agent-runtime-api";
import { act, createElement, Fragment, type PropsWithChildren } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, test, vi } from "vitest";

import { BrowserTabBar } from "../../modules/browser/components/browser-tab-bar.js";
import {
  closeTabLocally,
  selectTabLocally,
  showsTabBar,
  tabLabel,
} from "../../modules/browser/lib/tabs.js";

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: PropsWithChildren) =>
    createElement(Fragment, null, children),
}));

const tab = (
  id: string,
  url = `http://${id}/`,
  title = id.toUpperCase(),
): TabState => ({
  id,
  url,
  title,
  loading: false,
});

const snapshot = (activeTab: string, ids: string[]): BrowserSnapshot => ({
  state: "ready",
  message: null,
  page: {
    url: `http://${activeTab}/`,
    title: activeTab.toUpperCase(),
    loading: false,
    canGoBack: true,
    canGoForward: false,
  },
  tabs: ids.map((id) => tab(id)),
  activeTab,
});

// TEST_SCENARIO: as in Safari, a browser with one tab shows no tab bar; the bar shows once there are two tabs, typically one the agent opened, and hides again when one is left.
test("shows the tab bar from two tabs on", () => {
  expect(showsTabBar(undefined)).toBe(false);
  expect(showsTabBar([])).toBe(false);
  expect(showsTabBar([tab("a")])).toBe(false);
  expect(showsTabBar([tab("a"), tab("b")])).toBe(true);
});

// TEST_SCENARIO: tabs use pure CSS flex sizing (176px clamped floor on active, 64px floor on inactive, no inline width style) and a ResizeObserver re-reveals the active tab when the tablist resizes.
test("sizes tabs with CSS flex and re-reveals the active tab on resize", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const scrollIntoView = vi.fn();
  Element.prototype.scrollIntoView = scrollIntoView;
  let onResize: ResizeObserverCallback | undefined;
  const disconnect = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(cb: ResizeObserverCallback) {
        onResize = cb;
      }
      observe = vi.fn();
      disconnect = disconnect;
      unobserve = vi.fn();
    },
  );

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  try {
    act(() =>
      root.render(
        createElement(BrowserTabBar, {
          tabs: [tab("a"), tab("b")],
          activeTab: "b",
          onSelect: vi.fn(),
          onClose: vi.fn(),
        }),
      ),
    );
    const items = [...container.querySelectorAll<HTMLElement>("[data-tab-id]")];
    expect(items.every((el) => el.getAttribute("style") === null)).toBe(true);
    expect(items[0]!.className).toContain("min-w-[64px]");
    expect(items[1]!.className).toContain("min-w-[min(176px,100%)]");

    scrollIntoView.mockClear();
    onResize?.([], {} as ResizeObserver);
    expect(scrollIntoView).toHaveBeenCalledWith({
      block: "nearest",
      inline: "nearest",
    });
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
  expect(disconnect).toHaveBeenCalledOnce();
});

describe("tabLabel", () => {
  // TEST_SCENARIO: a tab is named by its page's title; a blank tab, whose title is its address, reads as a new tab, and a page without a title shows its address.
  test("names a tab by its title, else as new or by its address", () => {
    expect(tabLabel(tab("a"))).toBe("A");
    expect(tabLabel(tab("b", "about:blank", "about:blank"))).toBe("New tab");
    expect(tabLabel(tab("c", "chrome://newtab/", ""))).toBe("New tab");
    expect(tabLabel(tab("e", "chrome://new-tab-page-third-party/", ""))).toBe(
      "New tab",
    );
    expect(tabLabel(tab("d", "http://d/x", ""))).toBe("http://d/x");
  });
});

describe("selectTabLocally", () => {
  // TEST_SCENARIO: selecting a tab moves the active mark and shows its address, title and loading at once; its history is not known until the runtime reports it, so Back and Forward wait rather than act on the old tab's history.
  test("shows the selected tab's page at once", () => {
    const next = selectTabLocally(snapshot("a", ["a", "b"]), "b");
    expect(next.activeTab).toBe("b");
    expect(next.page).toEqual({
      url: "http://b/",
      title: "B",
      loading: false,
      canGoBack: false,
      canGoForward: false,
    });
  });

  // TEST_SCENARIO: a tab that is no longer in the list, or the one already active, changes nothing.
  test("ignores an unknown or already active tab", () => {
    const before = snapshot("a", ["a", "b"]);
    expect(selectTabLocally(before, "gone")).toBe(before);
    expect(selectTabLocally(before, "a")).toBe(before);
  });
});

describe("closeTabLocally", () => {
  // TEST_SCENARIO: closing the active tab selects the tab after it, else the one before — the runtime's own choice — and closing another tab leaves the active one.
  test("selects a predictable tab after closing the active one", () => {
    expect(closeTabLocally(snapshot("b", ["a", "b", "c"]), "b").activeTab).toBe(
      "c",
    );
    expect(closeTabLocally(snapshot("c", ["a", "b", "c"]), "c").activeTab).toBe(
      "b",
    );
    const other = closeTabLocally(snapshot("a", ["a", "b"]), "b");
    expect(other.activeTab).toBe("a");
    expect(other.tabs?.map((t) => t.id)).toEqual(["a"]);
  });

  // TEST_SCENARIO: closing the last tab leaves it shown until the runtime reports the blank tab that replaces it, so the bar is never empty.
  test("keeps the last tab until the runtime replaces it", () => {
    const before = snapshot("a", ["a"]);
    expect(closeTabLocally(before, "a")).toBe(before);
  });
});
