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

// UNIT_BOUNDARY_DESCRIPTION: the install's hosts inside the organization, which a Restricted Agent reaches without asking; read only where such an agent's network is shown, or where held content of an Agent is shown, whose links to these hosts open without a question.
export function useInsideHosts(enabled: boolean) {
  return useQuery(
    trpc.egressRules.insideHosts.queryOptions(enabled ? undefined : skipToken),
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

export function useWebSearchState(agentId: string | null) {
  return useQuery({
    ...trpc.webSearch.state.queryOptions(agentId ? { agentId } : skipToken),
    meta: { errorToast: "Couldn't load the web search settings" },
  });
}
