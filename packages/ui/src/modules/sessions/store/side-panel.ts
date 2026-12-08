import type { StateCreator } from "zustand";

import type { PlatformStore } from "../../../store.js";
import { rememberedDock } from "../lib/agent-panels.js";
import { type Dock, dockKey } from "../lib/dock.js";

export interface SidePanelSlice {
  approvalsOpen: boolean;
  artifactPanelOpen: boolean;
  sidePanelMaximized: string | null;
  dock: Dock | null;
  dockDirty: boolean;
  dockEdit: boolean;
  setApprovalsOpen: (open: boolean) => void;
  setArtifactPanelOpen: (open: boolean) => void;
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
  approvalsOpen: false,
  artifactPanelOpen: false,
  sidePanelMaximized: null,
  dock: null,
  dockDirty: false,
  dockEdit: false,
  setApprovalsOpen: (approvalsOpen) =>
    set((state) =>
      approvalsOpen
        ? { approvalsOpen: true, artifactPanelOpen: false }
        : state.approvalsOpen
          ? { approvalsOpen: false, sidePanelMaximized: null }
          : state,
    ),
  setArtifactPanelOpen: (artifactPanelOpen) =>
    set(
      artifactPanelOpen
        ? { artifactPanelOpen: true, approvalsOpen: false }
        : { artifactPanelOpen: false, sidePanelMaximized: null },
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
        approvalsOpen: dock ? false : state.approvalsOpen,
        artifactPanelOpen: dock ? dock.kind === "artifact" : false,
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
