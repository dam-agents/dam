import { fileContentNoticeSchema } from "agent-runtime-api";

import {
  useAgentLiveUpdates,
  useAgentWatch,
} from "../../agents/hooks/use-agent-watch.js";
import { fileKeys } from "../api/keys.js";

export function useFileWatch(agentId: string | null, path: string | null) {
  const live = useAgentLiveUpdates(agentId);

  useAgentWatch({
    agentId,
    enabled: Boolean(agentId && path && live),
    inputKey: path ?? "",
    subscribe: (trpc, onData, onError) =>
      trpc.files.watchFile.subscribe({ path: path! }, { onData, onError }),
    notice: fileContentNoticeSchema.refine((notice) => notice.path === path),
    invalidate: (queryClient, id) => {
      if (!path) return;
      void queryClient.invalidateQueries({
        queryKey: fileKeys.content(id, path),
      });
    },
  });
}
