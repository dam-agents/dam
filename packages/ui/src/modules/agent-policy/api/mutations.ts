import { useMutation } from "@tanstack/react-query";

import { trpc } from "../../../trpc.js";

export function useSaveAgentPolicy(agentId: string) {
  return useMutation({
    ...trpc.agentPolicy.save.mutationOptions(),
    meta: {
      invalidates: [trpc.agentPolicy.get.queryKey({ agentId })],
      errorToast: "Couldn't save this agent's policy",
    },
  });
}
