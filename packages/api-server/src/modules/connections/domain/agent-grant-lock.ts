/* UNIT_BOUNDARY_DESCRIPTION: the key of an Agent's grant lock. Every write of the Agent's grants holds it, and so does every write of its Editor List, so a grant that makes the Agent act as its owner and an Agent Editor named on it are never written past each other. */
export const agentGrantLockKey = (agentId: string): string =>
  `agent:connections:${agentId}`;
