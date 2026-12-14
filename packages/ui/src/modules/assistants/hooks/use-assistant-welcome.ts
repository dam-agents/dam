import { useStore } from "../../../store.js";
import { useProviderConnections } from "../../sessions/api/session-pair.js";
import { sharedCurveBender } from "../../sessions/lib/curve-bender.js";
import { useAssistantState } from "../api/assistant-state.js";
import { isAssistantChat } from "../lib/greeting.js";

/** UNIT_BOUNDARY_DESCRIPTION: whether the welcome covers this chat: the landing opened it in this page load, and the chat is the assistant's. */
export function useAssistantWelcomeOpen(agentId: string | null): boolean {
  const flagged = useStore((s) => s.assistantWelcomeOpen);
  const assistantId = useAssistantState().data?.agentId ?? null;
  return flagged && isAssistantChat({ assistantId, selectedAgent: agentId });
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The one answer the chat and the welcome share:
 * whether the welcome is open, whether it is ready to draw, and whether it has
 * the CurveBender step. It is ready once the assistant's provider list has
 * answered or has failed. On the person's own agent that list is
 * `connections.list`, which retries three times first, so a failing list leaves
 * the chat blank for a few seconds. A failure then counts as no shared
 * CurveBender and gives the shorter welcome, so the chat is never left with no
 * welcome, no greeting and no provider prompt.
 */
export function useAssistantWelcome(agentId: string | null): {
  open: boolean;
  ready: boolean;
  withCurveBender: boolean;
} {
  const open = useAssistantWelcomeOpen(agentId);
  const providers = useProviderConnections(agentId);
  return {
    open,
    ready: providers.loaded || providers.failed,
    withCurveBender:
      !providers.failed && sharedCurveBender(providers.owned) !== undefined,
  };
}
