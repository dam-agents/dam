import type { FeatureFlags } from "api-server-api";

import { api } from "../../../api.js";
import { queryClient } from "../../../query-client.js";
import { trpc } from "../../../trpc.js";
import type { ConversationServer } from "../lib/page-conversation-host.js";

export function artifactConversationServer(
  artifactId: string,
  version: number | undefined,
): ConversationServer {
  return {
    open: (conversation) =>
      api.artifactLibrary.openConversation.mutate({
        artifactId,
        conversation,
        ...(version !== undefined && { version }),
      }),
    list: () =>
      api.artifactLibrary.listConversations.query({
        artifactId,
        ...(version !== undefined && { version }),
      }),
  };
}

export function readFeatureFlags(): Promise<FeatureFlags> {
  return queryClient.ensureQueryData(trpc.features.flags.queryOptions());
}
