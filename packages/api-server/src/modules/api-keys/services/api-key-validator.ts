import {
  isPermission,
  narrowedKeyScopes,
  PLATFORM_AGENT_KEY_SCOPES,
  type AgentKeyScopes,
  type Permission,
} from "api-server-api";
import { err, ok, type Result } from "../../../core/result.js";
import type { ApiKeyRow } from "../domain/types.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: A live key, as authentication reads it. A user's
 * key holds one list of permissions. An Agent's key names its Agent and holds
 * a list on that Agent and a list on its sub-agents; the key the platform
 * issues holds its roles' lists. A stored name that is not a permission of
 * the table is dropped, so it allows nothing; what a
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

/**
 * UNIT_BOUNDARY_DESCRIPTION: The two lists an Agent's key holds. The key the
 * platform issues, marked `holdsRoles`, holds its roles' own lists, read from
 * the role table now, so a role that grows grows it. Narrowed by its owner,
 * it holds of its roles' switches only those its lists name, and everything
 * no switch covers, reading included, also read now. Any other Agent's key
 * holds what it stores. The one reader of all three, for authentication and
 * for the owner's list alike.
 */
export function agentKeyScopesOf(row: ApiKeyRow): AgentKeyScopes {
  const stored = {
    itself: permissionsOfStoredNames(row.scopes),
    subAgents: permissionsOfStoredNames(row.subAgentScopes),
  };
  if (!row.holdsRoles) return stored;
  return row.narrowed ? narrowedKeyScopes(stored) : PLATFORM_AGENT_KEY_SCOPES;
}

/* UNIT_BOUNDARY_DESCRIPTION: a user's key holds the list it stores, whatever else the row says: only a key that names an Agent is read as an Agent's key. */
function holderOf(row: ApiKeyRow): ValidatedApiKey["holder"] {
  if (row.agentId === null)
    return { kind: "user", scopes: permissionsOfStoredNames(row.scopes) };
  return { kind: "agent", agentId: row.agentId, scopes: agentKeyScopesOf(row) };
}

/* UNIT_BOUNDARY_DESCRIPTION: whether a stored key is live now, and what it then proves: the one reading of a key's row, for a token shown at a request and for a key named by its id alike. */
function liveKeyOf(
  row: ApiKeyRow | null,
): Result<ValidatedApiKey, ApiKeyValidationFailure> {
  if (!row) return err("unknown");
  if (row.revokedAt) return err("revoked");
  if (row.expiresAt && row.expiresAt.getTime() <= Date.now()) {
    return err("expired");
  }
  return ok({ id: row.id, ownerSub: row.ownerSub, holder: holderOf(row) });
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: A key named by its id, as authentication would
 * read it now, or null once it is revoked, expired or gone. For what the
 * platform keeps open on a key's decision after the request that showed the
 * token has ended, so it can be decided again with the same key and no token
 * is kept.
 */
export type LiveApiKeyById = (id: string) => Promise<ValidatedApiKey | null>;

export function createLiveApiKeyById(
  findById: (id: string) => Promise<ApiKeyRow | null>,
): LiveApiKeyById {
  return async (id) => {
    const live = liveKeyOf(await findById(id));
    return live.ok ? live.value : null;
  };
}

export function createApiKeyValidator(
  deps: ApiKeyValidatorDeps,
): ApiKeyValidator {
  return async (token) => {
    const hash = deps.hashToken(token);
    const row = await deps.findByHash(hash);
    const live = liveKeyOf(row);
    if (!live.ok || !row) return live;

    void deps.touchLastUsed(row.id).catch(() => {});

    return live;
  };
}
