import { useCallback } from "react";

import { emitToast } from "../../../lib/toast.js";
import { useWakeAgentMutation } from "../api/mutations.js";
import { findAgent, useAgents } from "../api/queries.js";
import { useRestartingAction } from "./use-restarting-action.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: starts an Agent on request. A disabled Agent is
 * never started, so every Start button that reaches it says how to bring it
 * back instead of asking the server for a wake it refuses.
 */
export function useWakeAgent() {
  const { mutateAsync, isPending } = useWakeAgentMutation();
  const { data } = useAgents();
  const restartingWake = useRestartingAction(mutateAsync);
  const wake = useCallback(
    (id: string) => {
      const agent = findAgent(data, id);
      if (agent?.disabled) {
        emitToast({
          kind: "info",
          message: `${agent.name} is disabled. Enable it to start it.`,
        });
        return;
      }
      restartingWake(id);
    },
    [data, restartingWake],
  );

  return { wake, isPending };
}
