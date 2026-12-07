/* UNIT_BOUNDARY_DESCRIPTION: a stored key. `scopes` and `subAgentScopes` are the names stored, read as permissions only when a key is authenticated, where a name the table does not have is dropped. `agentId` names the Agent an Agent's key belongs to; a user's key has none and no `subAgentScopes`. */
export interface ApiKeyRow {
  id: string;
  ownerSub: string;
  name: string;
  hash: string;
  scopes: readonly string[];
  agentId: string | null;
  subAgentScopes: readonly string[] | null;
  expiresAt: Date | null;
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  revokedReason: string | null;
}

export type NewApiKey = Pick<
  ApiKeyRow,
  | "id"
  | "ownerSub"
  | "name"
  | "hash"
  | "scopes"
  | "agentId"
  | "subAgentScopes"
  | "expiresAt"
>;
