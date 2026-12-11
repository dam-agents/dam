/**
 * UNIT_BOUNDARY_DESCRIPTION: the line `dam agent create --parent` and
 * `dam run` print for an agent to paste, unchanged, into its reply:
 * `[<name>](platform://agent?id=<id>&session=<session>)`, which the chat
 * shows as the Agent's card. A new sub-agent has no session yet, so its line
 * names the Agent alone. The name is the link's text, so its `\`, `[` and
 * `]` are escaped and cannot end the text early.
 */
export function agentLinkLine(
  agent: { id: string; name: string },
  sessionId?: string,
): string {
  const text = agent.name.replace(/[\\[\]]/g, "\\$&");
  const query = new URLSearchParams({ id: agent.id });
  if (sessionId !== undefined) query.set("session", sessionId);
  return `[${text}](platform://agent?${query.toString()})`;
}
