import type { ClientConnection } from "@agentclientprotocol/sdk";
import {
  platformCatchUpMetaSchema,
  platformClippedReplayMetaSchema,
  type PlatformContinuedFrom,
  platformContinuedFromSchema,
  platformQueueMetaSchema,
  platformReplayTurnMetaSchema,
  platformRunStartsMetaSchema,
  platformSendersMetaSchema,
  platformSupersededMetaSchema,
  platformUndeliveredMetaSchema,
  platformVerdictsMetaSchema,
  SessionMode,
  type SessionSteering,
  SessionType,
} from "api-server-api";
import { useCallback, useEffect, useRef, useState } from "react";

import { queryClient } from "../../../query-client.js";
import { useStore } from "../../../store.js";
import type { Message } from "../../../types.js";
import {
  openInitializedConnection,
  sessionForksIn,
  sessionSteeringIn,
} from "../../acp/acp.js";
import { unstoredSessionPrompts } from "../../acp/errors.js";
import {
  appendInterruptedNotice,
  appendUndelivered,
  failQueuedOnDisconnect,
  heldStillUndelivered,
  mergeLocalFailures,
  withWorkingReply,
} from "../../acp/session-projection.js";
import type { AcpUpdate, FrameMeta, UpdateHandler } from "../../acp/types.js";
import { RECONNECT_DELAYS } from "../../acp/utils.js";
import { agentsKeys } from "../../agents/api/queries.js";
import { isAccessRevokedClose } from "../../agents/lib/access-revoked.js";
import { readContinuedFrom } from "../../invocations/api/queries.js";
import { seedStartedSession } from "../api/queries.js";
import { settledNextSessionPair } from "../api/session-pair.js";
import { draftKey } from "../lib/draft-key.js";
import { projectLines } from "../lib/project-lines.js";
import {
  type PromptDelivery,
  withDeliveryTracking,
} from "../lib/prompt-delivery.js";
import { lastOutputAtOf } from "../lib/quiet-turn.js";
import { sessionCache } from "../lib/session-cache.js";
import { pairMeta } from "../lib/session-pair-options.js";
import { lastReportedCommands } from "../lib/skill-commands.js";
import {
  forgetSending,
  forgetUndelivered,
  readUndelivered,
  SENDING_REASON,
} from "../lib/undelivered-store.js";

const REPLAY_IDLE_WINDOW_MS = 3000;

export interface LiveConnection {
  connection: ClientConnection;
  ws: WebSocket;
}

interface CollectedUpdate {
  update: AcpUpdate;
  frame: FrameMeta;
}

export type ConnectionState = "idle" | "live" | "reloading" | "reconnecting";

type PendingReload = "channel-dropped" | "load-error-cleared";

interface UseAcpConnectionOptions {
  selectedAgent: string | null;
  sessionId: string | null;
  sessionMode: SessionMode | null;
  liveBlocked: boolean;
  agentOperable: boolean;
  makeUpdateHandler: () => UpdateHandler;
  engage: (conn: ClientConnection) => Promise<string | null>;
  bindEngagement: (sessionId: string) => void;
  clearEngagement: () => void;
  setMessages: (updater: Message[] | ((prev: Message[]) => Message[])) => void;
  delivery: PromptDelivery;
}

export interface LiveSession {
  connection: ClientConnection;
  sessionId: string;
  isOpen: () => boolean;
}

interface StartedCapabilities {
  forks: boolean;
  steering: SessionSteering | null;
}

export interface AsideSession extends LiveSession {
  close: () => void;
}

export interface StartedSession {
  connection: ClientConnection;
  sessionId: string;
  isOpen: () => boolean;
  settle: (keep: boolean) => boolean;
  finish: () => void;
}

