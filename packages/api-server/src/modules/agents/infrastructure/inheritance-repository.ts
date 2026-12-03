import type { Db } from "db";
import { agentInheritance, and, eq, inArray, ne } from "db";
import type { ChildInheritance } from "api-server-api";

export interface InheritanceRepository {
  record(agentId: string, inheritance: ChildInheritance): Promise<void>;
  subAgentsCreatedBy(parentAgentId: string): Promise<string[]>;
  listSubAgentCreatorIds(): Promise<string[]>;
  creatorOf(agentId: string): Promise<string | null>;
  childrenMirroringConnections(parentAgentId: string): Promise<string[]>;
  childrenTakingConnections(parentAgentId: string): Promise<string[]>;
  connectionsParentOf(agentId: string): Promise<string | null>;
  get(agentId: string): Promise<{
    parentAgentId: string;
    egressFrom: ChildInheritance["egressFrom"];
  } | null>;
  deleteForAgent(agentId: string): Promise<void>;
  listAgentIds(): Promise<string[]>;
  listOwnEgressAgentIds(): Promise<string[]>;
}

export function createInheritanceRepository(db: Db): InheritanceRepository {
  return {
    async record(agentId, inheritance) {
      await db
        .insert(agentInheritance)
        .values({
          agentId,
          parentAgentId: inheritance.parentAgentId,
          connectionsFrom: inheritance.connectionsFrom,
          egressFrom: inheritance.egressFrom,
          createdWithKey: inheritance.createdWithKey === true,
        })
        .onConflictDoNothing();
    },

    async subAgentsCreatedBy(parentAgentId) {
      const rows = await db
        .select({ agentId: agentInheritance.agentId })
        .from(agentInheritance)
        .where(
          and(
            eq(agentInheritance.parentAgentId, parentAgentId),
            eq(agentInheritance.createdWithKey, true),
          ),
        );
      return rows.map((r) => r.agentId);
    },

    async listSubAgentCreatorIds() {
      const rows = await db
        .selectDistinct({ agentId: agentInheritance.parentAgentId })
        .from(agentInheritance)
        .where(eq(agentInheritance.createdWithKey, true));
      return rows.map((r) => r.agentId);
    },

    async creatorOf(agentId) {
      const [row] = await db
        .select({ parentAgentId: agentInheritance.parentAgentId })
        .from(agentInheritance)
        .where(
          and(
            eq(agentInheritance.agentId, agentId),
            eq(agentInheritance.createdWithKey, true),
          ),
        )
        .limit(1);
      return row?.parentAgentId ?? null;
    },

    async childrenMirroringConnections(parentAgentId) {
      const rows = await db
        .select({ agentId: agentInheritance.agentId })
        .from(agentInheritance)
        .where(
          and(
            eq(agentInheritance.parentAgentId, parentAgentId),
            eq(agentInheritance.connectionsFrom, "parent"),
          ),
        );
      return rows.map((r) => r.agentId);
    },

    async childrenTakingConnections(parentAgentId) {
      const rows = await db
        .select({ agentId: agentInheritance.agentId })
        .from(agentInheritance)
        .where(
          and(
            eq(agentInheritance.parentAgentId, parentAgentId),
            inArray(agentInheritance.connectionsFrom, ["parent", "subset"]),
          ),
        );
      return rows.map((r) => r.agentId);
    },

    async connectionsParentOf(agentId) {
      const [row] = await db
        .select({ parentAgentId: agentInheritance.parentAgentId })
        .from(agentInheritance)
        .where(
          and(
            eq(agentInheritance.agentId, agentId),
            inArray(agentInheritance.connectionsFrom, ["parent", "subset"]),
          ),
        )
        .limit(1);
      return row?.parentAgentId ?? null;
    },

    async get(agentId) {
      const [row] = await db
        .select({
          parentAgentId: agentInheritance.parentAgentId,
          egressFrom: agentInheritance.egressFrom,
        })
        .from(agentInheritance)
        .where(eq(agentInheritance.agentId, agentId))
        .limit(1);
      return row
        ? {
            parentAgentId: row.parentAgentId,
            egressFrom: row.egressFrom as ChildInheritance["egressFrom"],
          }
        : null;
    },

    async deleteForAgent(agentId) {
      await db
        .delete(agentInheritance)
        .where(eq(agentInheritance.agentId, agentId));
    },

    async listOwnEgressAgentIds() {
      const rows = await db
        .select({ agentId: agentInheritance.agentId })
        .from(agentInheritance)
        .where(ne(agentInheritance.egressFrom, "parent"));
      return rows.map((r) => r.agentId);
    },

    async listAgentIds() {
      const rows = await db
        .select({ agentId: agentInheritance.agentId })
        .from(agentInheritance);
      return rows.map((r) => r.agentId);
    },
  };
}
