import { useMutation } from "@tanstack/react-query";

import { trpc } from "../../../trpc.js";
import { agentsKeys } from "../../agents/api/queries.js";

export function useSetSentry() {
  return useMutation({
    ...trpc.agents.setSentry.mutationOptions(),
    meta: {
      invalidates: [agentsKeys.listWithChannels()],
      errorToast: "Couldn't change Sentry",
    },
  });
}
