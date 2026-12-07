import type { Db } from "db";
import { agentChildEgressGrants, eq } from "db";

export interface ChildEgressGrantsRepository {
  isGranted(agentId: string): Promise<boolean>;
  set(agentId: string, on: boolean, decidedBy: string): Promise<void>;
}

export function createChildEgressGrantsRepository(
  db: Db,
): ChildEgressGrantsRepository {
  return {
    async isGranted(agentId) {
      const [row] = await db
        .select({ agentId: agentChildEgressGrants.agentId })
        .from(agentChildEgressGrants)
        .where(eq(agentChildEgressGrants.agentId, agentId))
        .limit(1);
      return row !== undefined;
    },

    async set(agentId, on, decidedBy) {
      if (!on) {
        await db
          .delete(agentChildEgressGrants)
          .where(eq(agentChildEgressGrants.agentId, agentId));
        return;
      }
      await db
        .insert(agentChildEgressGrants)
        .values({ agentId, grantedBy: decidedBy })
        .onConflictDoNothing();
    },
  };
}
