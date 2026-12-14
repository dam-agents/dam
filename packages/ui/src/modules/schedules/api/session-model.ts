import { skipToken, useQuery } from "@tanstack/react-query";

import { trpc } from "../../../trpc.js";

export function useScheduleDefault(
  agentId: string | null,
  harness: string | null,
) {
  return useQuery({
    ...trpc.harnessConfig.defaultFor.queryOptions(
      agentId
        ? { agentId, kind: "scheduled", ...(harness ? { harness } : {}) }
        : skipToken,
    ),
    staleTime: 60_000,
    retry: false,
  });
}
