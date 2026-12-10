import { agents as agentsTable, and, eq, type Db } from "db";
import type { SubPseudonymizer } from "../../../core/sub-pseudonymizer.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: copies an Agent's own tool approval onto a new
 * sub-agent of the same owner, so the sub-agent's model asks before the
 * tools its parent's asks before. The new Agent's row may not exist yet,
 * since the agent-created saga can write it later, so the copy inserts it.
 * Only an Agent of this owner is read and written; a value that was there
 * and could not be written fails the copy, so the create that asked for it
 * fails instead of leaving a sub-agent that asks less than its parent.
 */
export function createToolApprovalCopier(
  db: Db,
  pseudo: SubPseudonymizer,
  owner: string,
): (fromAgentId: string, toAgentId: string) => Promise<void> {
  return async (fromAgentId, toAgentId) => {
    const ownerSub = pseudo.hashSub(owner);
    const [from] = await db
      .select({ toolApproval: agentsTable.toolApproval })
      .from(agentsTable)
      .where(
        and(
          eq(agentsTable.id, fromAgentId),
          eq(agentsTable.ownerSub, ownerSub),
        ),
      );
    const toolApproval = from?.toolApproval ?? null;
    if (toolApproval === null) return;
    const written = await db
      .insert(agentsTable)
      .values({ id: toAgentId, ownerSub, toolApproval })
      .onConflictDoUpdate({
        target: agentsTable.id,
        set: { toolApproval },
        setWhere: eq(agentsTable.ownerSub, ownerSub),
      })
      .returning({ id: agentsTable.id });
    if (written.length === 0)
      throw new Error(
        `the tool approval of ${fromAgentId} could not be copied to ${toAgentId}`,
      );
  };
}
