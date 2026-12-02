import type { AccessEntry, Scope } from "api-server-api";

/* UNIT_BOUNDARY_DESCRIPTION: an access entry as the platform stores it on an Agent's key. Its reach may name Agents by their relation to the key's Agent, worked out each time the key is used: `self` is that Agent, and `created` the sub-agents it created with its own key. So a sub-agent the Agent creates later is in reach without the key being written again. */
export type StoredAccessEntry = Omit<AccessEntry, "reach"> & {
  reach: AccessEntry["reach"] | "self" | "created";
};

export interface ApiKeyRow {
  id: string;
  ownerSub: string;
  name: string;
  hash: string;
  scopes: readonly Scope[];
  agentIds: readonly string[] | null;
  agentId: string | null;
  access: readonly StoredAccessEntry[] | null;
  expiresAt: Date | null;
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
}

export type NewApiKey = Pick<
  ApiKeyRow,
  | "id"
  | "ownerSub"
  | "name"
  | "hash"
  | "scopes"
  | "agentIds"
  | "agentId"
  | "access"
  | "expiresAt"
>;
