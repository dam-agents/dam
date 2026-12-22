import type { Db } from "db";
import { agentParents, connectionGrants, eq, inArray, lt, or, sql } from "db";

/* UNIT_BOUNDARY_DESCRIPTION: what recording a sub-agent's parent answered: recorded; refused because the parent is itself a sub-agent (or the new Agent already is a parent), which the table's own guard decides; or refused because the parent already holds as many sub-agents as the limit. */
export type ParentRecorded = "recorded" | "nested" | "tooMany";

export interface AgentParentsRepository {
  parentOf(agentId: string): Promise<string | null>;
  parentsOf(agentIds: readonly string[]): Promise<Map<string, string>>;
  subAgentsOf(parentAgentId: string): Promise<string[]>;
  /* UNIT_BOUNDARY_DESCRIPTION: records that an Agent about to be made is a sub-agent of `parentAgentId`, unless the parent then held `limit` sub-agents or more. One transaction, serialised per table by the guard's own lock, counts and writes, so two creates at once cannot both pass the limit. */
  record(
    agentId: string,
    parentAgentId: string,
    limit: number,
  ): Promise<ParentRecorded>;
  /* UNIT_BOUNDARY_DESCRIPTION: forgets a deleted Agent: its own row, when it was a sub-agent, and the rows of any sub-agent that named it. */
  forget(agentId: string): Promise<void>;
  /* UNIT_BOUNDARY_DESCRIPTION: every Agent a row names, as sub-agent or as parent, for the sweep that cleans up after Agents that are gone. A row written in the last minutes is left out: its sub-agent is still being made and does not exist yet. */
  namedAgentIds(): Promise<string[]>;
}

/* UNIT_BOUNDARY_DESCRIPTION: how long a row may name a sub-agent that does not exist yet before the sweep reads it as left behind. A create writes its Agent within seconds of its row. */
const BEING_MADE_MS = 15 * 60_000;

const GUARD = "agent_parents_one_level";

/* UNIT_BOUNDARY_DESCRIPTION: whether a failed write was the table's guard refusing a second level, read from the constraint name the guard raises with, on the error or any cause under it. */
function refusedAsNested(err: unknown): boolean {
  let cur: unknown = err;
  for (let depth = 0; depth < 5 && cur && typeof cur === "object"; depth++) {
    const obj = cur as { constraint_name?: unknown; cause?: unknown };
    if (obj.constraint_name === GUARD) return true;
    cur = obj.cause;
  }
  return false;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The stored parent of every sub-agent,
 * the one relationship the role `parentAgent` comes from. Rows are written
 * once, before the sub-agent exists, and only deleted with an Agent; the
 * table refuses an update, a second parent, and a second level by itself.
 */
export function createAgentParentsRepository(db: Db): AgentParentsRepository {
  return {
    async parentOf(agentId) {
      const [row] = await db
        .select({ parent: agentParents.parentAgentId })
        .from(agentParents)
        .where(eq(agentParents.agentId, agentId));
      return row?.parent ?? null;
    },

    async parentsOf(agentIds) {
      if (agentIds.length === 0) return new Map();
      const rows = await db
        .select({
          agentId: agentParents.agentId,
          parent: agentParents.parentAgentId,
        })
        .from(agentParents)
        .where(inArray(agentParents.agentId, [...agentIds]));
      return new Map(rows.map((r) => [r.agentId, r.parent]));
    },

    async subAgentsOf(parentAgentId) {
      const rows = await db
        .select({ agentId: agentParents.agentId })
        .from(agentParents)
        .where(eq(agentParents.parentAgentId, parentAgentId));
      return rows.map((r) => r.agentId);
    },

    async record(agentId, parentAgentId, limit) {
      try {
        return await db.transaction(async (tx) => {
          await tx.execute(
            sql`SELECT pg_advisory_xact_lock(hashtext('agent_parents'))`,
          );
          const [held] = await tx
            .select({ n: sql<number>`count(*)::int` })
            .from(agentParents)
            .where(eq(agentParents.parentAgentId, parentAgentId));
          if ((held?.n ?? 0) >= limit) return "tooMany" as const;
          /* UNIT_BOUNDARY_DESCRIPTION: a grant is written as held through the parent only when this row is already there. So an Agent that holds a Connection never becomes a sub-agent: its grants would stay its own. */
          const [grant] = await tx
            .select({ connectionId: connectionGrants.connectionId })
            .from(connectionGrants)
            .where(eq(connectionGrants.agentId, agentId))
            .limit(1);
          if (grant !== undefined)
            throw new Error(
              `${agentId} already holds a connection, so it cannot become a sub-agent`,
            );
          await tx.insert(agentParents).values({ agentId, parentAgentId });
          return "recorded" as const;
        });
      } catch (err) {
        if (refusedAsNested(err)) return "nested";
        throw err;
      }
    },

    async namedAgentIds() {
      const rows = await db
        .select({
          agentId: agentParents.agentId,
          parent: agentParents.parentAgentId,
        })
        .from(agentParents)
        .where(
          lt(agentParents.createdAt, new Date(Date.now() - BEING_MADE_MS)),
        );
      return [...new Set(rows.flatMap((r) => [r.agentId, r.parent]))];
    },

    async forget(agentId) {
      await db
        .delete(agentParents)
        .where(
          or(
            eq(agentParents.agentId, agentId),
            eq(agentParents.parentAgentId, agentId),
          ),
        );
    },
  };
}
