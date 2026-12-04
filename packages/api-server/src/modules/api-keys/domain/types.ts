import type { Scope } from "api-server-api";

export interface ApiKeyRow {
  id: string;
  ownerSub: string;
  name: string;
  hash: string;
  scopes: readonly Scope[];
  agentId: string | null;
  subAgentScopes: readonly Scope[] | null;
  revokedReason: "not-one-agent" | null;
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
  | "agentId"
  | "subAgentScopes"
  | "expiresAt"
>;
