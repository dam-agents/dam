import { useQuery } from "@tanstack/react-query";

import { trpc } from "../../../trpc.js";

const SPLITTING_REFETCH_MS = 5_000;

/* UNIT_BOUNDARY_DESCRIPTION: an Agent's policy and the rules split from it. While the latest save is being split the query reads again every few seconds, so the rules show once Sentry writes them. */
export function useAgentPolicy(agentId: string, enabled = true) {
  return useQuery({
    ...trpc.agentPolicy.get.queryOptions({ agentId }),
    enabled,
    refetchInterval: (query) => {
      const policy = query.state.data;
      return policy &&
        policy.version > 0 &&
        policy.rulesVersion !== policy.version
        ? SPLITTING_REFETCH_MS
        : false;
    },
    meta: { errorToast: "Couldn't load this agent's policy" },
  });
}
