import { useQuery } from "@tanstack/react-query";

import { trpc } from "../../../trpc.js";

const SPLITTING_REFETCH_MS = 5_000;

/* UNIT_BOUNDARY_DESCRIPTION: the company security policy and the rules split from it. While the latest save is being split the query reads again every few seconds, so the rules show once they are written. */
export function useCompanyPolicy(enabled = true) {
  return useQuery({
    ...trpc.companyPolicy.get.queryOptions(),
    enabled,
    refetchInterval: (query) => {
      const policy = query.state.data;
      return policy &&
        policy.version > 0 &&
        policy.rulesVersion !== policy.version
        ? SPLITTING_REFETCH_MS
        : false;
    },
    meta: { errorToast: "Couldn't load the company security policy" },
  });
}
