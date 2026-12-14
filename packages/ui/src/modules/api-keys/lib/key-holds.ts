import type { ApiKeyView } from "api-server-api";

const count = (n: number): string => `${n} permission${n === 1 ? "" : "s"}`;

/* UNIT_BOUNDARY_DESCRIPTION: the line that says whom a key acts as and what it holds: a person's key its count; an Agent's key its counts on the Agent and on its sub-agents; the key the platform issues to an Agent, everything an agent may do, since it holds its roles and no count of its own. `agentName` is null for a person's key. */
export function keyHolds(
  apiKey: Pick<ApiKeyView, "scopes" | "subAgentScopes" | "holdsRoles">,
  agentName: string | null,
): string {
  if (agentName === null) return `Acts as you · ${count(apiKey.scopes.length)}`;
  if (apiKey.holdsRoles)
    return `Acts as ${agentName} · everything an agent may do, on it and its sub-agents`;
  return `Acts as ${agentName} · ${count(apiKey.scopes.length)} on it · ${count(apiKey.subAgentScopes?.length ?? 0)} on its sub-agents`;
}
