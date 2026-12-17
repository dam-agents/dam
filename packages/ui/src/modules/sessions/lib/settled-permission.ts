import { useStore } from "../../../store.js";
import type { AcpUpdate } from "../../acp/types.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The tool call whose permission request a frame
 * ends: one that runs, fails or is cancelled, wherever it was answered, in
 * this chat, in another tab, from Home or from Slack. The tool call's next
 * status is the only sign this browser gets of an answer given elsewhere.
 * Null for any other frame.
 */
export function settledToolCallOf(update: AcpUpdate): string | null {
  if (
    update.sessionUpdate !== "tool_call" &&
    update.sessionUpdate !== "tool_call_update"
  )
    return null;
  const { status, toolCallId } = update;
  if (!status || status === "pending" || !toolCallId) return null;
  return toolCallId;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The pending permission request a frame ends
 * leaves the ones the browser shows, for whichever connection follows the
 * Session.
 */
export function dismissSettledPermission(update: AcpUpdate): void {
  const toolCallId = settledToolCallOf(update);
  if (toolCallId === null) return;
  const pending = useStore.getState().pendingPermissions;
  if (pending.some((p) => p.toolCallId === toolCallId))
    useStore.getState().dismissPendingPermission(toolCallId);
}
