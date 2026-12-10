// TEST_OVERVIEW: the browser panel's top row is its tab bar, shown from the first tab on, with the one button that opens a new tab right after the last tab; the address row under it carries the address bar, with the page's host and reload inside it.
import type { TabState } from "agent-runtime-api";
import { createElement, Fragment, type PropsWithChildren } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { DockedBrowserPanel } from "../../modules/browser/components/docked-browser-panel.js";

const state = vi.hoisted(() => ({
  tabs: [] as TabState[],
  newTab: vi.fn(),
  buttons: {} as Record<string, () => void>,
}));

vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    onClick,
    "aria-label": label,
  }: PropsWithChildren<{ onClick?: () => void; "aria-label"?: string }>) => {
    if (label && onClick) state.buttons[label] = onClick;
    return createElement("button", { "aria-label": label }, children);
  },
}));

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: PropsWithChildren) =>
    createElement(Fragment, null, children),
}));

vi.mock("../../store.js", () => ({
  useStore: (select: (s: Record<string, unknown>) => unknown) =>
    select({
      setOpenBrowser: vi.fn(),
      showConfirm: vi.fn(),
      browserOpenRequest: null,
      takeBrowserOpenRequest: () => null,
      setBrowserActiveUrl: () => undefined,
    }),
}));

vi.mock("../../lib/persisted-prefs.js", () => ({
  readPersistedFlag: () => true,
  writePersistedFlag: vi.fn(),
}));

vi.mock("../../modules/browser/components/stream-view.js", () => ({
  StreamView: () => null,
}));

vi.mock("../../modules/browser/hooks/use-browser-control.js", () => ({
  useBrowserControl: () => ({
    connection: "live",
    connects: 0,
    browser: { state: "ready", message: null },
    page: {
      url: "http://a/",
      title: "A",
      loading: false,
      canGoBack: false,
      canGoForward: false,
    },
    tabs: state.tabs,
    activeTab: state.tabs[0]?.id ?? null,
    error: null,
    navigate: vi.fn(),
    reload: vi.fn(),
    stop: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    selectTab: vi.fn(),
    closeTab: vi.fn(),
    newTab: state.newTab,
    clearData: vi.fn(),
    restartBrowser: vi.fn(),
    reconnect: vi.fn(),
  }),
}));

const tab = (id: string): TabState => ({
  id,
  url: `http://${id}/`,
  title: id.toUpperCase(),
  loading: false,
});

const render = () =>
  renderToStaticMarkup(
    createElement(DockedBrowserPanel, { agentId: "agent", agentName: "Ada" }),
  );

const newTabButtons = (markup: string) =>
  markup.split('aria-label="New tab"').length - 1;

beforeEach(() => {
  state.buttons = {};
  state.newTab.mockClear();
});

describe("the new-tab button", () => {
  // TEST_SCENARIO: a browser with one tab already shows the tab bar, with that tab and the new-tab button after it, and pressing it asks the agent's browser for a second tab.
  test("follows the only tab, and opens a new one", () => {
    state.tabs = [tab("a")];
    const markup = render();
    const bar = markup.slice(markup.indexOf('data-testid="browser-tabs"'));
    expect(bar.split('role="tab"').length - 1).toBe(1);
    expect(newTabButtons(markup)).toBe(1);
    expect(bar.indexOf('aria-label="New tab"')).toBeGreaterThan(
      bar.indexOf('role="tab"'),
    );
    state.buttons["New tab"]!();
    expect(state.newTab).toHaveBeenCalledOnce();
  });

  // TEST_SCENARIO: with several tabs there is still one new-tab button, right after the last tab, in the tab bar.
  test("stays one, after the last tab", () => {
    state.tabs = [tab("a"), tab("b"), tab("c")];
    const markup = render();
    const bar = markup.slice(markup.indexOf('data-testid="browser-tabs"'));
    expect(newTabButtons(markup)).toBe(1);
    expect(bar.indexOf('aria-label="New tab"')).toBeGreaterThan(
      bar.lastIndexOf('role="tab"'),
    );
  });
});

describe("the address bar", () => {
  // TEST_SCENARIO: at rest the address bar reads like a browser's: the host the agent's browser is on, the page title and full address on hover, reload inside the bar, and no separate row below the toolbar naming the sandbox.
  test("shows the page's host with reload inside it", () => {
    state.tabs = [tab("a")];
    const markup = render();
    const form = markup.slice(
      markup.indexOf("<form"),
      markup.indexOf("</form>"),
    );
    expect(form).toContain('value="a"');
    expect(form).toContain("http://a/");
    expect(form).toContain('aria-label="Reload"');
    expect(markup).not.toContain("sandbox");
  });
});
