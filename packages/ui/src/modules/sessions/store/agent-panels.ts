import type { StateCreator } from "zustand";

import type { PlatformStore } from "../../../store.js";
import {
  type AgentDockKind,
  type AgentPanelsMap,
  type AgentSectionId,
  dropLegacyPanelKeys,
  readAgentPanels,
  restoredDock,
  withAgentPanels,
  withoutAgent,
  writeAgentPanels,
} from "../lib/agent-panels.js";
import { dockTab } from "../lib/dock.js";

export interface AgentPanelsSlice {
  agentPanels: AgentPanelsMap;
  setAgentSection: (agentId: string, id: AgentSectionId, open: boolean) => void;
  forgetAgentPanels: (agentId: string) => void;
  rememberAgentDock: (agentId: string, dock: AgentDockKind | undefined) => void;
  restoreAgentDock: () => void;
}

function initialAgentPanels(): AgentPanelsMap {
  dropLegacyPanelKeys();
  return readAgentPanels();
}

export const createAgentPanelsSlice: StateCreator<
  PlatformStore,
  [],
  [],
  AgentPanelsSlice
> = (set, get) => {
  /* UNIT_BOUNDARY_DESCRIPTION: each change starts from what the browser holds now, not from this tab's copy, so a choice another tab stored meanwhile is kept. */
  const update = (change: (map: AgentPanelsMap) => AgentPanelsMap) => {
    const stored = readAgentPanels();
    const next = change(stored);
    if (next === stored) return;
    writeAgentPanels(next);
    set({ agentPanels: next });
  };
  return {
    agentPanels: initialAgentPanels(),
    setAgentSection: (agentId, id, open) =>
      update((map) => withAgentPanels(map, agentId, { [id]: open })),
    forgetAgentPanels: (agentId) => update((map) => withoutAgent(map, agentId)),
    rememberAgentDock: (agentId, dock) =>
      update((map) =>
        map[agentId]?.dock === dock
          ? map
          : withAgentPanels(map, agentId, { dock }),
      ),
    /* UNIT_BOUNDARY_DESCRIPTION: entering an Agent's chat puts back the panel the person left docked there. It sets the slot directly, so it records nothing and never asks to discard a draft; an occupied slot is left as it is. */
    restoreAgentDock: () => {
      const { view, selectedAgent, dock } = get();
      if (view !== "chat" || selectedAgent === null || dock !== null) return;
      const restored = restoredDock(readAgentPanels(), selectedAgent);
      if (restored)
        set({ dock: restored, sidePanelTab: dockTab[restored.kind] });
    },
  };
};