interface UseAcpConnectionResult {
  state: ConnectionState;
  ensureLive: () => Promise<LiveSession | null>;
  engageAside: (sid: string) => Promise<AsideSession>;
  beginSession: () => Promise<StartedSession>;
  loadSessionHistory: (
    sid: string,
    replayBefore?: string,
  ) => Promise<Message[]>;
  runtimeIdle: (sid: string) => boolean;
  clearRuntimeIdle: (sid: string) => void;
  connectionRef: React.MutableRefObject<LiveConnection | null>;
  retry: () => void;
  reloadOnFreshChannel: () => void;
  reset: () => void;
}

/* UNIT_BOUNDARY_DESCRIPTION: a send's record waits in the browser until the runtime confirms the prompt, accepted or started, on whichever connection that confirmation arrives; then the record goes, so a reload never sends a confirmed prompt again. */
function confirmingSends(
  agentId: string | null,
  inner: UpdateHandler,
): UpdateHandler {
  return (update, sessionId, frame) => {
    if (
      agentId !== null &&
      (update.sessionUpdate === "platform_prompt_accepted" ||
        update.sessionUpdate === "platform_prompt_started")
    )
      forgetSending(draftKey(agentId, sessionId), update.promptId);
    inner(update, sessionId, frame);
  };
}

