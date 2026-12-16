import { skipToken, useQuery } from "@tanstack/react-query";

import { trpc } from "../../../trpc.js";
import { useAgent } from "../../agents/api/queries.js";
import { holds } from "../../agents/lib/agent-permissions.js";

const OWNER_APPROVALS_POLL_MS = 30_000;

export function useApprovalsForOwner() {
  return useQuery({
    ...trpc.approvals.listForOwner.queryOptions(),
    refetchInterval: OWNER_APPROVALS_POLL_MS,
    meta: { errorToast: "Couldn't load approvals" },
  });
}

/* UNIT_BOUNDARY_DESCRIPTION: the approvals of one Agent, asked only by a viewer who may answer them. An editor of a shared Agent holds no approvals permission, so the list is not asked for and no error is shown for it. */
export function useApprovalsForAgent(agentId: string | null) {
  const agent = useAgent(agentId);
  const answers = agent !== null && holds(agent.access, "approvals:manage");
  return useQuery({
    ...trpc.approvals.listForInstance.queryOptions(
      agentId && answers ? { agentId } : skipToken,
    ),
    meta: { errorToast: "Couldn't load agent approvals" },
  });
}
