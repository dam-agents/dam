import type { InfraAgent } from "../infrastructure/agent-mappers.js";

// UNIT_BOUNDARY_DESCRIPTION: clears the idle override of every regular Agent, so each sleeps on the install's idle timeout. It reads and writes through the agents repository, so it serves both the custom resources and the control tables, and it runs on a schedule so an override restored by an older client, an absorb or a rollback is cleared again. An Environment keeps its own: the api-server sets it itself.
export function createIdleOverrideSweep(deps: {
  listAgents: () => Promise<InfraAgent[]>;
  clear: (agentId: string) => Promise<unknown>;
}): () => Promise<number> {
  return async () => {
    const carrying = (await deps.listAgents()).filter(
      (agent) =>
        agent.spec.hibernationTimeout !== undefined &&
        agent.spec.hibernationTimeout !== null &&
        !agent.spec.environmentOf,
    );
    for (const agent of carrying) await deps.clear(agent.id);
    return carrying.length;
  };
}
