/* UNIT_BOUNDARY_DESCRIPTION: a stored key. `scopes` and `subAgentScopes` are the names stored, read as permissions only when a key is authenticated, where a name the table does not have is dropped. `agentId` names the Agent an Agent's key belongs to; a user's key has none and no `subAgentScopes`. `holdsRoles` marks the key the platform issues to an Agent: its lists are the permissions of the switches its grant gives, and it holds those with every read of its roles. */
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
  holdsRoles: boolean;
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
  | "holdsRoles"
>;
