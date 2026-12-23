// UNIT_BOUNDARY_DESCRIPTION: what the app does next when a GitHub sign-in returned on an Agent's page. Nothing is decided while the connections, the Agents or the Agent's grants are still loading, since each of them changes the answer: the account may not be one, the viewer may not be the owner, and the Agent may hold the account already. Then the owner is asked what the Agent reaches, anyone else is told the sign-in is there, and a sign-in that is no account or that the Agent holds asks nothing. The owner of a sub-agent is told too: a sub-agent reaches what its parent reaches, and its parent does not hold a sign-in made just now.
export type SignInFollowUpStep = "wait" | "ask" | "tell" | "done";

export function signInFollowUpStep(state: {
  /* UNIT_BOUNDARY_DESCRIPTION: whether the returned sign-in is a GitHub account; undefined while the connections load. */
  isAccount: boolean | undefined;
  agentsLoaded: boolean;
  grantsLoaded: boolean;
  viewerSetsScope: boolean;
  /* UNIT_BOUNDARY_DESCRIPTION: the Agent is a sub-agent, which holds a Connection only as its parent holds it. */
  heldAsParent: boolean;
  held: boolean;
}): SignInFollowUpStep {
  if (
    state.isAccount === undefined ||
    !state.agentsLoaded ||
    !state.grantsLoaded
  )
    return "wait";
  if (!state.isAccount) return "done";
  if (!state.viewerSetsScope) return "tell";
  if (state.held) return "done";
  return state.heldAsParent ? "tell" : "ask";
}
