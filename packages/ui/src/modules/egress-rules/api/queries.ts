import { skipToken, useQuery } from "@tanstack/react-query";

import { queryClient } from "../../../query-client.js";
import { trpc } from "../../../trpc.js";

const RULES_ERROR_TOAST = "Couldn't load egress rules";

export function useEgressRulesForAgent(agentId: string | null) {
  return useQuery({
    ...trpc.egressRules.listForAgent.queryOptions(
      agentId ? { agentId } : skipToken,
    ),
    meta: { errorToast: RULES_ERROR_TOAST },
  });
}

export function fetchEgressRulesForAgent(agentId: string) {
  return queryClient.query({
    ...trpc.egressRules.listForAgent.queryOptions({ agentId }),
    staleTime: 0,
    retry: false,
    meta: { errorToast: RULES_ERROR_TOAST },
  });
}

export function useCurrentPreset(agentId: string | null) {
  return useQuery(
    trpc.egressRules.currentPreset.queryOptions(
      agentId ? { agentId } : skipToken,
    ),
  );
}

// UNIT_BOUNDARY_DESCRIPTION: whether the agent carries the platform's Environments rule, or its owner removed it, which offers it back.
export function usePlatformRule(agentId: string | null) {
  return useQuery(
    trpc.egressRules.platformRule.queryOptions(
      agentId ? { agentId } : skipToken,
    ),
  );
}

// UNIT_BOUNDARY_DESCRIPTION: whether the agent's sub-agents and Environments may have network access of their own, wider than its own rules, or the toggle is not offered.
export function useChildEgress(agentId: string | null) {
  return useQuery(
    trpc.egressRules.childEgress.queryOptions(
      agentId ? { agentId } : skipToken,
    ),
  );
}

export function useWebSearchState(agentId: string | null) {
  return useQuery({
    ...trpc.webSearch.state.queryOptions(agentId ? { agentId } : skipToken),
    meta: { errorToast: "Couldn't load the web search settings" },
  });
}
