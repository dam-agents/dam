import type { StateCreator } from "zustand";

import type { PlatformStore } from "../../../store.js";
import { rememberedDock } from "../lib/agent-panels.js";
import { type Dock, dockKey, dockTab } from "../lib/dock.js";
import type { SidePanelTab } from "../lib/side-panel.js";

export interface SidePanelSlice {
  sidePanelTab: SidePanelTab | null;
  sidePanelMaximized: string | null;
  dock: Dock | null;
  dockDirty: boolean;
  dockEdit: boolean;
  setSidePanelTab: (tab: SidePanelTab | null) => void;
  setSidePanelMaximized: (view: string | null) => void;
  setDockDirty: (dirty: boolean) => void;
  setDockEdit: (edit: boolean) => void;
  setDock: (dock: Dock | null, opts?: { edit?: boolean }) => void;
}

export const createSidePanelSlice: StateCreator<
  PlatformStore,
  [],
  [],
  SidePanelSlice
> = (set, get) => ({
  sidePanelTab: null,
  sidePanelMaximized: null,
  dock: null,
  dockDirty: false,
  dockEdit: false,
  setSidePanelTab: (tab) =>
    set(
      tab === null
        ? { sidePanelTab: null, sidePanelMaximized: null }
        : { sidePanelTab: tab },
    ),
  setSidePanelMaximized: (view) => set({ sidePanelMaximized: view }),
  setDockDirty: (dockDirty) => set({ dockDirty }),
  setDockEdit: (dockEdit) => set({ dockEdit }),
  /* UNIT_BOUNDARY_DESCRIPTION: what the docked slot shows is what the Agent's chat remembers for next time: an Agent's own panel, opened by the person or by a fresh browser link, or nothing once an item or an empty slot takes its place. Leaving a chat empties the slot without this setter, so it forgets nothing. */
  setDock: (dock, opts) => {
    const agentId =
      dock && "agentId" in dock
        ? dock.agentId
        : get().view === "chat"
          ? get().selectedAgent
          : null;
    if (agentId) get().rememberAgentDock(agentId, rememberedDock(dock));
    set((state) => {
      const sameDock = dockKey(dock) === dockKey(state.dock);
      return {
        dock,
        sidePanelTab: dock ? dockTab[dock.kind] : state.sidePanelTab,
        sidePanelMaximized: sameDock ? state.sidePanelMaximized : null,
        dockDirty: sameDock && dock !== null ? state.dockDirty : false,
        dockEdit:
          dock?.kind === "file" || dock?.kind === "artifact"
            ? (opts?.edit ?? false)
            : false,
      };
    });
  },
});
