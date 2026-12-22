import { CONFIGURE_SESSION_METHOD, PIN_MODEL_METHOD } from "agent-runtime-api";
import {
  type DefaultKind,
  type PlatformUndeliveredPrompt,
  type PromptBlock,
  SessionMode,
} from "api-server-api";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import { emitToast } from "../../../lib/toast.js";
import { queryClient } from "../../../query-client.js";
import { useStore } from "../../../store.js";
import type { Attachment, Message, MessagePart } from "../../../types.js";
import { connectionWentAway } from "../../acp/close-race.js";
import {
  classifyResumeError,
  extractErrorMessage,
  resumeFailureKind,
  type SessionFailureKind,
  type SessionListing,
  unstoredSessionPrompts,
} from "../../acp/errors.js";
import {
  appendUndelivered,
  finalizeAllStreaming,
  hasStreamingAssistant,
  hasWorkingReply,
  resendOf,
} from "../../acp/session-projection.js";
import {
  useAgentRunState,
  useIsAgentOperable,
} from "../../agents/api/queries.js";
import { findAgentSession } from "../api/acp-session-ops.js";
import { acpSessionsKeys } from "../api/keys.js";
import { listedSessionRunning, setSessionRunning } from "../api/queries.js";
import { agentHoldFailure } from "../lib/agent-hold.js";
import { draftKey } from "../lib/draft-key.js";
import { projectReturn, turnOpenIn } from "../lib/project-lines.js";
import { createPromptDelivery } from "../lib/prompt-delivery.js";
import { rewrittenThread } from "../lib/rewrite-messages.js";
import { sendInFlight } from "../lib/sends-in-flight.js";
import { sessionCache } from "../lib/session-cache.js";
import { readUndelivered, SENDING_REASON } from "../lib/undelivered-store.js";
import { NO_ATTRIBUTION, type RewriteMode } from "../store/sessions.js";
import { useAcpConnection } from "./use-acp-connection.js";
import { type SendPromptOptions, useAcpPrompt } from "./use-acp-prompt.js";
import { useAcpSessionEngagement } from "./use-acp-session-engagement.js";
import { useAcpUpdateHandler } from "./use-acp-update-handler.js";
import { useTakeBackPrompt } from "./use-take-back-prompt.js";

async function classifyResumeFailure(
  agentId: string,
  sid: string,
  e: unknown,
): Promise<SessionFailureKind> {
  const kind = classifyResumeError(e);
  if (kind === "connection") return kind;
  let listing: SessionListing = "unknown";
  try {
    listing = (await findAgentSession(agentId, sid)) ? "listed" : "absent";
  } catch {}
  return resumeFailureKind(kind, listing);
}

const GONE_AWAY_RETRY_DELAYS_MS = [500, 1_000, 2_000];

async function retryWhileGoneAway<T>(
  load: () => Promise<T>,
  wanted: () => boolean,
): Promise<T> {
  for (const delay of GONE_AWAY_RETRY_DELAYS_MS) {
    try {
      return await load();
    } catch (e) {
      if (!connectionWentAway(e)) throw e;
      await new Promise((r) => setTimeout(r, delay));
      if (!wanted()) throw e;
    }
  }
  return load();
}

const RUNNING_LOAD_RETRY_DELAYS_MS = [1_000, 2_000, 3_000, 4_000];

async function retryWhileSessionRuns<T>(
  load: () => Promise<T>,
  running: () => boolean,
  wanted: () => boolean,
): Promise<T> {
  for (const delay of RUNNING_LOAD_RETRY_DELAYS_MS) {
    try {
      return await load();
    } catch (e) {
      if (!running() || retryCannotHelp(e)) throw e;
      await new Promise((r) => setTimeout(r, delay));
      if (!wanted()) throw e;
    }
  }
  return load();
}

