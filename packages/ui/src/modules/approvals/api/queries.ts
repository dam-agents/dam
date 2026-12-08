import { skipToken, useQuery } from "@tanstack/react-query";

import { trpc } from "../../../trpc.js";

const OWNER_APPROVALS_POLL_MS = 30_000;

export function useApprovalsForOwner() {
  return useQuery({
    ...trpc.approvals.listForOwner.queryOptions(),
    refetchInterval: OWNER_APPROVALS_POLL_MS,
    meta: { errorToast: "Couldn't load approvals" },
  });
}

export function useApprovalsForAgent(agentId: string | null) {
  return useQuery({
    ...trpc.approvals.listForInstance.queryOptions(
      agentId ? { agentId } : skipToken,
    ),
    meta: { errorToast: "Couldn't load agent approvals" },
  });
}
