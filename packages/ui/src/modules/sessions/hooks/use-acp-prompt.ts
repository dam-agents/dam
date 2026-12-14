import type { ClientConnection } from "@agentclientprotocol/sdk";
import type { AgentState, PromptBlock } from "api-server-api";
import { SessionMode } from "api-server-api";
import { useCallback, useEffect, useRef } from "react";

import { emitToast } from "../../../lib/toast.js";
import { queryClient } from "../../../query-client.js";
import { useStore } from "../../../store.js";
import { trpc } from "../../../trpc.js";
import type { Attachment, Message, RetryPayload } from "../../../types.js";
import {
  connectionCloseReason,
  isConnectionClosed,
} from "../../acp/close-race.js";
import { extractErrorMessage, isQueueFullError } from "../../acp/errors.js";
import {
  fileChipOf,
  finalizeRunningReply,
  hasAgentContent,
  sendWaits,
} from "../../acp/session-projection.js";
import { buildPromptBlocks } from "../../acp/utils.js";
import { untilAgentOperable } from "../../agents/api/queries.js";
import { acpSessionsKeys } from "../api/keys.js";
import { optimisticInsertSession } from "../api/queries.js";
import { harnessOfSession } from "../api/session-pair.js";
import { draftKey, EMPTY_DRAFT } from "../lib/draft-key.js";
import type { PromptDelivery } from "../lib/prompt-delivery.js";
import { classifySendOutcome } from "../lib/send-outcome.js";
import { holdQueuedPrompts, mergeHeldIntoDraft } from "../lib/stop-queue.js";
import {
  forgetSending,
  forgetUndelivered,
  readUndelivered,
  rememberUndelivered,
  SENDING_REASON,
  undeliveredRecordOf,
} from "../lib/undelivered-store.js";
import type {
  AsideSession,
  LiveConnection,
  LiveSession,
  StartedSession,
} from "./use-acp-connection.js";

type PromptInitiator = "user" | "system";

// UNIT_BOUNDARY_DESCRIPTION: Stop leaves the reply to the turn's end, which the harness sends once it has flushed what it was streaming; past this wait the reply is closed locally, for a turn that never reports an end.
const STOP_SETTLE_MS = 10_000;

const sendsInFlight = new Set<string>();

/* UNIT_BOUNDARY_DESCRIPTION: a send this tab still carries, from its click until its turn's answer, so a load that finds its record still sending leaves it alone: only a record left from before a reload is sent again. */
export function sendInFlight(promptId: string): boolean {
  return sendsInFlight.has(promptId);
}

export interface SendPromptOptions {
  hidden?: boolean;
  initiator?: PromptInitiator;
  retryOf?: string;
  blocks?: PromptBlock[];
  promptId?: string;
}

interface UseAcpPromptOptions {
  selectedAgent: string | null;
  agentRunState: AgentState | undefined;
  ensureConnection: () => Promise<LiveSession | null>;
  engageAside: (sessionId: string) => Promise<AsideSession>;
  beginSession: () => Promise<StartedSession>;
  engagedSessionIdRef: React.MutableRefObject<string | null>;
  connectionRef: React.MutableRefObject<LiveConnection | null>;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  delivery: PromptDelivery;
}

