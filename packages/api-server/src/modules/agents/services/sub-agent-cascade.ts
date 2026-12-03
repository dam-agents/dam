import type { AgentsService } from "api-server-api";

export const SUB_AGENT_CASCADE_ACTOR = {
  actor: "system:sub-agent-cascade",
  actorKind: "system",
} as const;

/**
 * UNIT_BOUNDARY_DESCRIPTION: what a deleted Agent leaves of the sub-agents it
 * created with its own key: each is deleted through its owner's Agents
 * service, as the platform, so the security log names no person, and its own
 * sub-agents go with it the same way. One whose Agent is already gone leaves
 * only its inheritance record, which is dropped. One that fails to go does not
 * keep the others: the failure is thrown after the rest, and its record stays
 * for the orphan sweep to try again. A sub-agent the tools launched is not
 * one of them: the Driver Cascade removes it.
 */
export function createSubAgentCascade(deps: {
  subAgentsCreatedBy: (parentAgentId: string) => Promise<string[]>;
  forget: (agentId: string) => Promise<void>;
  ownerOf: (agentId: string) => Promise<string | null>;
  agentsFor: (
    owner: string,
    as: typeof SUB_AGENT_CASCADE_ACTOR,
  ) => Pick<AgentsService, "delete">;
}): (parentAgentId: string) => Promise<void> {
  return async (parentAgentId) => {
    const failed: string[] = [];
    for (const subAgent of await deps.subAgentsCreatedBy(parentAgentId)) {
      try {
        const owner = await deps.ownerOf(subAgent);
        if (owner === null) await deps.forget(subAgent);
        else
          await deps.agentsFor(owner, SUB_AGENT_CASCADE_ACTOR).delete(subAgent);
      } catch (err) {
        failed.push(
          `${subAgent}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    if (failed.length > 0)
      throw new Error(
        `sub-agents of ${parentAgentId} not deleted: ${failed.join("; ")}`,
      );
  };
}
