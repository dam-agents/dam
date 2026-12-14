import { useEffect } from "react";

import { useStore } from "../../../store.js";
import { useAssistantState } from "../../assistants/api/assistant-state.js";
import { useAgents } from "../api/queries.js";
import { landingAssistantId } from "../lib/assistant-landing.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The first thing a person meets when their assistant
 * has not been used yet, or when they have not closed its welcome, is the
 * assistant's chat, not Home: signing in then lands there once per page load, and
 * every later visit to Home stays where they put it. A landing for an unseen
 * welcome opens the welcome over that chat; nothing else opens it, so a deep link
 * to the chat never does. The decision waits for the agent list and the
 * assistant's record, so the last of them decides and a guess never spends the
 * one-shot; the assistant must be in the list, so a record whose Agent they
 * deleted lands nowhere. The one-shot lives in the store, so resetting a person's
 * onboarding releases it and the next evaluation routes them exactly as a
 * first-timer is routed.
 */
export function useLandInAssistantChat(): void {
  const view = useStore((s) => s.view);
  const spent = useStore((s) => s.assistantLandingSpent);
  const afterReset = useStore((s) => s.assistantLandingAfterReset);
  const agents = useAgents();
  const { data: state, isSuccess: stateLoaded } = useAssistantState();
  const listed =
    agents.data?.list.some((agent) => agent.id === state?.agentId) ?? false;
  /* UNIT_BOUNDARY_DESCRIPTION: an Agent of their own is what says the person was here before the assistant: the assistant's chat is the first open, not a redirect for an account that has one. */
  const ownsOtherAgents =
    agents.data?.list.some((agent) => agent.id !== state?.agentId) ?? false;

  useEffect(() => {
    if (spent) return;
    const decision = landingAssistantId({
      view,
      listLoaded: agents.isSuccess,
      stateLoaded,
      recordReady: state?.ready === true,
      assistantId: listed ? (state?.agentId ?? null) : null,
      used: state?.used,
      welcomed: state?.welcomed,
      ownsOtherAgents,
      afterReset,
    });
    if (!decision.decide) return;
    useStore.getState().spendAssistantLanding();
    if (decision.landIn === null) return;
    useStore.getState().selectAgent(decision.landIn);
    if (decision.welcome) useStore.getState().openAssistantWelcome();
  }, [
    afterReset,
    agents.isSuccess,
    listed,
    ownsOtherAgents,
    spent,
    state,
    stateLoaded,
    view,
  ]);
}
