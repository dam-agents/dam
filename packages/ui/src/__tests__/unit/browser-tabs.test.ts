// @vitest-environment happy-dom
// TEST_OVERVIEW: the browser panel's tab bar renders the agent's browser's tabs as native CSS flex items with a readable active tab and shrunk inactive tabs, reveals the active tab on change, handles keyboard navigation and closing, and applies local select/close transitions without waiting on the runtime.
import type { BrowserSnapshot, TabState } from "agent-runtime-api";
import { act, createElement, Fragment, type PropsWithChildren } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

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
  loading = false,
): TabState => ({
  id,
  url,
  title,
  loading,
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

describe("BrowserTabBar", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const renderBar = ({
    tabs,
    activeTab,
    onSelect = vi.fn(),
    onClose = vi.fn(),
  }: {
    tabs: TabState[];
    activeTab: string | null;
    onSelect?: (id: string) => void;
    onClose?: (id: string) => void;
  }) => {
    act(() =>
      root.render(
        createElement(BrowserTabBar, { tabs, activeTab, onSelect, onClose }),
      ),
    );
    return { onSelect, onClose };
  };

  // TEST_SCENARIO: tabs are sized purely by CSS flex classes — the active tab gets a 176px floor clamped to the strip width, inactive tabs get a 64px floor, and no inline width style is emitted.
  test("renders active and inactive tabs with pure CSS flex sizing and no inline width style", () => {
    renderBar({
      tabs: [tab("a"), tab("b", "http://b/", "B", true), tab("c")],
      activeTab: "b",
    });

    const items = [...container.querySelectorAll<HTMLElement>("[data-tab-id]")];
    expect(items.map((el) => el.dataset.tabId)).toEqual(["a", "b", "c"]);
    expect(items.map((el) => el.dataset.active)).toEqual([
      undefined,
      "true",
      undefined,
    ]);

    for (const item of items) {
      expect(item.getAttribute("style")).toBeNull();
      expect(item.className).toContain("flex-1");
      expect(item.className).toContain("basis-0");
    }
    expect(items[1]!.className).toContain("min-w-[min(176px,100%)]");
    expect(items[0]!.className).toContain("min-w-[64px]");
    expect(items[2]!.className).toContain("min-w-[64px]");

    const buttons = [
      ...container.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
    ];
    expect(buttons.map((b) => b.getAttribute("aria-selected"))).toEqual([
      "false",
      "true",
      "false",
    ]);
    expect(buttons.map((b) => b.tabIndex)).toEqual([-1, 0, -1]);
    expect(container.querySelector('[aria-label="All tabs"]')).not.toBeNull();
  });

  // TEST_SCENARIO: ArrowRight, ArrowLeft, Home and End move selection and focus across the tab list with wrap-around, and Delete closes the focused tab while focusing its neighbour.
  test("supports arrow, Home, End, and Delete keyboard navigation", () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    renderBar({
      tabs: [tab("a"), tab("b"), tab("c")],
      activeTab: "a",
      onSelect,
      onClose,
    });

    const buttons = () => [
      ...container.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
    ];

    act(() => {
      buttons()[0]!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
      );
    });
    expect(onSelect).toHaveBeenLastCalledWith("b");
    expect(document.activeElement).toBe(buttons()[1]);

    act(() => {
      buttons()[0]!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }),
      );
    });
    expect(onSelect).toHaveBeenLastCalledWith("c");
    expect(document.activeElement).toBe(buttons()[2]);

    act(() => {
      buttons()[2]!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Home", bubbles: true }),
      );
    });
    expect(onSelect).toHaveBeenLastCalledWith("a");
    expect(document.activeElement).toBe(buttons()[0]);

    act(() => {
      buttons()[0]!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "End", bubbles: true }),
      );
    });
    expect(onSelect).toHaveBeenLastCalledWith("c");
    expect(document.activeElement).toBe(buttons()[2]);

    act(() => {
      buttons()[1]!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Delete", bubbles: true }),
      );
    });
    expect(onClose).toHaveBeenCalledWith("b");
    expect(document.activeElement).toBe(buttons()[2]);
  });

  // TEST_SCENARIO: clicking a tab selects it, clicking its close button or middle-clicking the tab closes it, and non-middle auxiliary clicks do nothing.
  test("handles select, close button, and middle-click close", () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    renderBar({
      tabs: [tab("a"), tab("b")],
      activeTab: "a",
      onSelect,
      onClose,
    });

    const tabButtons = [
      ...container.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
    ];
    act(() => tabButtons[1]!.click());
    expect(onSelect).toHaveBeenCalledWith("b");

    act(() => {
      tabButtons[0]!.dispatchEvent(
        new MouseEvent("auxclick", { button: 2, bubbles: true }),
      );
    });
    expect(onClose).not.toHaveBeenCalled();

    act(() => {
      tabButtons[0]!.dispatchEvent(
        new MouseEvent("auxclick", { button: 1, bubbles: true }),
      );
    });
    expect(onClose).toHaveBeenCalledWith("a");

    const closeB = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Close tab B"]',
    )!;
    act(() => closeB.click());
    expect(onClose).toHaveBeenCalledWith("b");
  });

  // TEST_SCENARIO: mounting, switching active tab, or changing the tab count scrolls the active tab into view with nearest alignment.
  test("scrolls the active tab into view on mount, selection change, and tab count change", () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;

    renderBar({
      tabs: [tab("a"), tab("b")],
      activeTab: "a",
    });
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView).toHaveBeenLastCalledWith({
      block: "nearest",
      inline: "nearest",
    });

    renderBar({
      tabs: [tab("a"), tab("b")],
      activeTab: "b",
    });
    expect(scrollIntoView).toHaveBeenCalledTimes(2);

    renderBar({
      tabs: [tab("a"), tab("b"), tab("c")],
      activeTab: "b",
    });
    expect(scrollIntoView).toHaveBeenCalledTimes(3);
  });

  // TEST_SCENARIO: narrowing the docked browser panel resizes the tablist, so the ResizeObserver re-reveals the active tab without recomputing JS widths and disconnects on unmount.
  test("re-reveals the active tab when the tablist resizes and disconnects on unmount", () => {
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;

    let onResize: ResizeObserverCallback | undefined;
    const observe = vi.fn();
    const disconnect = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: ResizeObserverCallback) {
          onResize = cb;
        }
        observe = observe;
        disconnect = disconnect;
        unobserve = vi.fn();
      },
    );

    renderBar({
      tabs: [tab("a"), tab("b"), tab("c")],
      activeTab: "c",
    });

    const tablist = container.querySelector('[role="tablist"]');
    expect(observe).toHaveBeenCalledWith(tablist);

    scrollIntoView.mockClear();
    onResize?.([], {} as ResizeObserver);

    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView).toHaveBeenCalledWith({
      block: "nearest",
      inline: "nearest",
    });
    expect(scrollIntoView.mock.contexts[0]).toBe(
      container.querySelectorAll('[role="tab"]')[2],
    );

    act(() => root.unmount());
    expect(disconnect).toHaveBeenCalledOnce();
  });
});
