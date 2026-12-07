/**
 * UNIT_BOUNDARY_DESCRIPTION: What a deleted Agent leaves behind in the API
 * keys. A key that belongs to the Agent is its identity at the platform API,
 * so every one is revoked; no other key names an Agent.
 */
export function createAgentKeysCleanup(deps: {
  revokeOwn: (agentId: string) => Promise<void>;
}): (agentId: string) => Promise<void> {
  return (agentId) => deps.revokeOwn(agentId);
}
