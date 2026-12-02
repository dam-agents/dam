import type { InvocationsRepository } from "../infrastructure/invocations-repository.js";

const MAX_CHAIN_DEPTH = 16;

export interface DriverResolution {
  resolveRoot(agentId: string): Promise<string | null>;
}

/* UNIT_BOUNDARY_DESCRIPTION: the root of an Agent's launch chain: the Agent whose network rules decide a child's requests and whose spend its model calls count for. A link of the chain is the Driver of the Agent's Invocation, or, for a sub-agent an Agent created with its own key, which has no Invocation, that creator. An Agent with neither is the root; a chain longer than the depth limit resolves to nothing. */
export function createDriverResolution(deps: {
  repo: Pick<InvocationsRepository, "get">;
  creatorOf?: (agentId: string) => Promise<string | null>;
}): DriverResolution {
  return {
    async resolveRoot(agentId) {
      let current = agentId;
      for (let depth = 0; depth < MAX_CHAIN_DEPTH; depth++) {
        const launcher =
          (await deps.repo.get(current))?.driverAgentId ??
          (await deps.creatorOf?.(current)) ??
          null;
        if (launcher === null) return current;
        current = launcher;
      }
      return null;
    },
  };
}
