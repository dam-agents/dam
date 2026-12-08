import { useQuery } from "@tanstack/react-query";

import { trpc } from "../../../trpc.js";

/* UNIT_BOUNDARY_DESCRIPTION: the rules of an Agent's own policy that decide its calls on one of its Connections, for its tool access, read-only. */
export function useAgentPolicyRulesForConnection(
  agentId: string,
  connectionId: string,
) {
  return useQuery({
    ...trpc.agentPolicy.forConnection.queryOptions({ agentId, connectionId }),
    meta: { errorToast: "Couldn't load this agent's policy rules" },
  });
}
