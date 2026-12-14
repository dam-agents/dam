import type { StateCreator } from "zustand";

import { resolveReturnPathname } from "../../../lib/return-path.js";
import type { PlatformStore } from "../../../store.js";
import type { KitSource } from "../../starter-kits/lib/catalog-cards.js";
import {
  parseRoute,
  routeToNavigationState,
  routeToPath,
  type SettingsTab,
  type View,
} from "../lib/routes.js";

type ParameterlessView =
  "home" | "artifacts" | "starter-kits" | "terms" | "analytics";

export interface NavigationSlice {
  view: View;
  artifactId: string | null;
  pageArtifactId: string | null;
  settingsTab: SettingsTab;
  settingsProfileId: string | null;
  usagePeriod: string | null;
  starterKitCatalog: string | null;
  starterKitId: string | null;
  kitBrowserOpen: boolean;
  kitSource: KitSource;
  hydrateRoute: () => void;
  setView: (v: ParameterlessView) => void;
  navigateBack: () => void;
  navigateToSettings: (
    tab?: SettingsTab,
    options?: { period?: string; profileId?: string },
  ) => void;
  setUsagePeriod: (period: string) => void;
  navigateToStarterKit: (catalog: string, kitId: string) => void;
  setKitBrowserOpen: (open: boolean) => void;
  setKitSource: (source: KitSource) => void;
  mobileScreen: "files" | "chat";
  setMobileScreen: (screen: "files" | "chat") => void;
}

const IN_APP_ENTRY = "in-app";

function initialPath(): string {
  const { pathname } = window.location;
  const { view } = parseRoute(pathname);
  if (
    view === "telegram-bind" ||
    view === "slack-bind" ||
    view === "connection-secret"
  )
    return pathname;

  const saved = sessionStorage.getItem("platform-return-view");
  if (!saved) return pathname;
  sessionStorage.removeItem("platform-return-view");
  const restored = resolveReturnPathname(saved, window.location.origin);
  if (!restored) {
    console.warn("[navigation] ignoring unusable platform-return-view:", saved);
    return pathname;
  }
  if (pathname !== restored) {
    history.replaceState(
      null,
      "",
      restored + window.location.search + window.location.hash,
    );
  }
  return restored;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: every move to another page goes through here. The
 * Agent's settings modal sits above every view, so a page opened from it — its
 * Connect a provider or Manage providers link — would open hidden behind it;
 * the move closes it, and only once the chat lets the person leave.
 */
function leaveView(get: () => PlatformStore, navigate: () => void): void {
  const go = () => {
    get().closeAgentSettings();
    navigate();
  };
  if (get().view === "chat") get().leaveChatContext(go);
  else go();
}

export const createNavigationSlice: StateCreator<
  PlatformStore,
  [],
  [],
  NavigationSlice
> = (set, get) => ({
  ...routeToNavigationState(parseRoute(initialPath(), window.location.search)),
  kitBrowserOpen: false,
  kitSource: "team",
  hydrateRoute: () =>
    set(
      routeToNavigationState(
        parseRoute(window.location.pathname, window.location.search),
      ),
    ),
  setView: (v) =>
    leaveView(get, () => {
      history.pushState(IN_APP_ENTRY, "", routeToPath({ view: v }));
      set(routeToNavigationState({ view: v }));
    }),
  navigateBack: () => {
    if (history.state === IN_APP_ENTRY) history.back();
    else get().setView("home");
  },
  navigateToSettings: (tab, options) =>
    leaveView(get, () => {
      const settingsTab = tab ?? "account";
      const period = options?.period ?? null;
      const profileId =
        settingsTab === "profiles" ? (options?.profileId ?? null) : null;
      history.pushState(
        null,
        "",
        routeToPath({
          view: "settings",
          settingsTab,
          ...(period ? { period } : {}),
          ...(profileId ? { profileId } : {}),
        }),
      );
      set({
        view: "settings",
        settingsTab,
        usagePeriod: period,
        settingsProfileId: profileId,
      });
    }),
  setUsagePeriod: (period) => {
    history.replaceState(
      history.state,
      "",
      routeToPath({ view: "settings", settingsTab: "usage", period }),
    );
    set({ usagePeriod: period });
  },
  navigateToStarterKit: (catalog, kitId) =>
    leaveView(get, () => {
      history.pushState(
        null,
        "",
        routeToPath({ view: "starter-kit", catalog, kit: kitId }),
      );
      set({
        view: "starter-kit",
        starterKitCatalog: catalog,
        starterKitId: kitId,
      });
    }),
  setKitBrowserOpen: (open) => set({ kitBrowserOpen: open }),
  setKitSource: (source) => set({ kitSource: source }),
  mobileScreen: "chat",
  setMobileScreen: (screen) => set({ mobileScreen: screen }),
});
