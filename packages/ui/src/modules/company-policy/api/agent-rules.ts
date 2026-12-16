import { useQuery } from "@tanstack/react-query";

import { trpc } from "../../../trpc.js";

/* UNIT_BOUNDARY_DESCRIPTION: the company rules that decide one Agent's calls on one of its Connections, for its tool access, read-only. */
export function useCompanyRulesForAgent(agentId: string, connectionId: string) {
  return useQuery({
    ...trpc.companyPolicy.forAgent.queryOptions({ agentId, connectionId }),
    meta: { errorToast: "Couldn't load the company security policy's rules" },
  });
}
