export function signedInConnectionId(search: string): string | null {
  const params = new URLSearchParams(search);
  if (params.get("oauth") !== "success") return null;
  return params.get("connection");
}

/* UNIT_BOUNDARY_DESCRIPTION: the provider answers in this window, and the
 * sign-in is finished here, by the person who started it: the callback writes
 * nothing, and the flow names this person's own account. */
export function signedInFlowState(search: string): string | null {
  const params = new URLSearchParams(search);
  if (params.get("oauth") !== "success") return null;
  return params.get("state");
}
