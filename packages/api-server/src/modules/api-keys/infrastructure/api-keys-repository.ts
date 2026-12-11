import {
  apiKeyRevocations,
  apiKeys,
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
  type Db,
} from "db";
import type { ApiKeyRow, NewApiKey } from "../domain/types.js";

function toRow(r: typeof apiKeys.$inferSelect): ApiKeyRow {
  return {
    id: r.id,
    ownerSub: r.ownerSub,
    name: r.name,
    hash: r.hash,
    scopes: r.scopes,
    agentId: r.agentId,
    subAgentScopes: r.subAgentScopes,
    expiresAt: r.expiresAt,
    createdAt: r.createdAt,
    lastUsedAt: r.lastUsedAt,
    revokedAt: r.revokedAt,
    revokedReason: r.revokedReason,
    holdsRoles: r.holdsRoles,
    narrowed: r.narrowed,
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: an owner's live keys, and the keys the platform revoked itself with a reason, so the owner reads why a key stopped working. */
export function listApiKeysByOwner(db: Db) {
  return async (ownerSub: string): Promise<ApiKeyRow[]> => {
    const rows = await db
      .select()
      .from(apiKeys)
      .where(
        and(
          eq(apiKeys.ownerSub, ownerSub),
          or(isNull(apiKeys.revokedAt), isNotNull(apiKeys.revokedReason)),
        ),
      )
      .orderBy(desc(apiKeys.createdAt));
    return rows.map(toRow);
  };
}

export function insertApiKey(db: Db) {
  return async (row: NewApiKey): Promise<ApiKeyRow> => {
    const [inserted] = await db
      .insert(apiKeys)
      .values({
        id: row.id,
        ownerSub: row.ownerSub,
        name: row.name,
        hash: row.hash,
        scopes: [...row.scopes],
        agentId: row.agentId,
        subAgentScopes: row.subAgentScopes ? [...row.subAgentScopes] : null,
        expiresAt: row.expiresAt,
        holdsRoles: row.holdsRoles,
        narrowed: row.narrowed,
      })
      .returning();
    return toRow(inserted!);
  };
}

export function findActiveApiKeyByHash(db: Db) {
  return async (hash: string): Promise<ApiKeyRow | null> => {
    const rows = await db
      .select()
      .from(apiKeys)
      .where(and(eq(apiKeys.hash, hash), isNull(apiKeys.revokedAt)))
      .limit(1);
    return rows[0] ? toRow(rows[0]) : null;
  };
}

export function findActiveApiKeyById(db: Db) {
  return async (id: string): Promise<ApiKeyRow | null> => {
    const rows = await db
      .select()
      .from(apiKeys)
      .where(and(eq(apiKeys.id, id), isNull(apiKeys.revokedAt)))
      .limit(1);
    return rows[0] ? toRow(rows[0]) : null;
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: revokes an owner's live key. On a key the platform already revoked with a reason, it clears the reason, so the key leaves the owner's list; the key stays revoked. */
export function revokeApiKey(db: Db) {
  return async (id: string, ownerSub: string): Promise<boolean> => {
    const result = await db
      .update(apiKeys)
      .set({
        revokedAt: sql`coalesce(${apiKeys.revokedAt}, now())`,
        revokedReason: null,
      })
      .where(
        and(
          eq(apiKeys.id, id),
          eq(apiKeys.ownerSub, ownerSub),
          or(isNull(apiKeys.revokedAt), isNotNull(apiKeys.revokedReason)),
        ),
      )
      .returning({ id: apiKeys.id });
    return result.length > 0;
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: narrows a live key the platform issued to an Agent of this owner to the switches turned on, or with null makes it hold everything its roles give again. The key keeps its id and token, so the Agent's gateway changes nothing and the next call is decided by the new lists. Answers whether such a key was found. */
export function narrowAgentKey(db: Db) {
  return async (
    id: string,
    ownerSub: string,
    on: { itself: readonly string[]; subAgents: readonly string[] } | null,
  ): Promise<boolean> => {
    const result = await db
      .update(apiKeys)
      .set(
        on === null
          ? { narrowed: false, scopes: [], subAgentScopes: [] }
          : {
              narrowed: true,
              scopes: [...on.itself],
              subAgentScopes: [...on.subAgents],
            },
      )
      .where(
        and(
          eq(apiKeys.id, id),
          eq(apiKeys.ownerSub, ownerSub),
          eq(apiKeys.holdsRoles, true),
          isNull(apiKeys.revokedAt),
        ),
      )
      .returning({ id: apiKeys.id });
    return result.length > 0;
  };
}

export function touchApiKeyLastUsed(db: Db) {
  return async (id: string): Promise<void> => {
    await db
      .update(apiKeys)
      .set({ lastUsedAt: sql`now()` })
      .where(eq(apiKeys.id, id));
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: whether one key is still live, asked by a Connection that names it, so a Connection whose key the owner revoked in Settings reads as expired rather than active. */
export function activeApiKeyIds(db: Db) {
  return async (ids: readonly string[]): Promise<Set<string>> => {
    if (ids.length === 0) return new Set();
    const rows = await db
      .select({ id: apiKeys.id })
      .from(apiKeys)
      .where(and(inArray(apiKeys.id, [...ids]), isNull(apiKeys.revokedAt)));
    return new Set(rows.map((r) => r.id));
  };
}

export function insertApiKeyRevocation(db: Db) {
  return async (
    keyId: string,
    ownerSub: string,
    connectionId: string | null,
  ): Promise<void> => {
    await db
      .insert(apiKeyRevocations)
      .values({ keyId, ownerSub, connectionId })
      .onConflictDoNothing();
  };
}

export function listApiKeyRevocations(db: Db) {
  return async (
    olderThanSeconds: number,
  ): Promise<
    { keyId: string; ownerSub: string; connectionId: string | null }[]
  > =>
    db
      .select({
        keyId: apiKeyRevocations.keyId,
        ownerSub: apiKeyRevocations.ownerSub,
        connectionId: apiKeyRevocations.connectionId,
      })
      .from(apiKeyRevocations)
      .where(
        sql`${apiKeyRevocations.createdAt} < now() - make_interval(secs => ${olderThanSeconds})`,
      );
}

export function listApiKeyRevocationsForConnection(db: Db) {
  return async (connectionId: string): Promise<string[]> => {
    const rows = await db
      .select({ keyId: apiKeyRevocations.keyId })
      .from(apiKeyRevocations)
      .where(eq(apiKeyRevocations.connectionId, connectionId));
    return rows.map((r) => r.keyId);
  };
}

export function deleteApiKeyRevocation(db: Db) {
  return async (keyId: string): Promise<void> => {
    await db
      .delete(apiKeyRevocations)
      .where(eq(apiKeyRevocations.keyId, keyId));
  };
}

export function deleteApiKeyRevocationsForConnection(db: Db) {
  return async (connectionId: string): Promise<void> => {
    await db
      .delete(apiKeyRevocations)
      .where(eq(apiKeyRevocations.connectionId, connectionId));
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: whether any Connection's record names this key as the one it uses, read by the sweep so a key a Connection took over is never revoked for having been queued before that write landed. */
export function isApiKeyNamedByAConnection(db: Db) {
  return async (keyId: string): Promise<boolean> => {
    const rows = await db.execute<{ exists: number }>(sql`
      SELECT 1 AS exists FROM connections
      WHERE inputs->>'apiKeyId' = ${keyId}
         OR auth->'derived' @> jsonb_build_array(
              jsonb_build_object('inputs', jsonb_build_object('apiKeyId', ${keyId}::text)))
      LIMIT 1`);
    return (rows as unknown as unknown[]).length > 0;
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: revokes every live key that belongs to an Agent. Such a key is the Agent's own identity at the platform API, so it ends with the Agent: dropping the Agent from the key's binding alone would leave a live key that names an Agent that is gone. */
export function revokeApiKeysOfAgent(db: Db) {
  return async (agentId: string): Promise<void> => {
    await db
      .update(apiKeys)
      .set({ revokedAt: new Date() })
      .where(and(eq(apiKeys.agentId, agentId), isNull(apiKeys.revokedAt)));
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the Agents that live keys belong to, for the sweep that revokes the keys of an Agent that is gone. */
export function listKeyAgentIds(db: Db) {
  return async (): Promise<string[]> => {
    const rows = await db
      .selectDistinct({ agentId: apiKeys.agentId })
      .from(apiKeys)
      .where(and(isNotNull(apiKeys.agentId), isNull(apiKeys.revokedAt)));
    return rows.flatMap((r) => (r.agentId === null ? [] : [r.agentId]));
  };
}
