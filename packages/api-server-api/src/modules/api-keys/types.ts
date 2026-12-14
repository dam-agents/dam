import type { z } from "zod";
import type { Permission } from "../access/index.js";
import type { apiKeyCreateInputSchema } from "./schemas.js";

/* UNIT_BOUNDARY_DESCRIPTION: why the platform revoked a key itself: it was bound to several Agents, or to none, which no key may be since keys hold permissions. Shown on the API keys page so the owner knows to make a new one. */
export type ApiKeyRevokedReason = "boundToSeveralAgents";

/**
 * UNIT_BOUNDARY_DESCRIPTION: A key as its owner reads it. A user's key holds
 * one list, `scopes`, over all its user's roles reach. An Agent's key names
 * its Agent and holds `scopes` on that Agent and `subAgentScopes` on its
 * sub-agents. The key the platform issues to an Agent, until its owner
 * narrows it, is marked `holdsRoles`:
 * its lists are everything its roles give, now. A key the platform revoked
 * itself carries the reason.
 */
export interface ApiKeyView {
  id: string;
  name: string;
  scopes: readonly Permission[];
  agentId?: string;
  subAgentScopes?: readonly Permission[];
  holdsRoles?: true;
  expiresAt: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  revokedReason?: ApiKeyRevokedReason;
}

export type ApiKeyCreateInput = z.input<typeof apiKeyCreateInputSchema>;

export interface ApiKeyCreateResult {
  key: ApiKeyView;
  plaintext: string;
}

export interface ApiKeysService {
  list(): Promise<ApiKeyView[]>;
  create(
    input: z.output<typeof apiKeyCreateInputSchema>,
  ): Promise<ApiKeyCreateResult>;
  revoke(id: string): Promise<void>;
}

export const API_KEY_PREFIX = "pk_";
