import { useMutation } from "@tanstack/react-query";

import { queryClient } from "../../../query-client.js";
import { trpc } from "../../../trpc.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: records that the person closed or finished the
 * welcome. The cached record learns it at once, so nothing in this page load
 * reads the welcome as unseen. A failed write shows no toast: the welcome is
 * closed for this page load all the same, and the next landing opens it again.
 */
export function useMarkWelcomed() {
  return useMutation({
    ...trpc.assistants.markWelcomed.mutationOptions(),
    meta: { suppressErrorToast: true },
    onMutate: () =>
      void queryClient.setQueryData(trpc.assistants.state.queryKey(), (prev) =>
        prev && !prev.welcomed ? { ...prev, welcomed: true } : prev,
      ),
  });
}