export function useAcpConnection(
  opts: UseAcpConnectionOptions,
): UseAcpConnectionResult {
  const {
    selectedAgent,
    sessionId,
    sessionMode,
    liveBlocked,
    agentOperable,
    makeUpdateHandler,
    engage,
    bindEngagement,
    clearEngagement,
    setMessages,
    delivery,
  } = opts;

  const connectionRef = useRef<LiveConnection | null>(null);
  const ensureInFlightRef = useRef<Promise<LiveSession | null> | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectAttemptRef = useRef(0);
  const isMountedRef = useRef(true);
  const reconnectFnRef = useRef<(() => void) | null>(null);
  const reconnectNowRef = useRef<(() => Promise<void>) | null>(null);
  const pendingReloadRef = useRef<PendingReload | null>(null);
  const generationRef = useRef(0);
  const agentForksRef = useRef(false);
  const startInFlightRef = useRef<{
    holders: { count: number };
    promise: Promise<StartedSession>;
  } | null>(null);

  const [state, setState] = useState<ConnectionState>("idle");

  const operableRef = useRef(agentOperable);
  useEffect(() => {
    operableRef.current = agentOperable;
  }, [agentOperable]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      connectionRef.current?.ws.close();
      connectionRef.current = null;
      clearEngagement();
    };
  }, [clearEngagement]);

  const attachCloseHandler = useCallback(
    (ws: WebSocket) => {
      ws.addEventListener("close", (event) => {
        if (connectionRef.current?.ws !== ws) return;
        connectionRef.current = null;
        clearEngagement();
        if (useStore.getState().sessionId)
          pendingReloadRef.current = "channel-dropped";
        delivery.cancelAll();
        setMessages((prev) => failQueuedOnDisconnect(prev));
        setState("idle");
        if (isAccessRevokedClose(event.code)) {
          void queryClient.invalidateQueries({ queryKey: agentsKeys.root });
          return;
        }
        reconnectFnRef.current?.();
      });
    },
    [clearEngagement, setMessages, delivery],
  );

  const releaseStartSlot = useCallback((holders: { count: number }) => {
    if (startInFlightRef.current?.holders === holders) {
      startInFlightRef.current = null;
    }
  }, []);

  const keepAsLive = useCallback(
    (
      connection: ClientConnection,
      ws: WebSocket,
      agentId: string,
      startedSessionId: string,
      continuedFrom: PlatformContinuedFrom | null,
      capabilities: StartedCapabilities,
    ) => {
      connectionRef.current?.ws.close();
      attachCloseHandler(ws);
      connectionRef.current = { connection, ws };
      bindEngagement(startedSessionId);
      pendingReloadRef.current = null;
      generationRef.current += 1;
      ensureInFlightRef.current = null;
      setState("live");
      const store = useStore.getState();
      store.migrateDraft(
        draftKey(agentId, null),
        draftKey(agentId, startedSessionId),
      );
      store.setContinuedFrom(continuedFrom);
      store.setHarnessForks(capabilities.forks);
      store.setSessionSteering(capabilities.steering);
      store.setSessionId(startedSessionId);
    },
    [attachCloseHandler, bindEngagement],
  );

  const startSession = useCallback(
    async (holders: { count: number }): Promise<StartedSession> => {
      if (!selectedAgent) throw new Error("No agent selected");
      const agentId = selectedAgent;
      const continuesInvocation =
        useStore.getState().drafts[draftKey(agentId, null)]
          ?.continuesInvocation;
      const read =
        continuesInvocation === undefined
          ? null
          : await readContinuedFrom(agentId, continuesInvocation);
      if (read?.kind === "unavailable") {
        useStore.getState().dropDraftContinuation(agentId);
        throw new Error(
          `${read.reason} Send again to start the chat without it.`,
        );
      }
      const continuedFrom = read?.kind === "ready" ? read.copy : null;

      let generation = generationRef.current;
      let listening = true;
      let settled = false;
      let kept = false;
      const handler = makeUpdateHandler();
      const { connection, ws, forksSessions } = await openInitializedConnection(
        selectedAgent,
        withDeliveryTracking(
          delivery,
          confirmingSends(selectedAgent, (update, updateSessionId, frame) => {
            if (listening && generation === generationRef.current)
              handler(update, updateSessionId, frame);
          }),
        ),
      );
      ws.addEventListener("close", () => releaseStartSlot(holders));

      let startedSessionId: string;
      let capabilities: StartedCapabilities;
      try {
        const next = await settledNextSessionPair(agentId);
        const session = await connection.agent.request("session/new", {
          cwd: ".",
          mcpServers: [],
          _meta: {
            platform: {
              mode: SessionMode.Chat,
              type: SessionType.Regular,
              ...(next && pairMeta(next.pair)),
              ...(next?.pair.settings && { settings: next.pair.settings }),
              ...(continuedFrom && { continuedFrom }),
              ...(next && { follows: next.picked ? null : "chat" }),
            },
          },
        });
        startedSessionId = session.sessionId;
        agentForksRef.current = forksSessions;
        capabilities = {
          forks: sessionForksIn(session, forksSessions),
          steering: sessionSteeringIn(session),
        };
        seedStartedSession(agentId, startedSessionId, next?.pair ?? null);
      } catch (err) {
        try {
          ws.close();
        } catch {}
        if (continuedFrom && isInvalidParams(err))
          useStore.getState().dropDraftContinuation(agentId);
        throw err;
      }

      return {
        connection,
        sessionId: startedSessionId,
        isOpen: () => ws.readyState === WebSocket.OPEN,
        settle: (keep) => {
          if (settled) return kept;
          settled = true;
          releaseStartSlot(holders);
          if (continuedFrom) useStore.getState().dropDraftContinuation(agentId);
          kept = keep && ws.readyState === WebSocket.OPEN;
          if (!kept) {
            listening = false;
            return false;
          }
          keepAsLive(
            connection,
            ws,
            agentId,
            startedSessionId,
            continuedFrom,
            capabilities,
          );
          generation = generationRef.current;
          return true;
        },
        finish: () => {
          holders.count -= 1;
          if (holders.count > 0 || kept) return;
          listening = false;
          releaseStartSlot(holders);
          try {
            ws.close();
          } catch {}
        },
      };
    },
    [selectedAgent, makeUpdateHandler, delivery, keepAsLive, releaseStartSlot],
  );

  const beginSession = useCallback((): Promise<StartedSession> => {
    const pending = startInFlightRef.current;
    if (pending) {
      pending.holders.count += 1;
      return pending.promise;
    }
    const holders = { count: 1 };
    const promise = startSession(holders);
    startInFlightRef.current = { holders, promise };
    promise.catch(() => releaseStartSlot(holders));
    return promise;
  }, [startSession, releaseStartSlot]);

  /* UNIT_BOUNDARY_DESCRIPTION: a connection of its own, engaged to one session, for a send whose chat moved to another session before the chat's own connection could carry it. It reports to the delivery tracker only, since the chat no longer shows that session, and it lives until its caller closes it. */
  const engageAside = useCallback(
    async (sid: string): Promise<AsideSession> => {
      if (!selectedAgent) throw new Error("No agent selected");
      const { connection, ws } = await openInitializedConnection(
        selectedAgent,
        withDeliveryTracking(
          delivery,
          confirmingSends(selectedAgent, () => {}),
        ),
      );
      const close = () => {
        try {
          ws.close();
        } catch {}
      };
      try {
        await connection.agent.request("session/resume", {
          sessionId: sid,
          cwd: ".",
          mcpServers: [],
        });
      } catch (err) {
        close();
        throw err;
      }
      return {
        connection,
        sessionId: sid,
        isOpen: () => ws.readyState === WebSocket.OPEN,
        close,
      };
    },
    [selectedAgent, delivery],
  );

  const collectorRef = useRef<{
    sid: string;
    token: string;
    updates: CollectedUpdate[];
  } | null>(null);

  const openConnection = useCallback(async (): Promise<LiveConnection> => {
    const existing = connectionRef.current;
    if (existing && existing.ws.readyState === WebSocket.OPEN) return existing;
    if (!selectedAgent) throw new Error("No agent selected");
    const agentId = selectedAgent;
    const generation = generationRef.current;
    const handler = makeUpdateHandler();
    const { connection, ws, forksSessions } = await openInitializedConnection(
      selectedAgent,
      withDeliveryTracking(
        delivery,
        confirmingSends(selectedAgent, (update, updateSessionId, frame) => {
          if (generation !== generationRef.current) return;
          const collector = collectorRef.current;
          if (
            collector &&
            updateSessionId === collector.sid &&
            frame?.replayFor === collector.token
          ) {
            collector.updates.push({ update, frame });
            return;
          }
          if (
            updateSessionId &&
            useStore.getState().sessionId === updateSessionId
          )
            sessionCache.append(agentId, updateSessionId, {
              update,
              frame: frame ?? {},
            });
          if (frame?.ownEcho) return;
          handler(update, updateSessionId, frame);
        }),
      ),
    );
    if (generation !== generationRef.current) {
      ws.close();
      throw new Error("The session changed while its connection was opening");
    }
    attachCloseHandler(ws);
    connectionRef.current = { connection, ws };
    agentForksRef.current = forksSessions;
    return connectionRef.current;
  }, [selectedAgent, makeUpdateHandler, delivery, attachCloseHandler]);

  const loadChainRef = useRef<Promise<unknown>>(Promise.resolve());
  const idleSessionsRef = useRef(new Map<string, number>());

  const runSessionLoad = useCallback(
    async (sid: string, replayBefore?: string): Promise<Message[]> => {
      const generation = generationRef.current;
      const live = await openConnection();
      const loadToken = crypto.randomUUID();
      const cacheEpoch = selectedAgent
        ? sessionCache.epoch(selectedAgent, sid)
        : 0;
      const base =
        replayBefore === undefined && selectedAgent
          ? sessionCache.whole(selectedAgent, sid)
          : null;
      const collector = {
        sid,
        token: loadToken,
        updates: [] as CollectedUpdate[],
      };
      collectorRef.current = collector;
      let result: unknown;
      try {
        result = await live.connection.agent.request("session/load", {
          sessionId: sid,
          cwd: ".",
          mcpServers: [],
          _meta: {
            platform:
              replayBefore !== undefined
                ? { replayBefore, loadToken }
                : {
                    tail: true,
                    loadToken,
                    ownEchoes: true,
                    ...(base && { since: base.address }),
                  },
          },
        });
      } finally {
        if (collectorRef.current === collector) collectorRef.current = null;
      }
      const platformMeta = (
        result as {
          _meta?: {
            platform?: {
              clipped?: unknown;
              turn?: unknown;
              undelivered?: unknown;
              superseded?: unknown;
              runStarts?: unknown;
              queue?: unknown;
              continuedFrom?: unknown;
              senders?: unknown;
              verdicts?: unknown;
              address?: unknown;
              epochChanged?: unknown;
              gap?: unknown;
            };
          };
        } | null
      )?._meta?.platform;
      if (useStore.getState().sessionId === sid) {
        useStore
          .getState()
          .setHarnessForks(sessionForksIn(result, agentForksRef.current));
        useStore.getState().setSessionSteering(sessionSteeringIn(result));
      }
      const clippedRaw = platformMeta?.clipped;
      const turn = platformReplayTurnMetaSchema.safeParse(platformMeta?.turn);
      const undelivered = platformUndeliveredMetaSchema.safeParse(
        platformMeta?.undelivered,
      );
      const superseded = platformSupersededMetaSchema.safeParse(
        platformMeta?.superseded,
      );
      const runStarts = Array.isArray(platformMeta?.runStarts)
        ? platformMeta.runStarts.filter(
            (at): at is string =>
              platformRunStartsMetaSchema.element.safeParse(at).success,
          )
        : [];
      const queue = platformQueueMetaSchema.safeParse(
        platformMeta?.queue ?? [],
      );
      const senders = platformSendersMetaSchema.safeParse(
        platformMeta?.senders ?? [],
      );
      const verdicts = platformVerdictsMetaSchema.safeParse(
        platformMeta?.verdicts ?? [],
      );
      const continuedFrom = platformContinuedFromSchema.safeParse(
        platformMeta?.continuedFrom,
      );
      const clipped =
        clippedRaw === undefined
          ? null
          : platformClippedReplayMetaSchema.safeParse(clippedRaw);
      const updates: CollectedUpdate[] =
        clipped?.success === true
          ? [
              {
                update: {
                  sessionUpdate: "platform_clipped_replay",
                  ...(clipped.data.older !== undefined
                    ? { older: clipped.data.older }
                    : {}),
                },
                frame: {},
              },
              ...collector.updates,
            ]
          : collector.updates;
      const catchUp = platformCatchUpMetaSchema.safeParse({
        address: platformMeta?.address,
        epochChanged: platformMeta?.epochChanged,
        gap: platformMeta?.gap,
      });
      const caughtUp =
        base !== null &&
        catchUp.success &&
        catchUp.data.epochChanged !== true &&
        catchUp.data.gap !== true;
      const lines = caughtUp ? [...base.lines, ...updates] : updates;
      if (selectedAgent && generation === generationRef.current) {
        if (replayBefore === undefined)
          sessionCache.replace(selectedAgent, sid, lines, cacheEpoch);
        else
          sessionCache.prependPage(selectedAgent, sid, replayBefore, updates);
      }
      const settled = projectLines(lines, {
        turnInFlight: turn.success && turn.data.inFlight,
        superseded: superseded.success ? superseded.data : [],
      });
      const localKey = selectedAgent ? draftKey(selectedAgent, sid) : null;
      const recorded =
        localKey === null || replayBefore !== undefined
          ? []
          : readUndelivered(localKey);
      const known = new Set([
        ...(queue.success ? queue.data : []).map((q) => q.promptId),
        ...(undelivered.success ? undelivered.data : []).map((u) => u.id),
      ]);
      const held = heldStillUndelivered(
        recorded,
        settled,
        superseded.success ? superseded.data : [],
      ).filter((r) => !known.has(r.id));
      if (localKey !== null)
        for (const r of recorded)
          if (!held.includes(r)) forgetUndelivered(localKey, r.id);
      const replayed = appendInterruptedNotice(
        appendUndelivered(
          replayBefore === undefined
            ? withWorkingReply(settled, turn.success && turn.data.inFlight)
            : settled,
          [
            ...(undelivered.success ? undelivered.data : []),
            ...held.filter((r) => r.reason !== SENDING_REASON),
          ],
        ),
        turn.success ? turn.data : undefined,
      );
      if (replayBefore === undefined && generation === generationRef.current) {
        useStore
          .getState()
          .setRunStarts([
            ...new Set([...useStore.getState().runStarts, ...runStarts]),
          ]);
        if (selectedAgent)
          sessionCache.keepQueue(
            selectedAgent,
            sid,
            queue.success ? queue.data : [],
          );
        useStore.getState().setQueuedPrompts(queue.success ? queue.data : []);
        useStore
          .getState()
          .setLastOutputAt(
            lastOutputAtOf(updates, useStore.getState().lastOutputAt),
          );
        const commands = lastReportedCommands(collector.updates);
        if (commands) useStore.getState().setReportedCommands(sid, commands);
        useStore.getState().setTurnRunning(turn.success && turn.data.inFlight);
        useStore.getState().setAttribution({
          senders: senders.success ? senders.data : [],
          verdicts: verdicts.success ? verdicts.data : [],
          turnSender:
            turn.success && turn.data.inFlight
              ? (turn.data.sender ?? null)
              : null,
        });
        useStore
          .getState()
          .setContinuedFrom(continuedFrom.success ? continuedFrom.data : null);
        if (
          turn.success &&
          !turn.data.inFlight &&
          queue.success &&
          queue.data.length === 0
        )
          idleSessionsRef.current.set(sid, Date.now());
        else idleSessionsRef.current.delete(sid);
        bindEngagement(sid);
        pendingReloadRef.current = null;
        setState("live");
      }
      return replayed;
    },
    [openConnection, bindEngagement, selectedAgent],
  );

  const loadSessionHistory = useCallback(
    (sid: string, replayBefore?: string): Promise<Message[]> => {
      const run = (): Promise<Message[]> => runSessionLoad(sid, replayBefore);
      const chained = loadChainRef.current.then(run, run);
      loadChainRef.current = chained.catch(() => {});
      return chained;
    },
    [runSessionLoad],
  );

  const ensureInner = useCallback(async (): Promise<LiveSession | null> => {
    if (!selectedAgent) return null;
    const generation = generationRef.current;

    const pendingReload = pendingReloadRef.current;
    const reloadSid = pendingReload ? useStore.getState().sessionId : null;

    const live = await openConnection();
    if (generation !== generationRef.current) {
      try {
        live.ws.close();
      } catch {}
      return null;
    }

    if (reloadSid) {
      if (pendingReload === "channel-dropped") setState("reloading");
      let fresh: Message[];
      try {
        fresh = await loadSessionHistory(reloadSid);
      } catch (e) {
        const unstored = unstoredSessionPrompts(e);
        if (unstored === null) throw e;
        await useStore.getState().reopenUnstoredSession(reloadSid, unstored);
        return null;
      }
      if (useStore.getState().sessionId !== reloadSid) return null;
      setMessages((prev) => mergeLocalFailures(fresh, prev));
    }

    const engagedSessionId = await engage(live.connection);
    if (!engagedSessionId || generation !== generationRef.current) return null;
    setState("live");
    return {
      connection: live.connection,
      sessionId: engagedSessionId,
      isOpen: () => live.ws.readyState === WebSocket.OPEN,
    };
  }, [selectedAgent, openConnection, loadSessionHistory, engage, setMessages]);

  const ensureLive = useCallback((): Promise<LiveSession | null> => {
    if (!ensureInFlightRef.current) {
      const inFlight = ensureInner().finally(() => {
        if (ensureInFlightRef.current === inFlight) {
          ensureInFlightRef.current = null;
        }
      });
      ensureInFlightRef.current = inFlight;
    }
    return ensureInFlightRef.current;
  }, [ensureInner]);

  useEffect(() => {
    reconnectFnRef.current = () => {
      if (!isMountedRef.current) return;
      if (!operableRef.current) return;
      const sid = useStore.getState().sessionId;
      const inst = useStore.getState().selectedAgent;
      if (!sid || inst !== selectedAgent) return;
      if (reconnectTimerRef.current) return;

      const attempt = reconnectAttemptRef.current;
      const delay =
        RECONNECT_DELAYS[Math.min(attempt, RECONNECT_DELAYS.length - 1)];
      reconnectAttemptRef.current = attempt + 1;
      setState("reconnecting");

      reconnectTimerRef.current = setTimeout(reconnect, delay);
    };
    const reconnect = async () => {
      reconnectTimerRef.current = null;
      if (!isMountedRef.current || !operableRef.current) return;
      const currentSid = useStore.getState().sessionId;
      const currentInst = useStore.getState().selectedAgent;
      if (!currentSid || currentInst !== selectedAgent) return;
      try {
        await ensureLive();
        reconnectAttemptRef.current = 0;
      } catch {
        reconnectFnRef.current?.();
      }
    };
    reconnectNowRef.current = reconnect;
  }, [selectedAgent, ensureLive]);

  /* UNIT_BOUNDARY_DESCRIPTION: a reconnect waiting out its backoff runs at once
   * when the tab comes back to the front. A background tab throttles its timers
   * and its failed attempts push the backoff up, while the person who looks at
   * the chat again is the one waiting for it. */
  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible") return;
      if (!reconnectTimerRef.current) return;
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
      reconnectAttemptRef.current = 0;
      void reconnectNowRef.current?.();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () =>
      document.removeEventListener("visibilitychange", onVisibilityChange);
  }, []);

  useEffect(() => {
    reconnectAttemptRef.current = 0;
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, [sessionId, selectedAgent]);

  useEffect(() => {
    if (!selectedAgent || !sessionId || liveBlocked || !agentOperable) return;
    if (sessionMode === SessionMode.Terminal) return;
    ensureLive().catch(() => {});
  }, [
    selectedAgent,
    sessionId,
    sessionMode,
    liveBlocked,
    agentOperable,
    ensureLive,
  ]);

  const reset = useCallback(() => {
    connectionRef.current?.ws.close();
    connectionRef.current = null;
    clearEngagement();
    pendingReloadRef.current = null;
    generationRef.current += 1;
    ensureInFlightRef.current = null;
    startInFlightRef.current = null;
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    reconnectAttemptRef.current = 0;
    setState("idle");
  }, [clearEngagement]);

  useEffect(() => {
    if (sessionId && sessionMode !== SessionMode.Terminal) return;
    reset();
  }, [sessionId, sessionMode, reset]);

  const runtimeIdle = useCallback((sid: string): boolean => {
    const answeredAt = idleSessionsRef.current.get(sid);
    if (answeredAt === undefined) return false;
    if (Date.now() - answeredAt <= REPLAY_IDLE_WINDOW_MS) return true;
    idleSessionsRef.current.delete(sid);
    return false;
  }, []);

  const clearRuntimeIdle = useCallback((sid: string): void => {
    idleSessionsRef.current.delete(sid);
  }, []);

  const liveBlockedRef = useRef(liveBlocked);
  liveBlockedRef.current = liveBlocked;

  const retry = useCallback(() => {
    if (liveBlockedRef.current || ensureInFlightRef.current) return;
    reconnectAttemptRef.current = 0;
    ensureLive().catch(() => {});
  }, [ensureLive]);

  const reloadOnFreshChannel = useCallback(() => {
    const stale = connectionRef.current;
    connectionRef.current = null;
    clearEngagement();
    generationRef.current += 1;
    ensureInFlightRef.current = null;
    pendingReloadRef.current = "load-error-cleared";
    stale?.ws.close();
    ensureLive().catch(() => {
      pendingReloadRef.current = null;
      ensureLive().catch(() => reconnectFnRef.current?.());
    });
  }, [clearEngagement, ensureLive]);

  return {
    state,
    retry,
    reloadOnFreshChannel,
    ensureLive,
    engageAside,
    beginSession,
    loadSessionHistory,
    runtimeIdle,
    clearRuntimeIdle,
    connectionRef,
    reset,
  };
}

function isInvalidParams(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    err.code === -32602
  );
}
