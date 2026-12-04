import type { z } from "zod";
import type { AccessEntry } from "./access.js";
import type { apiKeyCreateInputSchema, scopeSchema } from "./schemas.js";

export {
  AGENT_SCOPES,
  ALL_SCOPES,
  CREDENTIAL_SCOPES,
  SATELLITE_SCOPES,
} from "./schemas.js";

export type Scope = z.infer<typeof scopeSchema>;

type AgentBinding = readonly string[] | "*";

export interface ApiKeyView {
  id: string;
  name: string;
  scopes: readonly Scope[];
  agentIds: AgentBinding;
  access: readonly AccessEntry[];
  agentId?: string;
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
