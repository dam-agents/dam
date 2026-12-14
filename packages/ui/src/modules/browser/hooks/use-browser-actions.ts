import { emitToast } from "@/lib/toast";

import { useStore } from "../../../store.js";
import { agentTrpc } from "../../agents/agent-trpc.js";
import { CLEAR_DATA_CONFIRM } from "../lib/clear-data.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: the two controls of an Agent's browser that need
 * no open panel — restart it, and clear its data after a confirm, which drops
 * every sign-in, cookie and site's data. Each is the panel's own call to the
 * Agent's runtime, and says in a toast how it went.
 */
export function useBrowserActions(agentId: string) {
  const showConfirm = useStore((s) => s.showConfirm);

  const report = (done: string) => (e: unknown) =>
    e === undefined
      ? emitToast({ kind: "success", message: done })
      : emitToast({
          kind: "error",
          message:
            e instanceof Error ? e.message : "The browser did not answer",
        });

  const clearData = async () => {
    const ok = await showConfirm(
      CLEAR_DATA_CONFIRM.message,
      CLEAR_DATA_CONFIRM.title,
      CLEAR_DATA_CONFIRM.options,
    );
    if (!ok) return;
    agentTrpc(agentId)
      .browser.clearData.mutate()
      .then(() => report("Browser data cleared")(undefined), report(""));
  };

  const restart = () =>
    agentTrpc(agentId)
      .browser.restart.mutate()
      .then(() => report("Browser restarted")(undefined), report(""));

  return { clearData, restart };
}
