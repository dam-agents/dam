import type { SidebarPanelId } from "../lib/sidebar-panels.js";
import { useAgentSection } from "./use-agent-section.js";

export type ChatSectionId = Exclude<SidebarPanelId, "processes">;

export interface ChatSection {
  id: ChatSectionId;
  open: boolean;
  setOpen: (open: boolean) => void;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The sections beside an Agent's conversation, as
 * the design's chat refresh draws them: Files and Artifacts, in the order the
 * column stacks them, each with whether it is open for this Agent and the
 * setter that opens or closes it there. The column draws from this list and
 * the agent menu's items are made from it, so a section closed with its X
 * always opens again.
 */
export function useChatSections(agentId: string | null): ChatSection[] {
  const files = useAgentSection(agentId, "files");
  const artifacts = useAgentSection(agentId, "artifacts");
  return [
    { id: "files", ...files },
    { id: "artifacts", ...artifacts },
  ];
}