export function useAcpPrompt(opts: UseAcpPromptOptions): {
  sendPrompt: (
    text: string,
    attachments?: Attachment[],
    opts?: SendPromptOptions,
  ) => Promise<void>;
  stopAgent: () => Promise<void>;
} {
  const {
    selectedAgent,
    agentRunState,
    ensureConnection,
    engageAside,
    beginSession,
    engagedSessionIdRef,
    connectionRef,
    textareaRef,
    delivery,
  } = opts;
  const setMessages = useStore((s) => s.setMessages);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const startedRef = useRef<StartedSession | null>(null);

  const viewerStillHere = useCallback(
    (agentId: string, bubbleId: string): boolean => {
      if (!mountedRef.current) return false;
      const state = useStore.getState();
      return (
        state.selectedAgent === agentId &&
        state.messages.some((m) => m.id === bubbleId)
      );
    },
    [],
  );

  const canKeepConnection = useCallback(
    (agentId: string, bubbleId: string): boolean => {
      const state = useStore.getState();
      return (
        viewerStillHere(agentId, bubbleId) &&
        state.sessionId === null &&
        state.sessionMode !== SessionMode.Terminal
      );
    },
    [viewerStillHere],
  );

  const sendPrompt = useCallback(
    async (
      text: string,
      attachments?: Attachment[],
      sendOpts?: SendPromptOptions,
    ) => {
      const empty =
        !text &&
        (attachments?.length ?? 0) === 0 &&
        (sendOpts?.blocks?.length ?? 0) === 0;
      if (empty || !selectedAgent) return;

      const hidden = sendOpts?.hidden ?? false;
      const initiator = sendOpts?.initiator;
      const retryOf = sendOpts?.retryOf;
      const resendBlocks = sendOpts?.blocks;
      const retryPayload: RetryPayload = {
        text,
        ...(attachments ? { attachments } : {}),
        ...(resendBlocks && resendBlocks.length > 0
          ? { blocks: resendBlocks }
          : {}),
      };

      const intendedSessionId = useStore.getState().sessionId;

      const userParts: Message["parts"] = [];
      for (const block of sendOpts?.blocks ?? []) {
        if (block.type === "image")
          userParts.push({
            kind: "image",
            data: block.data,
            mimeType: block.mimeType,
          });
        else if (block.type === "resource_link")
          userParts.push(fileChipOf(block));
      }
      for (const a of attachments ?? [])
        userParts.push(
          a.kind === "file"
            ? { kind: "file", name: a.name, mimeType: a.mimeType, size: a.size }
            : a,
        );
      if (text) userParts.push({ kind: "text", text });

      const aId = crypto.randomUUID();
      const promptId = sendOpts?.promptId ?? crypto.randomUUID();
      if (sendsInFlight.has(promptId)) return;
      const uId = promptId;
      let reported = false;
      let recordKey = draftKey(selectedAgent, intendedSessionId);
      const dropBubble = () =>
        setMessages((p) => p.filter((m) => m.id !== aId));
      const recordUndeliveredLocally = (reason: string) => {
        if (hidden) return;
        rememberUndelivered(
          recordKey,
          undeliveredRecordOf({
            id: uId,
            text,
            ...(attachments ? { attachments } : {}),
            ...(resendBlocks && resendBlocks.length > 0
              ? { blocks: resendBlocks }
              : {}),
            reason,
            recordedAt: new Date().toISOString(),
          }),
        );
      };
      const refreshProviderStatus = () =>
        void queryClient.invalidateQueries({
          queryKey: trpc.providerStatus.list.queryKey(),
        });
      let started: StartedSession | null = null;
      const conversationShown = () => {
        const state = useStore.getState();
        return (
          state.selectedAgent === selectedAgent &&
          (state.sessionId === intendedSessionId ||
            (started !== null && state.sessionId === started.sessionId))
        );
      };
      const failUserMessage = (message: string) => {
        if (reported) return;
        reported = true;
        refreshProviderStatus();
        recordUndeliveredLocally(message);
        const { unconfirmed: _sent, ...sent } = uMsg;
        const failed: Message = {
          ...sent,
          error: { message, retryWith: retryPayload },
        };
        setMessages((p) =>
          p.some((m) => m.id === uId)
            ? p.flatMap<Message>((m) => {
                if (m.id === aId) return [];
                if (m.id !== uId) return [m];
                return [failed];
              })
            : conversationShown()
              ? [...p.filter((m) => m.id !== aId), failed]
              : p,
        );
      };
      const interruptTurn = (message: string) => {
        if (reported) return;
        reported = true;
        refreshProviderStatus();
        setMessages((p) =>
          p.map((m) =>
            m.id === aId
              ? { ...m, streaming: false, queued: false, error: { message } }
              : m,
          ),
        );
      };
      const finalizeBubble = () =>
        setMessages((p) =>
          p.map((m) => {
            if (m.id === uId && m.unconfirmed !== undefined) {
              const { unconfirmed: _sent, ...sent } = m;
              return sent;
            }
            return m.id === aId ||
              (m.role === "assistant" && m.promptId === promptId)
              ? {
                  ...m,
                  streaming: false,
                  queued: false,
                  unconfirmed: undefined,
                }
              : m;
          }),
        );
      let delivered = false;

      const waits = sendWaits(
        useStore.getState().messages,
        useStore.getState().queuedPrompts,
      );
      const hold = untilAgentOperable(selectedAgent);
      const waking = !hold && agentRunState !== "running";
      const unconfirmed = hold || waking ? "waking" : "sending";
      const uMsg: Message = {
        id: uId,
        role: "user",
        parts: userParts,
        streaming: false,
        at: new Date().toISOString(),
        sentHere: true,
        unconfirmed,
        ...(waits && { queued: true }),
      };
      const aMsg: Message = {
        id: aId,
        role: "assistant",
        parts: [],
        streaming: true,
        promptId,
        unconfirmed,
        ...(waits && { queued: true }),
        ...(hidden ? {} : { retryWith: retryPayload }),
      };
      if (retryOf !== undefined) {
        forgetUndelivered(recordKey, retryOf);
      }
      setMessages((p) => [
        ...p.filter((m) => m.id !== retryOf),
        ...(hidden ? [] : [uMsg]),
        aMsg,
      ]);

      const failDelivery = () => {
        const bubble = useStore.getState().messages.find((m) => m.id === aId);
        if (bubble && (!bubble.streaming || hasAgentContent(bubble))) return;
        if (hidden) {
          dropBubble();
          return;
        }
        failUserMessage(
          "Not delivered — the agent never confirmed it received this message.",
        );
      };
      const recoverDelivery = () => {
        if (!reported) return;
        reported = false;
        forgetUndelivered(recordKey, uId);
        setMessages((p) => {
          const at = p.findIndex((m) => m.id === uId && m.error);
          if (at === -1 || p.some((m) => m.id === aId)) return p;
          return [
            ...p.slice(0, at),
            { ...p[at]!, error: undefined },
            aMsg,
            ...p.slice(at + 1),
          ];
        });
      };
      recordUndeliveredLocally(SENDING_REASON);

      sendsInFlight.add(promptId);
      let aside: AsideSession | null = null;
      let detached = false;
      try {
        if (hold) await hold;
        delivery.beginSend(promptId, failDelivery, {
          waking,
          recover: recoverDelivery,
        });

        let connection: ClientConnection;
        let sessionId: string;
        let isOpen: () => boolean;

        if (intendedSessionId !== null) {
          const live = await ensureConnection().catch((err: unknown) => {
            if (conversationShown()) throw err;
            return null;
          });
          if (live?.sessionId === intendedSessionId) {
            ({ connection, isOpen, sessionId } = live);
          } else if (!live && conversationShown() && mountedRef.current) {
            throw new Error("Failed to establish connection");
          } else {
            aside = await engageAside(intendedSessionId);
            ({ connection, isOpen, sessionId } = aside);
          }
        } else {
          started = await beginSession();
          startedRef.current = started;
          const startedKey = draftKey(selectedAgent, started.sessionId);
          const record = readUndelivered(recordKey).find((r) => r.id === uId);
          forgetUndelivered(recordKey, uId);
          recordKey = startedKey;
          if (record) rememberUndelivered(recordKey, record);
          ({ connection, sessionId, isOpen } = started);
        }

        const promptBlocks =
          resendBlocks && resendBlocks.length > 0
            ? resendBlocks
            : await buildPromptBlocks(
                selectedAgent,
                sessionId,
                text,
                attachments,
              );
        const harness = harnessOfSession(selectedAgent, sessionId, !!started);
        const turn = connection.agent.request("session/prompt", {
          sessionId,
          prompt: promptBlocks,
          _meta: {
            platform: {
              promptId,
              surface: "ui",
              ...(harness ? { harness } : {}),
              ...(retryOf !== undefined ? { retryOf } : {}),
              ...(initiator ? { initiator } : {}),
            },
          },
        });
        delivered = isOpen();

        if (started) {
          if (delivered) {
            optimisticInsertSession(selectedAgent, sessionId, SessionMode.Chat);
          }
          detached = !started.settle(canKeepConnection(selectedAgent, aId));
          if (detached) startedRef.current = null;
        }
        const answer = (await turn) as {
          _meta?: { platform?: { duplicate?: unknown } };
        } | null;
        forgetSending(recordKey, uId);
        if (answer?._meta?.platform?.duplicate === true) {
          setMessages((p) => p.filter((m) => m.id !== uId && m.id !== aId));
          return;
        }

        finalizeBubble();
      } catch (err: unknown) {
        if (
          (err as { data?: { platform?: { reason?: string } } } | null)?.data
            ?.platform?.reason === "provider-removed"
        )
          void queryClient.invalidateQueries({
            queryKey: trpc.connections.getAgentConnections.queryKey(),
          });
        const bubble = useStore.getState().messages.find((m) => m.id === aId);
        const streamed = !!bubble && hasAgentContent(bubble);
        const outcome = classifySendOutcome({
          connectionClosed: isConnectionClosed(err),
          delivered,
          queued: bubble?.queued ?? false,
          queueFull: isQueueFullError(err),
          closeReason: connectionCloseReason(err),
          errorMessage: extractErrorMessage(err),
        });
        if (hidden && !streamed) {
          dropBubble();
        } else if (!outcome.report) {
          finalizeBubble();
        } else if (!bubble) {
          if (!reported && !delivered) {
            reported = true;
            recordUndeliveredLocally(outcome.message);
          }
          if (!detached) {
            emitToast({ kind: "error", message: outcome.message });
          }
        } else if (hidden) {
          dropBubble();
        } else if (streamed) {
          interruptTurn(outcome.message);
        } else {
          failUserMessage(outcome.message);
        }
      } finally {
        sendsInFlight.delete(promptId);
        delivery.endSend(promptId);
        aside?.close();
        if (startedRef.current === started) startedRef.current = null;
        started?.finish();
        queryClient.invalidateQueries({
          queryKey: acpSessionsKeys.agent(selectedAgent),
        });
        if (viewerStillHere(selectedAgent, aId)) textareaRef.current?.focus();
      }
    },
    [
      selectedAgent,
      agentRunState,
      ensureConnection,
      engageAside,
      beginSession,
      canKeepConnection,
      viewerStillHere,
      setMessages,
      textareaRef,
      delivery,
    ],
  );

  const stopAgent = useCallback(async () => {
    const started = startedRef.current;
    const conn = connectionRef.current?.connection ?? started?.connection;
    const sid = engagedSessionIdRef.current ?? started?.sessionId;
    const finalizeLocally = () => setMessages((p) => finalizeRunningReply(p));
    if (!conn || !sid) {
      finalizeLocally();
      return;
    }
    if (selectedAgent) {
      const held = await holdQueuedPrompts(
        useStore.getState().queuedPrompts,
        (promptId) =>
          conn.agent.request("platform/removeQueued", {
            sessionId: sid,
            promptId,
          }),
      );
      const key = draftKey(selectedAgent, sid);
      if (held)
        useStore
          .getState()
          .setDraft(
            key,
            mergeHeldIntoDraft(
              useStore.getState().drafts[key] ?? EMPTY_DRAFT,
              held,
            ),
          );
    }
    try {
      await conn.agent.notify("session/cancel", { sessionId: sid });
    } catch {
      finalizeLocally();
      return;
    }
    const stopping = new Set(
      useStore
        .getState()
        .messages.filter(
          (m) => m.role === "assistant" && m.streaming && !m.queued,
        )
        .map((m) => m.id),
    );
    setTimeout(() => {
      setMessages((p) =>
        p.map((m) =>
          stopping.has(m.id) && m.streaming
            ? { ...m, streaming: false, queued: false }
            : m,
        ),
      );
    }, STOP_SETTLE_MS);
  }, [selectedAgent, engagedSessionIdRef, connectionRef, setMessages]);

  return { sendPrompt, stopAgent };
}
