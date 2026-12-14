import { useCallback } from "react";

import { useStore } from "../../../store.js";
import {
  applyUpdate,
  withoutQueuedSends,
} from "../../acp/session-projection.js";
import type { AcpUpdate, FrameMeta, UpdateHandler } from "../../acp/types.js";
import { isOutputFrame } from "../lib/quiet-turn.js";
import { sessionCache } from "../lib/session-cache.js";
import { reportedCommandsOf } from "../lib/skill-commands.js";

const MESSAGE_CONTENT_UPDATES: ReadonlySet<AcpUpdate["sessionUpdate"]> =
  new Set([
    "user_message_chunk",
    "agent_message_chunk",
    "agent_thought_chunk",
    "tool_call",
  ]);

export function useAcpUpdateHandler(
  onSessionReset: (sessionId: string) => void,
  onLoadErrorCleared: (sessionId: string) => void,
): () => UpdateHandler {
  const setMessages = useStore((s) => s.setMessages);

  const dismissStalePermission = useCallback(
    (toolCallId: string | undefined) => {
      if (!toolCallId) return;
      const pending = useStore.getState().pendingPermissions;
      if (pending.some((p) => p.toolCallId === toolCallId)) {
        useStore.getState().dismissPendingPermission(toolCallId);
      }
    },
    [],
  );

  return useCallback(() => {
    return (update: AcpUpdate, sessionId: string, frame?: FrameMeta) => {
      const viewing = useStore.getState().sessionId;
      if (viewing !== null && viewing !== sessionId) return;
      if (isOutputFrame(update))
        useStore.getState().setLastOutputAt(new Date().toISOString());
      const pending = useStore.getState().rewritePending;
      const inFlight = pending?.sessionId === sessionId ? pending : null;

      const { sessionUpdate: kind } = update;

      if (
        (kind === "tool_call" || kind === "tool_call_update") &&
        update.status &&
        update.status !== "pending"
      ) {
        dismissStalePermission(update.toolCallId);
      }

      if (kind === "platform_run_started" && viewing === sessionId) {
        useStore.getState().addRunStart(update.at);
      }

      if (kind === "platform_sender_recorded") {
        useStore.getState().addSender(update.entry);
        return;
      }

      if (kind === "platform_turn_started") {
        useStore.getState().setTurnRunning(true);
        useStore.getState().setTurnSender(update.sender ?? null);
        return;
      }

      if (kind === "platform_verdict_recorded") {
        useStore.getState().addVerdict(update.verdict);
        return;
      }

      if (kind === "platform_turn_ended") {
        useStore.getState().setTurnRunning(false);
        useStore.getState().setTurnSender(null);
      }

      if (kind === "platform_session_reset") {
        if (!inFlight) onSessionReset(sessionId);
        return;
      }

      if (kind === "platform_queue_changed") {
        const agentId = useStore.getState().selectedAgent;
        if (agentId) sessionCache.keepQueue(agentId, sessionId, update.items);
        useStore.getState().setQueuedPrompts(update.items);
        setMessages((prev) => withoutQueuedSends(prev, update.items));
        return;
      }

      if (kind === "config_option_update") return;
      if (kind === "available_commands_update") {
        useStore
          .getState()
          .setReportedCommands(sessionId, reportedCommandsOf(update));
        return;
      }
      if (inFlight?.takeBack) return;

      if (
        MESSAGE_CONTENT_UPDATES.has(kind) &&
        useStore.getState().sessionError?.sessionId === sessionId
      ) {
        useStore.getState().setSessionError(null);
        onLoadErrorCleared(sessionId);
      }
      setMessages((prev) => applyUpdate(prev, update, frame));
    };
  }, [dismissStalePermission, setMessages, onSessionReset, onLoadErrorCleared]);
}
