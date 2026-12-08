/**
 * UNIT_BOUNDARY_DESCRIPTION: the sidebar's agent view follows only the
 * user's clicks in the sidebar, except when the chat moves to another
 * Agent from outside it, by a link, a notification or the palette: then the
 * view goes back to All agents, so the open Session is always one the list
 * can hold. A chat closed for another page leaves the view as it is.
 */
export function sidebarAgentAfterShown(
  sidebarAgent: string | null,
  shownAgent: string | null,
): string | null {
  return sidebarAgent !== null &&
    shownAgent !== null &&
    shownAgent !== sidebarAgent
    ? null
    : sidebarAgent;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: an agent view ends, back to All agents, once the
 * loaded agent list no longer holds its Agent, or holds it disabled: a
 * disabled Agent's Sessions are on its stopped machine, so the view would
 * list nothing true. The owner's own row has left the sidebar by then; a
 * shared one stays under Shared with me, where a click opens its chat.
 */
export function sidebarAgentViewEnds(
  sidebarAgent: string | null,
  listed: { disabled: boolean } | null,
): boolean {
  return sidebarAgent !== null && (listed === null || listed.disabled);
}
