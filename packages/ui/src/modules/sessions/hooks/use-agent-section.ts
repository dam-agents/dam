import { useCallback } from "react";

import { useStore } from "../../../store.js";
import { type AgentSectionId, sectionOpen } from "../lib/agent-panels.js";

export interface AgentSection {
  open: boolean;
  setOpen: (open: boolean) => void;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: one section beside an Agent's conversation, open
 * or closed as this person left it for that Agent. With no Agent the section
 * shows its default and the setter changes nothing.
 */
export function useAgentSection(
  agentId: string | null,
  id: AgentSectionId,
): AgentSection {
  const open = useStore((s) => sectionOpen(s.agentPanels, agentId, id));
  const setAgentSection = useStore((s) => s.setAgentSection);
  const setOpen = useCallback(
    (next: boolean) => {
      if (agentId !== null) setAgentSection(agentId, id, next);
    },
    [agentId, id, setAgentSection],
  );
  return { open, setOpen };
}
