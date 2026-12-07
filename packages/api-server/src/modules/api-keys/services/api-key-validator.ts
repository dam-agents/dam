import {
  isPermission,
  type AgentKeyScopes,
  type Permission,
} from "api-server-api";
import { err, ok, type Result } from "../../../core/result.js";
import type { ApiKeyRow } from "../domain/types.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: A live key, as authentication reads it. A user's
 * key holds one list of permissions. An Agent's key names its Agent and holds
 * a list on that Agent and a list on its sub-agents. A stored name that is
 * not a permission of the table is dropped, so it allows nothing; what a
 * listed permission allows is still `authorize`'s to decide, against the
 * roles of the key's principal.
 */
export interface ValidatedApiKey {
  id: string;
  ownerSub: string;
  holder:
    | { kind: "user"; scopes: readonly Permission[] }
    | { kind: "agent"; agentId: string; scopes: AgentKeyScopes };
}

export type ApiKeyValidationFailure = "unknown" | "expired" | "revoked";

interface ApiKeyValidatorDeps {
  hashToken: (token: string) => string;
  findByHash: (hash: string) => Promise<ApiKeyRow | null>;
  touchLastUsed: (id: string) => Promise<void>;
}

export type ApiKeyValidator = (
  token: string,
) => Promise<Result<ValidatedApiKey, ApiKeyValidationFailure>>;

export function permissionsOfStoredNames(
  names: readonly string[] | null,
): Permission[] {
  return (names ?? []).filter(isPermission);
}

function holderOf(row: ApiKeyRow): ValidatedApiKey["holder"] {
  const scopes = permissionsOfStoredNames(row.scopes);
  if (row.agentId === null) return { kind: "user", scopes };
  return {
    kind: "agent",
    agentId: row.agentId,
    scopes: {
      itself: scopes,
      subAgents: permissionsOfStoredNames(row.subAgentScopes),
    },
  };
}

export function createApiKeyValidator(
  deps: ApiKeyValidatorDeps,
): ApiKeyValidator {
  return async (token) => {
    const hash = deps.hashToken(token);
    const row = await deps.findByHash(hash);
    if (!row) return err("unknown");
    if (row.revokedAt) return err("revoked");
    if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) {
      return err("expired");
    }

    void deps.touchLastUsed(row.id).catch(() => {});

    return ok({ id: row.id, ownerSub: row.ownerSub, holder: holderOf(row) });
  };
}
