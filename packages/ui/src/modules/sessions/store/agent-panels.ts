import type { StateCreator } from "zustand";

import type { PlatformStore } from "../../../store.js";
import {
  type AgentPanelsMap,
  type AgentSectionId,
  dropLegacyPanelKeys,
  readAgentPanels,
  withAgentPanels,
  withoutAgent,
  writeAgentPanels,
} from "../lib/agent-panels.js";

export interface AgentPanelsSlice {
  agentPanels: AgentPanelsMap;
  setAgentSection: (agentId: string, id: AgentSectionId, open: boolean) => void;
  forgetAgentPanels: (agentId: string) => void;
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
  };
};
