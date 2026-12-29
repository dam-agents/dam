import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import { trpc } from "../../../trpc.js";
import { useFeatures } from "../../features/api/queries.js";

export function useEnvironmentsEnabled(): boolean {
  return useFeatures().data?.apps ?? false;
}

// UNIT_BOUNDARY_DESCRIPTION: an agent's Environments, for the surfaces that only need to know whether it has any: every create and delete touches the Environment's Agent and raises an agents hint, so the count needs no poll.
export function useEnvironments(owningAgentId: string | null) {
  return useQuery({
    ...trpc.apps.list.queryOptions(
      owningAgentId ? { owningAgentId } : skipToken,
    ),
    staleTime: 5000,
    meta: { errorToast: "Couldn't refresh Apps" },
  });
}

// UNIT_BOUNDARY_DESCRIPTION: every Environment of the signed-in owner, across their agents, polled while the Artifacts list shows them, because the agent's own `dam app update` changes only the row and raises no hint.
export function useAllEnvironments(enabled: boolean) {
  return useQuery({
    ...trpc.apps.listAll.queryOptions(enabled ? undefined : skipToken),
    staleTime: 5000,
    refetchInterval: 15_000,
    meta: { errorToast: "Couldn't refresh Apps" },
  });
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The owner's Environments as a list that shows
 * them reads them: loading while the feature flags or an enabled query are
 * pending, failed only when a failure left no list to show, and empty with
 * the feature off, so a list never says "nothing" before it knows. A list
 * fails on it only when it has nothing else to show, so loaded artifacts stay
 * usable while the next poll retries.
 */
export function useListedEnvironments(open: boolean) {
  const features = useFeatures();
  const enabled = features.data?.apps ?? false;
  const query = useAllEnvironments(open && enabled);
  return {
    data: enabled ? (query.data ?? []) : [],
    loading: open && (features.isPending || (enabled && query.isPending)),
    failed: enabled && query.isError && query.data === undefined,
    refetch: () => void query.refetch(),
  };
}

export function useAgentEnvironmentMembers(owningAgentId: string | null) {
  return useQuery({
    ...trpc.apps.agentMembers.queryOptions(
      owningAgentId ? { owningAgentId } : skipToken,
    ),
    meta: { errorToast: "Couldn't load the agent's App members" },
  });
}

// UNIT_BOUNDARY_DESCRIPTION: looks up the Agent an id names before a person adds it to a list, so the row shows whose it is and an id that names no Agent is never added.
export function useLookupAgent() {
  const queryClient = useQueryClient();
  return useCallback(
    (agentId: string) =>
      queryClient.fetchQuery(trpc.apps.lookupAgent.queryOptions({ agentId })),
    [queryClient],
  );
}

// UNIT_BOUNDARY_DESCRIPTION: asks the platform whether a link names a page of an App that an Agent shows in its browser panel alone, and gets the address to open there, or null. The answer is never kept: every link is checked when it arrives.
export function usePanelTarget() {
  const queryClient = useQueryClient();
  return useCallback(
    (owningAgentId: string, address: string) =>
      queryClient.fetchQuery({
        ...trpc.apps.panelTarget.queryOptions({ owningAgentId, address }),
        staleTime: 0,
      }),
    [queryClient],
  );
}
