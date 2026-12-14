import {
  type BrowserSnapshot,
  isBlankAddress,
  type TabState,
} from "agent-runtime-api";

export function tabLabel(tab: TabState): string {
  if (tab.title && tab.title !== tab.url && tab.title !== "about:blank")
    return tab.title;
  return isBlankAddress(tab.url) ? "New tab" : tab.url;
}

export function selectTabLocally(
  snapshot: BrowserSnapshot,
  id: string,
): BrowserSnapshot {
  const tab = snapshot.tabs?.find((t) => t.id === id);
  if (!tab || snapshot.activeTab === id) return snapshot;
  return {
    ...snapshot,
    activeTab: id,
    page: {
      url: tab.url,
      title: tab.title,
      loading: tab.loading,
      canGoBack: false,
      canGoForward: false,
    },
  };
}

export function closeTabLocally(
  snapshot: BrowserSnapshot,
  id: string,
): BrowserSnapshot {
  const tabs = snapshot.tabs;
  const at = tabs?.findIndex((t) => t.id === id) ?? -1;
  if (!tabs || at === -1 || tabs.length === 1) return snapshot;
  const rest = tabs.filter((t) => t.id !== id);
  const closed = { ...snapshot, tabs: rest };
  if (snapshot.activeTab !== id) return closed;
  const next = tabs[at + 1] ?? tabs[at - 1];
  return next ? selectTabLocally(closed, next.id) : closed;
}

export type ShowPlan =
  | { kind: "select"; tab: string; reload: boolean }
  | { kind: "navigate" }
  | { kind: "new-tab" };

const hrefOf = (url: string) => {
  try {
    return new URL(url).href;
  } catch {
    return url;
  }
};

/**
 * UNIT_BOUNDARY_DESCRIPTION: where the panel shows an address it is asked to
 * open: in the tab that already shows it, brought to the front (and reloaded
 * when asked); else in the tab in front while that one is blank; else in a new
 * tab, so a page the person or the agent left open is never overwritten. A
 * runtime too old to report tabs loads it in the tab in front, as before.
 */
export function planShow(
  snapshot: Pick<BrowserSnapshot, "tabs" | "activeTab" | "page">,
  url: string,
  reload: boolean,
): ShowPlan {
  if (!snapshot.tabs) return { kind: "navigate" };
  const href = hrefOf(url);
  const shown = snapshot.tabs.find((t) => t.id === snapshot.activeTab);
  const showing = [
    ...(shown ? [shown] : []),
    ...snapshot.tabs.filter((t) => t !== shown),
  ].find((t) => hrefOf(t.url) === href);
  if (showing) return { kind: "select", tab: showing.id, reload };
  const front = shown?.url ?? snapshot.page?.url ?? "";
  return isBlankAddress(front) ? { kind: "navigate" } : { kind: "new-tab" };
}
