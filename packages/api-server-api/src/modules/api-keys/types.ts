import type { z } from "zod";
import type { Scope } from "../../scopes.js";
import type { apiKeyCreateInputSchema } from "./schemas.js";

export interface ApiKeyView {
  id: string;
  name: string;
  scopes: readonly Scope[];
  /* UNIT_BOUNDARY_DESCRIPTION: the one Agent of an Agent key, and what it holds on that Agent's sub-agents; both absent on an owner key. */
  agentId?: string;
  subAgentScopes?: readonly Scope[];
  /* UNIT_BOUNDARY_DESCRIPTION: why the platform revoked the key, when it did: a key bound to several Agents or to none, which is neither an owner key nor an Agent key. Such a key is listed until its owner removes it. */
  revokedReason?: "not-one-agent";
  expiresAt: string | null;
  createdAt: string;
  lastUsedAt: string | null;
}

export type ApiKeyCreateInput = z.infer<typeof apiKeyCreateInputSchema>;

export interface ApiKeyCreateResult {
  key: ApiKeyView;
  plaintext: string;
}

export interface ApiKeysService {
  list(): Promise<ApiKeyView[]>;
  create(input: ApiKeyCreateInput): Promise<ApiKeyCreateResult>;
  revoke(id: string): Promise<void>;
}

export const API_KEY_PREFIX = "pk_";
