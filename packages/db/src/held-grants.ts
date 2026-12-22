import { and, eq, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { alias, type AnyPgColumn } from "drizzle-orm/pg-core";
import type { Db, DbTx } from "./client.js";
import { connectionGrants } from "./schema.js";

/* UNIT_BOUNDARY_DESCRIPTION: every grant with the terms it is read with: its scope, derived credential, tool access and channel limit. A grant held as the parent holds it stores none of them, so each is the parent's grant's of the same Connection, read in the same statement. A grant whose parent's grant is not there, or is itself held through a parent, is left out, so it reaches nothing. This is the only read of those four columns: an empty value there means no limit, so reading the table itself would give a sub-agent more than its parent. */
export function heldGrants(db: Db | DbTx) {
  const parent = alias(connectionGrants, "parent_grant");
  const own = isNull(connectionGrants.parentAgentId);
  const term = <T>(ownTerm: AnyPgColumn, parentTerm: AnyPgColumn) =>
    sql`CASE WHEN ${own} THEN ${ownTerm} ELSE ${parentTerm} END`.mapWith(
      ownTerm,
    ) as SQL<T>;
  return db
    .select({
      connectionId: connectionGrants.connectionId,
      agentId: connectionGrants.agentId,
      grantedAt: connectionGrants.grantedAt,
      preferred: connectionGrants.preferred,
      scope: term<unknown>(connectionGrants.scope, parent.scope).as(
        "held_scope",
      ),
      derivedKey: term<string | null>(
        connectionGrants.derivedKey,
        parent.derivedKey,
      ).as("held_derived_key"),
      toolAccess: term<unknown>(
        connectionGrants.toolAccess,
        parent.toolAccess,
      ).as("held_tool_access"),
      channelLimit: term<unknown>(
        connectionGrants.channelLimit,
        parent.channelLimit,
      ).as("held_channel_limit"),
    })
    .from(connectionGrants)
    .leftJoin(
      parent,
      and(
        eq(parent.connectionId, connectionGrants.connectionId),
        eq(parent.agentId, connectionGrants.parentAgentId),
        isNull(parent.parentAgentId),
      ),
    )
    .where(or(own, isNotNull(parent.agentId)))
    .as("held_grants");
}
