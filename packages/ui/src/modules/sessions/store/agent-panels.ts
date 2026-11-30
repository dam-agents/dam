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
  const update = (next: AgentPanelsMap) => {
    if (next === get().agentPanels) return;
    writeAgentPanels(next);
    set({ agentPanels: next });
  };
  return {
    agentPanels: initialAgentPanels(),
    setAgentSection: (agentId, id, open) =>
      update(withAgentPanels(get().agentPanels, agentId, { [id]: open })),
    forgetAgentPanels: (agentId) =>
      update(withoutAgent(get().agentPanels, agentId)),
    rememberAgentDock: (agentId, dock) => {
      if (get().agentPanels[agentId]?.dock === dock) return;
      update(withAgentPanels(get().agentPanels, agentId, { dock }));
    },
    /* UNIT_BOUNDARY_DESCRIPTION: entering an Agent's chat puts back the panel the person left docked there. It sets the slot directly, so it records nothing and never asks to discard a draft; an occupied slot is left as it is. */
    restoreAgentDock: () => {
      const { view, selectedAgent, dock, agentPanels } = get();
      if (view !== "chat" || selectedAgent === null || dock !== null) return;
      const restored = restoredDock(agentPanels, selectedAgent);
      if (restored)
        set({ dock: restored, sidePanelTab: dockTab[restored.kind] });
    },
  };
};
