import type { ApiContext, Scope } from "api-server-api";

type User = ApiContext["user"];

/* UNIT_BOUNDARY_DESCRIPTION: the callers the door makes, for tests: the owner signed in, an owner key holding some scopes on all of the owner's Agents, and an Agent key holding two lists on one Agent. */
export const person = (sub = "owner-1"): User => ({
  sub,
  preferredUsername: sub,
  holder: { kind: "person" },
  agentIds: "*",
});

export const ownerKey = (scopes: readonly Scope[], sub = "owner-1"): User => ({
  sub,
  preferredUsername: sub,
  holder: { kind: "ownerKey", scopes },
  agentIds: "*",
  keyId: "key-1",
});

export const agentKey = (
  agentId: string,
  itself: readonly Scope[],
  subAgents: readonly Scope[] = [],
  sub = "owner-1",
): User => ({
  sub,
  preferredUsername: sub,
  holder: { kind: "agentKey", agentId, itself, subAgents },
  agentIds: [agentId],
  keyId: `key-${agentId}`,
});
