import { useMutation } from "@tanstack/react-query";

import { api } from "../../../api.js";
import { queryClient } from "../../../query-client.js";
import { trpc } from "../../../trpc.js";

function refetchCeilings() {
  void queryClient.invalidateQueries({
    queryKey: trpc.spend.ceilings.list.queryKey(),
  });
}

export function useSetSpendCeiling({ inlineErrors = false } = {}) {
  const invalidates = [
    trpc.spend.ceilings.list.queryKey(),
    trpc.spend.status.queryKey(),
    trpc.spend.stopped.queryKey(),
  ];
  return useMutation({
    ...trpc.spend.ceilings.set.mutationOptions({
      onSettled: (_data, error) => {
        if (error) refetchCeilings();
      },
    }),
    meta: inlineErrors
      ? { invalidates, suppressErrorToast: true }
      : { invalidates, errorToast: "Couldn't remove the spend ceiling" },
  });
}

export function useSetSpendLimit() {
  return useMutation({
    ...trpc.spend.setLimit.mutationOptions(),
    meta: {
      invalidates: [
        trpc.spend.status.queryKey(),
        trpc.spend.stopped.queryKey(),
      ],
      errorToast: "Couldn't save the spend limit",
    },
  });
}

export function useStartCostReview() {
  return useMutation({
    mutationFn: (agentId: string) => api.costReviews.start.mutate({ agentId }),
    meta: {
      invalidates: [trpc.attention.listForOwner.queryKey()],
      errorToast: "Couldn't start the cost review",
    },
  });
}

export function useDismissCostReviews() {
  return useMutation({
    mutationFn: (agentIds: readonly string[]) =>
      api.costReviews.dismiss.mutate({ agentIds: [...agentIds] }),
    meta: {
      invalidates: [trpc.attention.listForOwner.queryKey()],
      errorToast: "Couldn't dismiss the cost review offer",
    },
  });
}
