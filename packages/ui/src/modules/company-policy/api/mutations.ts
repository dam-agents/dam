import { useMutation } from "@tanstack/react-query";

import { trpc } from "../../../trpc.js";

export function useSaveCompanyPolicy() {
  return useMutation({
    ...trpc.companyPolicy.save.mutationOptions(),
    meta: {
      invalidates: [trpc.companyPolicy.get.queryKey()],
      errorToast: "Couldn't save the company security policy",
    },
  });
}