function retryCannotHelp(e: unknown): boolean {
  return (
    unstoredSessionPrompts(e) !== null ||
    classifyResumeError(e) === "connection"
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: What a return keeps of the chat's own messages
 * when its load answers: the sends still unconfirmed or waiting, which the
 * loaded history cannot know yet. A send the history already holds has
 * started, so neither it nor its reply placeholder is kept, and the
 * conversation never shows a message twice or a started one as waiting.
 */
function stillLocal(fresh: Message[], current: Message[]): Message[] {
  const loaded = new Set(fresh.map((m) => m.id));
  return current.filter(
    (m) =>
      (m.unconfirmed !== undefined || m.queued === true) &&
      !loaded.has(m.id) &&
      !(m.promptId !== undefined && loaded.has(m.promptId)),
  );
}

export function useAcpSession(
  selectedAgent: string | null,
  textareaRef: React.RefObject<HTMLTextAreaElement | null>,
) {
  const sessionId = useStore((s) => s.sessionId);
  const sessionMode = useStore((s) => s.sessionMode);
  const messages = useStore((s) => s.messages);
  const queueWaiting = useStore((s) => s.queuedPrompts.length > 0);
  const setSessionId = useStore((s) => s.setSessionId);
  const setMessages = useStore((s) => s.setMessages);
  const setBusy = useStore((s) => s.setBusy);
  // UNIT_BOUNDARY_DESCRIPTION: a load counts only while its session is the one shown: a new session, another agent or a terminal opened while it runs never inherits its spinner and its blocked composer.
  const [load, setLoad] = useState<{ sid: string } | null>(null);
  const loadingSession = load !== null && load.sid === sessionId;
  // UNIT_BOUNDARY_DESCRIPTION: the shown session's conversation is the browser's copy, drawn at once on a return, until its load's answer replaces it; the chat may not show the newest messages meanwhile.
  const [drawnFromCopy, setDrawnFromCopy] = useState<string | null>(null);
  const unconfirmed = drawnFromCopy !== null && drawnFromCopy === sessionId;

  const busy =
    sessionMode !== SessionMode.Terminal &&
    (hasStreamingAssistant(messages) || queueWaiting);
  const working =
    sessionMode !== SessionMode.Terminal &&
    (hasWorkingReply(messages) || queueWaiting);
  useEffect(() => {
    setBusy(working);
  }, [working, setBusy]);
  const prevWorkingRef = useRef(working);
  useEffect(() => {
    if (prevWorkingRef.current === working) return;
    prevWorkingRef.current = working;
    if (selectedAgent && sessionId) {
      setSessionRunning(selectedAgent, sessionId, working);
    }
  }, [working, selectedAgent, sessionId]);

  const agentOperable = useIsAgentOperable(selectedAgent);

  const {
    engagedSessionIdRef,
    engage,
    bind: bindEngagement,
    clear: clearEngagement,
  } = useAcpSessionEngagement(selectedAgent);

  const [delivery] = useState(createPromptDelivery);

  const reloadAfterResetRef = useRef<(sessionId: string) => void>(() => {});
  const onSessionReset = useCallback(
    (sid: string) => reloadAfterResetRef.current(sid),
    [],
  );
  const reloadAfterLoadErrorRef = useRef<(sessionId: string) => void>(() => {});
  const onLoadErrorCleared = useCallback(
    (sid: string) => reloadAfterLoadErrorRef.current(sid),
    [],
  );
  const makeUpdateHandler = useAcpUpdateHandler(
    onSessionReset,
    onLoadErrorCleared,
  );

  const {
    ensureLive,
    engageAside,
    beginSession,
    loadSessionHistory,
    runtimeIdle,
    clearRuntimeIdle,
    connectionRef,
    state: connectionState,
    retry: retryChannel,
    reloadOnFreshChannel,
    reset: resetConnection,
  } = useAcpConnection({
    selectedAgent,
    sessionId,
    sessionMode,
    liveBlocked: loadingSession,
    agentOperable,
    makeUpdateHandler,
    engage,
    bindEngagement,
    clearEngagement,
    setMessages,
    delivery,
  });

  useLayoutEffect(() => {
    if (!sessionId || !runtimeIdle(sessionId)) return;
    if (!hasStreamingAssistant(useStore.getState().messages)) return;
    setMessages((p) => finalizeAllStreaming(p));
  }, [sessionId, messages, runtimeIdle, setMessages]);

  useEffect(() => {
    if (!selectedAgent || sessionId !== null) return;
    if (useStore.getState().messages.length > 0) return;
    const held = readUndelivered(draftKey(selectedAgent, null));
    if (held.length > 0) setMessages(appendUndelivered([], held));
  }, [selectedAgent, sessionId, setMessages]);

  const resetSession = useCallback(() => {
    resetConnection();
    setSessionId(null);
    useStore.getState().setQueuedPrompts([]);
    useStore.getState().setHarnessForks(false);
    useStore.getState().setSessionSteering(null);
    setMessages(
      selectedAgent === null
        ? []
        : appendUndelivered([], readUndelivered(draftKey(selectedAgent, null))),
    );
    useStore.getState().setRunStarts([]);
    useStore.getState().setLastOutputAt(null);
    useStore.getState().setTurnRunning(false);
    useStore.getState().setAttribution(NO_ATTRIBUTION);
    useStore.getState().setSessionError(null);
  }, [resetConnection, setSessionId, setMessages, selectedAgent]);

  const resendRef = useRef<(record: PlatformUndeliveredPrompt) => void>(
    () => {},
  );
  const resumeSession = useCallback(
    async (sid: string) => {
      if (!selectedAgent) return;

      resetConnection();
      const started = { sid };
      const endLoad = () =>
        setLoad((current) => (current === started ? null : current));
      setLoad(started);
      const cached = sessionCache.read(selectedAgent, sid);
      setDrawnFromCopy(cached ? sid : null);
      const running =
        listedSessionRunning(selectedAgent, sid) ||
        (cached !== null && turnOpenIn(cached));
      setMessages(
        cached ? projectReturn(cached, { listedRunning: running }) : [],
      );
      useStore.getState().setTurnRunning(running);
      useStore
        .getState()
        .setQueuedPrompts(sessionCache.queueOf(selectedAgent, sid));
      useStore.getState().setRewriting(null);
      useStore.getState().setHarnessForks(false);
      useStore.getState().setSessionSteering(null);
      useStore.getState().setRunStarts([]);
      useStore.getState().setLastOutputAt(null);
      useStore.getState().setAttribution(NO_ATTRIBUTION);
      useStore.getState().setSessionError(null);
      setSessionId(sid);

      try {
        const wanted = () => useStore.getState().sessionId === sid;
        const fresh = await retryWhileSessionRuns(
          () => retryWhileGoneAway(() => loadSessionHistory(sid), wanted),
          () => listedSessionRunning(selectedAgent, sid),
          wanted,
        );
        if (useStore.getState().sessionId !== sid) return;
        const local = stillLocal(fresh, useStore.getState().messages);
        setMessages(local.length === 0 ? fresh : [...fresh, ...local]);
        setDrawnFromCopy((current) => (current === sid ? null : current));
        for (const record of readUndelivered(draftKey(selectedAgent, sid)))
          if (record.reason === SENDING_REASON && !sendInFlight(record.id))
            resendRef.current(record);

        try {
          const match = await findAgentSession(selectedAgent, sid);
          if (match?.mode && match.mode !== useStore.getState().sessionMode) {
            useStore.getState().setSessionMode(match.mode);
          }
        } catch {}
      } catch (e) {
        if (useStore.getState().sessionId !== sid) return;
        const unstored = unstoredSessionPrompts(e);
        if (unstored !== null) {
          endLoad();
          await useStore.getState().reopenUnstoredSession(sid, unstored);
          return;
        }
        setMessages([]);
        useStore.getState().setTurnRunning(false);
        const held = agentHoldFailure(e);
        if (held !== null) {
          useStore.getState().setSessionError({
            sessionId: sid,
            kind: "agent",
            agentCause: held.cause,
          });
          return;
        }
        const kind = await classifyResumeFailure(selectedAgent, sid, e);
        if (useStore.getState().sessionId !== sid) return;
        useStore.getState().setSessionError({ sessionId: sid, kind });
      } finally {
        setDrawnFromCopy((current) => (current === sid ? null : current));
        endLoad();
      }
    },
    [
      selectedAgent,
      loadSessionHistory,
      resetConnection,
      setMessages,
      setSessionId,
    ],
  );

  const loadOlderMessages = useCallback(
    async (before: string): Promise<"paged" | "reloaded" | "noop"> => {
      const sid = useStore.getState().sessionId;
      if (!sid) return "noop";
      try {
        const page = await loadSessionHistory(sid, before);
        if (useStore.getState().sessionId !== sid) return "noop";
        const current = useStore.getState().messages;
        setMessages([
          ...page,
          ...current.filter((m) => m.loadOlderBefore !== before),
        ]);
        return "paged";
      } catch {
        const fresh = await loadSessionHistory(sid).catch(() => null);
        if (fresh && useStore.getState().sessionId === sid) {
          setMessages(fresh);
          return "reloaded";
        }
        return "noop";
      }
    },
    [loadSessionHistory, setMessages],
  );

  const agentRunState = useAgentRunState(selectedAgent);
  const { sendPrompt: promptAgent, stopAgent } = useAcpPrompt({
    selectedAgent,
    agentRunState,
    ensureConnection: ensureLive,
    engageAside,
    beginSession,
    engagedSessionIdRef,
    connectionRef,
    textareaRef,
    delivery,
  });
  useEffect(() => {
    resendRef.current = (record) => {
      const { text, blocks } = resendOf(record);
      void promptAgent(text, undefined, {
        blocks,
        promptId: record.id,
        firstSentAt: record.recordedAt,
      });
    };
  }, [promptAgent]);

  const chooseSessionModel = useCallback(
    async (value: string, onPinned?: () => void) => {
      const sid = useStore.getState().sessionId;
      if (!sid || !selectedAgent) return;
      try {
        const live = connectionRef.current ?? (await ensureLive());
        if (!live) throw new Error("the agent is not connected");
        await live.connection.agent.request(PIN_MODEL_METHOD, {
          sessionId: sid,
          model: value,
          follows: null,
        });
        onPinned?.();
        await queryClient.invalidateQueries({
          queryKey: acpSessionsKeys.agent(selectedAgent),
        });
      } catch (err) {
        emitToast({
          kind: "error",
          message: `Couldn't switch this session's model: ${extractErrorMessage(err)}`,
        });
      }
    },
    [connectionRef, ensureLive, selectedAgent],
  );

  const configureSession = useCallback(
    async (
      settings: Record<string, string>,
      follows: DefaultKind | null = null,
      afterNextDefaults = false,
      /* UNIT_BOUNDARY_DESCRIPTION: called once the session took the settings, so
       * the caller can save the same choice as the chat default (D90). */
      onConfigured?: () => void,
    ) => {
      const sid = useStore.getState().sessionId;
      if (!sid || !selectedAgent) return;
      try {
        const live = connectionRef.current ?? (await ensureLive());
        if (!live) throw new Error("the agent is not connected");
        await live.connection.agent.request(CONFIGURE_SESSION_METHOD, {
          sessionId: sid,
          settings,
          follows,
          ...(afterNextDefaults && { afterNextDefaults: true }),
        });
        await queryClient.invalidateQueries({
          queryKey: acpSessionsKeys.agent(selectedAgent),
        });
        onConfigured?.();
      } catch (err) {
        emitToast({
          kind: "error",
          message: `Couldn't change this session's settings: ${extractErrorMessage(err)}`,
        });
      }
    },
    [connectionRef, ensureLive, selectedAgent],
  );

  const rewriteFrom = useCallback(
    async (rewrite: {
      messageId: string;
      upToMessageId: string | null | undefined;
      mode: RewriteMode;
      text: string;
      title: string | null;
    }): Promise<void> => {
      if (!selectedAgent) return;
      const live = await ensureLive();
      if (!live) throw new Error("the agent is not connected");
      const all = useStore.getState().messages;
      const at = all.findIndex((m) => m.id === rewrite.messageId);
      if (at === -1) return;
      const parts = [
        ...all[at].parts.filter((p) => p.kind === "image"),
        { kind: "text" as const, text: rewrite.text },
      ];
      const promptId = crypto.randomUUID();
      const optimistic = rewrite.mode === "rewind";
      if (optimistic) {
        setMessages((prev) => rewrittenThread(prev, at, promptId, parts));
        useStore.getState().setRewriting(null);
      }
      const pending = { sessionId: live.sessionId, takeBack: false };
      useStore.getState().setRewritePending(pending);
      const endPending = () => {
        // UNIT_BOUNDARY_DESCRIPTION: a take-back started while this rewind was in flight owns the slot now; its own suppression must survive this one's end.
        if (useStore.getState().rewritePending === pending)
          useStore.getState().setRewritePending(null);
      };
      const result = (await live.connection.agent
        .request("platform/rewriteFrom", {
          sessionId: live.sessionId,
          mode: rewrite.mode,
          messageId: rewrite.messageId,
          ...(rewrite.upToMessageId !== undefined && {
            upToMessageId: rewrite.upToMessageId,
          }),
          prompt: promptBlocksOf(parts),
          promptId,
          ...(rewrite.title
            ? {
                title:
                  rewrite.mode === "fork"
                    ? `${rewrite.title} (fork)`
                    : rewrite.title,
              }
            : {}),
        })
        .catch((err: unknown) => {
          if (optimistic && useStore.getState().sessionId === live.sessionId) {
            setMessages(all);
            useStore.getState().setRewriting({
              messageId: rewrite.messageId,
              mode: rewrite.mode,
            });
          }
          throw err;
        })
        .finally(endPending)) as {
        sessionId: string;
      };
      if (result.sessionId !== live.sessionId) {
        void resumeSession(result.sessionId);
      } else if (!optimistic) {
        setMessages((prev) => rewrittenThread(prev, at, promptId, parts));
        useStore.getState().setRewriting(null);
      }
      void queryClient.invalidateQueries({
        queryKey: acpSessionsKeys.agent(selectedAgent),
      });
    },
    [selectedAgent, ensureLive, resumeSession, setMessages],
  );

  reloadAfterResetRef.current = (sid: string) => {
    if (selectedAgent) sessionCache.forget(selectedAgent, sid);
    if (useStore.getState().sessionId === sid) void resumeSession(sid);
  };
  reloadAfterLoadErrorRef.current = (sid: string) => {
    if (useStore.getState().sessionId === sid) reloadOnFreshChannel();
  };

  const takeBackPrompt = useTakeBackPrompt({
    selectedAgent,
    stopAgent,
    ensureLive,
    reloadSession: resumeSession,
  });

  const sendPrompt = useCallback(
    (
      text: string,
      attachments?: Attachment[],
      opts?: SendPromptOptions,
    ): Promise<void> => {
      if (sessionId) clearRuntimeIdle(sessionId);
      return promptAgent(text, attachments, opts);
    },
    [sessionId, clearRuntimeIdle, promptAgent],
  );

  return {
    resetSession,
    resumeSession,
    loadOlderMessages,
    sendPrompt,
    rewriteFrom,
    takeBackPrompt,
    stopAgent,
    chooseSessionModel,
    configureSession,
    busy,
    loadingSession,
    unconfirmed,
    connectionState,
    retryChannel,
  };
}

function promptBlocksOf(parts: MessagePart[]): PromptBlock[] {
  return parts.flatMap((p): PromptBlock[] =>
    p.kind === "image"
      ? [{ type: "image", data: p.data, mimeType: p.mimeType }]
      : p.kind === "text"
        ? [{ type: "text", text: p.text }]
        : [],
  );
}
