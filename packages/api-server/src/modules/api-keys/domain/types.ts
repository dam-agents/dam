/* UNIT_BOUNDARY_DESCRIPTION: a stored key. `scopes` and `subAgentScopes` are the names stored, read as permissions only when a key is authenticated, where a name the table does not have is dropped. `agentId` names the Agent an Agent's key belongs to; a user's key has none and no `subAgentScopes`. `holdsRoles` marks the key the platform issues to an Agent, which holds everything its roles give and stores no list, unless `narrowed`: then its lists are the switches its owner turned on, and it holds those with everything of its roles no switch covers. */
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
  narrowed: boolean;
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
  | "narrowed"
>;
