import type { StateCreator } from "zustand";

import type { PlatformStore } from "../../store.js";

export interface BrowserOpenRequest {
  url: string;
  /** UNIT_BOUNDARY_DESCRIPTION: whether a tab that already shows the address is reloaded: a person's click asks for the page anew, a link that opens the panel by itself shows the page the agent just loaded. */
  reload: boolean;
  id: number;
}

export interface BrowserSlice {
  browserOpenRequest: BrowserOpenRequest | null;
  /** UNIT_BOUNDARY_DESCRIPTION: the address of the tab the open browser panel shows, which marks the Browser Cards of that address as selected; null while no panel is open. */
  browserActiveUrl: string | null;
  setBrowserActiveUrl: (url: string | null) => void;
  setOpenBrowser: (
    agentId: string | null,
    url?: string,
    opts?: { reload?: boolean },
  ) => void;
  takeBrowserOpenRequest: () => BrowserOpenRequest | null;
}

export const createBrowserSlice: StateCreator<
  PlatformStore,
  [],
  [],
  BrowserSlice
> = (set, get) => ({
  browserOpenRequest: null,
  browserActiveUrl: null,
  setBrowserActiveUrl: (url) => set({ browserActiveUrl: url }),
  setOpenBrowser: (agentId, url, opts) => {
    if (!agentId) return get().setDock(null);
    get().setDock({ kind: "browser", agentId });
    if (url)
      set((state) => ({
        browserOpenRequest: {
          url,
          reload: opts?.reload ?? false,
          id: (state.browserOpenRequest?.id ?? 0) + 1,
        },
      }));
  },
  takeBrowserOpenRequest: () => {
    const request = get().browserOpenRequest;
    if (request) set({ browserOpenRequest: null });
    return request;
  },
});
