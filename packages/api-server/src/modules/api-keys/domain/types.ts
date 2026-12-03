import type { AccessEntry, Scope } from "api-server-api";

/* UNIT_BOUNDARY_DESCRIPTION: an access entry as the platform stores it on a key. On an Agent's own key its reach may be `self`, the key's Agent, worked out each time the key is used, so the entries the platform writes are the same for every Agent. */
export type StoredAccessEntry = Omit<AccessEntry, "reach"> & {
  reach: AccessEntry["reach"] | "self";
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
