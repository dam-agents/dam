import { TRPCClientError } from "@trpc/client";
import { browserInUseSchema } from "agent-runtime-api";
import { useEffect, useState } from "react";

import { watchWithRetry } from "../../../lib/watch-retry.js";
import { agentTrpc } from "../../agents/agent-trpc.js";
import { useAgentLiveUpdates } from "../../agents/hooks/use-agent-watch.js";

const codeOf = (error: unknown) =>
  error instanceof TRPCClientError
    ? (error.data as { code?: string } | undefined)?.code
    : undefined;

/**
 * UNIT_BOUNDARY_DESCRIPTION: whether the agent menu lists the Agent's browser:
 * while its runtime reports a page open in it, from any chat. Until the first
 * answer it is not listed, so the item never shows and then goes; the last
 * answer for the same Agent stands while the report reconnects, so it does not
 * blink. While the Agent cannot be reached, as when it sleeps and its
 * browser with it, nothing is listed. A runtime too old to report it answers NOT_FOUND and keeps the item
 * listed, as before the report existed; one that refuses the browser leaves it
 * out. Neither is asked again.
 */
export function useBrowserInUse(agentId: string | null, enabled: boolean) {
  const live = useAgentLiveUpdates(agentId);
  const [answer, setAnswer] = useState<{
    agentId: string;
    listed: boolean;
  } | null>(null);

  useEffect(() => {
    if (!agentId || !enabled || !live) return;
    return watchWithRetry((onError) =>
      agentTrpc(agentId).browser.inUse.subscribe(undefined, {
        onData: (data) => {
          const parsed = browserInUseSchema.safeParse(data);
          if (parsed.success)
            setAnswer({ agentId, listed: parsed.data.pageOpen });
        },
        onError: (error) => {
          const code = codeOf(error);
          if (code === "NOT_FOUND") setAnswer({ agentId, listed: true });
          else if (code === "FORBIDDEN" || code === "PRECONDITION_FAILED")
            setAnswer({ agentId, listed: false });
          else onError(error);
        },
      }),
    );
  }, [agentId, enabled, live]);

  return live && enabled && answer?.agentId === agentId && answer.listed;
}
