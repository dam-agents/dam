import { SessionMode } from "api-server-api";

import { queryClient } from "../../../query-client.js";
import { useStore } from "../../../store.js";
import type { Message } from "../../../types.js";
import { isConnectionClosed } from "../../acp/close-race.js";
import {
  failQueuedOnDisconnect,
  hasStreamingAssistant,
} from "../../acp/session-projection.js";
import type { AcpUpdate, UpdateHandler } from "../../acp/types.js";
import { RECONNECT_DELAYS, reconnectDelay } from "../../acp/utils.js";
import { acpSessionsKeys } from "../api/keys.js";
import { harnessOfSession } from "../api/session-pair.js";
import { draftKey } from "./draft-key.js";
import {
  type FollowedConversation,
  followUpdate,
  keepReplyIds,
  NO_CONVERSATION,
  ownEchoLines,
} from "./followed-conversation.js";
import { createFollowerSends, type SentPrompt } from "./follower-sends.js";
import { lastTurnFailed } from "./project-lines.js";
import {
  confirmingSends,
  createPromptDelivery,
  withDeliveryTracking,
} from "./prompt-delivery.js";
import {
  type CachedLine,
  sessionCache,
  wholeLines,
  withOlderPage,
} from "./session-cache.js";
import {
  loadedConversation,
  loadedLines,
  readLoadAnswer,
} from "./session-load.js";
import { sessionLoadRequest, sessionNewRequest } from "./session-requests.js";
import {
  dismissSettledPermission,
  settledToolCallOf,
} from "./settled-permission.js";
import type { MemberChannel, SharedConnection } from "./shared-connection.js";
import {
  settleStoppedReplies,
  STOP_SETTLE_MS,
  stoppingReplies,
} from "./stop-queue.js";
import { forgetUndelivered, readUndelivered } from "./undelivered-store.js";

export type { SentPrompt } from "./follower-sends.js";

export type FollowTarget =
  | { agentId: string; sessionId: string }
  | {
      agentId: string;
      sessionId: null;
      start: { platform: Record<string, unknown> };
    };

export type FollowerStatus =
  "unstarted" | "loading" | "live" | "reconnecting" | "failed" | "closed";

export interface FollowerSnapshot extends FollowedConversation {
  sessionId: string | null;
  waitingApproval: boolean;
  status: FollowerStatus;
}

export interface SessionFollower {
  readonly ready: Promise<void>;
  snapshot: () => FollowerSnapshot;
  send: (text: string) => Promise<SentPrompt>;
  stop: () => Promise<void>;
  loadOlder: (before: string) => Promise<Message[]>;
  close: () => void;
}

class FollowerClosedError extends Error {
  readonly name = "FollowerClosedError";
}

function startsTurnOf(update: AcpUpdate): string | null {
  if (update.sessionUpdate === "platform_turn_started")
    return update.promptId ?? null;
  return update.sessionUpdate === "platform_prompt_started"
    ? update.promptId
    : null;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Follows one Session outside the chat view, over
 * a connection it shares with the other followers of its page, while the
 * chat shows any other Session; it owns no React state and reads nothing of
 * the chat's. It is built from the chat's own parts: the load with the chat's
 * metadata and a catch-up from the Address of its last whole line, the
 * chat's projection, the runtime's turn and queue notifications, and a send
 * that is a chat prompt with a prompt id and a Send Record.
 *
 * A conversation with no Session yet starts it with its first send, from the
 * platform metadata the server chose, and two quick first sends start one
 * Session. No load reads it before the runtime has its first prompt, since a
 * load can retire a Session that holds none, and its socket stays until that
 * prompt went out. The runtime does not echo a prompt that starts at once to
 * the socket that sent it, so the follower keeps that echo itself when the
 * turn starts, at the turn's time. A send not confirmed when the socket
 * dropped goes again under its prompt id once a new socket is open, so the
 * runtime runs it once. While the socket is down the follower keeps what it
 * shows, and fails only when the reconnect gives up or the Session cannot be
 * loaded.
 *
 * Stop waits until the sends already on their way run, started or waiting
 * behind a running reply, because a cancel reaches the harness and not the
 * runtime's queue; then it cancels the running turn and leaves the queue to
 * run. A permission request that the runtime sends this follower's socket
 * sets `waitingApproval` until its tool call moves on or its turn ends, and a
 * new socket is asked again for the ones the runtime still holds. The
 * follower never answers one, and the chat's own bookkeeping of requests
 * cannot clear it.
 */
export function followSession(
  connection: SharedConnection,
  target: FollowTarget,
  onChange: (snapshot: FollowerSnapshot) => void,
): SessionFollower {
  const { agentId } = connection;
  const startPlatform: Record<string, unknown> =
    target.sessionId === null ? target.start.platform : {};
  let sessionId: string | null = target.sessionId;
  let conversation: FollowedConversation = NO_CONVERSATION;
  let lines: CachedLine[] = [];
  let status: FollowerStatus = sessionId === null ? "unstarted" : "loading";
  let closed = false;
  let loadedOnce = sessionId === null;
  let loadRetries = 0;
  let loadChain: Promise<unknown> = Promise.resolve();
  let starting: Promise<string> | null = null;
  let unprompted = false;
  const collectors = new Map<string, CachedLine[]>();
  const cursors = new Set<string>();
  const approvals = new Set<string>();
  const unrun = new Set<Promise<void>>();
  let releaseStart: () => void = () => {};
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const delivery = createPromptDelivery();

  const harnessOf = (sid: string): string | undefined => {
    const startHarness = startPlatform.harness;
    return (
      harnessOfSession(agentId, sid, false) ??
      (typeof startHarness === "string" ? startHarness : undefined)
    );
  };

  const sends = createFollowerSends({
    agentId,
    channel: {
      live: () => channel.live(),
      nextOpen: () => channel.nextOpen(),
      isOpen: () => channel.isOpen(),
    },
    delivery,
    closed: () => closed,
    entered: (promptId) =>
      conversation.messages.some((m) => m.role === "user" && m.id === promptId),
    waits: (promptId) =>
      conversation.queue.some((q) => q.promptId === promptId),
    harnessOf,
  });

  let settleReady: (err?: unknown) => void = () => {};
  const ready = new Promise<void>((resolve, reject) => {
    settleReady = (err) => {
      settleReady = () => {};
      if (err === undefined) resolve();
      else reject(err);
    };
  });
  ready.catch(() => {});
  if (loadedOnce) settleReady();

  const snapshotOf = (): FollowerSnapshot => ({
    ...conversation,
    sessionId,
    waitingApproval: approvals.size > 0,
    status,
  });
  let current = snapshotOf();
  const changed = () => {
    if (closed) return;
    current = snapshotOf();
    onChange(current);
  };

  const later = (run: () => void, ms: number) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (!closed) run();
    }, ms);
    timers.add(timer);
  };

  const noteCursors = (messages: readonly Message[]) => {
    for (const m of messages)
      if (m.loadOlderBefore !== undefined) cursors.add(m.loadOlderBefore);
  };

  const serially = <T>(run: () => Promise<T>): Promise<T> => {
    const next = loadChain.then(run, run);
    loadChain = next.catch(() => {});
    return next;
  };

  const settleApprovals = (update: AcpUpdate) => {
    if (update.sessionUpdate === "platform_turn_ended") approvals.clear();
    const settled = settledToolCallOf(update);
    if (settled !== null) approvals.delete(settled);
  };

  const echoOwnPrompt = (update: AcpUpdate, at: string | undefined) => {
    const promptId = startsTurnOf(update);
    if (promptId === null) return;
    if (conversation.messages.some((m) => m.id === promptId)) return;
    const prompt = sends.promptOf(promptId);
    if (prompt === undefined) return;
    const echo = ownEchoLines(promptId, prompt, at ?? new Date().toISOString());
    for (const line of echo) {
      lines.push(line);
      conversation = followUpdate(conversation, line.update, line.frame);
    }
  };

  const receive: UpdateHandler = withDeliveryTracking(
    delivery,
    confirmingSends(agentId, (update, _sessionId, frame = {}) => {
      if (closed) return;
      if (frame.replayFor !== undefined) {
        collectors.get(frame.replayFor)?.push({ update, frame });
        return;
      }
      echoOwnPrompt(update, frame.at);
      lines.push({ update, frame });
      dismissSettledPermission(update);
      settleApprovals(update);
      if (update.sessionUpdate === "platform_session_reset") {
        lines = [];
        void reload();
        return;
      }
      if (
        update.sessionUpdate === "platform_prompt_accepted" ||
        update.sessionUpdate === "platform_prompt_started"
      )
        unprompted = false;
      const replying =
        conversation.turnRunning ||
        hasStreamingAssistant(conversation.messages);
      conversation = followUpdate(conversation, update, frame);
      if (update.sessionUpdate === "platform_prompt_accepted") {
        const behind = update.queued && update.steered !== true && replying;
        sends.accepted(update.promptId, behind);
        if (behind || update.steered === true) sends.running(update.promptId);
      }
      if (update.sessionUpdate === "platform_prompt_started") {
        sends.accepted(update.promptId, false);
        sends.running(update.promptId);
      }
      changed();
    }),
  );

  const loadNow = async (): Promise<void> => {
    if (closed || sessionId === null) return;
    const sid = sessionId;
    const live = await channel.live();
    const loadToken = crypto.randomUUID();
    const base =
      lines.length > 0 ? wholeLines(lines) : sessionCache.whole(agentId, sid);
    const replayed: CachedLine[] = [];
    collectors.set(loadToken, replayed);
    let result: unknown;
    try {
      result = await live.agent.request(
        "session/load",
        sessionLoadRequest(sid, {
          loadToken,
          ...(base && { since: base.address }),
        }),
      );
    } finally {
      collectors.delete(loadToken);
    }
    if (closed) return;
    const answer = readLoadAnswer(result);
    const loaded = loadedLines(answer, replayed, base).lines;
    const key = draftKey(agentId, sid);
    const recorded = readUndelivered(key);
    const { messages, held } = loadedConversation(loaded, answer, {
      page: false,
      recorded,
    });
    for (const r of recorded)
      if (!held.includes(r)) forgetUndelivered(key, r.id);
    const turnRunning = answer.turn?.inFlight === true;
    lines = loaded;
    conversation = {
      messages: keepReplyIds(conversation.messages, messages),
      queue: answer.queue ?? [],
      turnRunning,
      turnFailed: !turnRunning && lastTurnFailed(loaded),
    };
    if (!turnRunning) approvals.clear();
    noteCursors(messages);
    status = "live";
    loadRetries = 0;
    loadedOnce = true;
    settleReady();
    useStore.getState().dropPermissionsFromClosedChannels();
    changed();
    for (const record of held) sends.resend(sid, record);
  };

  function reload(): Promise<void> {
    return serially(loadNow).catch((err: unknown) => {
      if (closed) return;
      if (!loadedOnce) settleReady(err);
      if (isConnectionClosed(err) || !channel.isOpen()) return;
      if (loadRetries >= RECONNECT_DELAYS.length) {
        status = "failed";
        changed();
        return;
      }
      later(() => void reload(), reconnectDelay(loadRetries));
      loadRetries += 1;
    });
  }

  const channel: MemberChannel = connection.join({
    update: receive,
    permission: (toolCallId) => {
      if (closed) return;
      approvals.add(toolCallId);
      changed();
    },
    opened: () => {
      if (sessionId === null || unprompted) return;
      approvals.clear();
      void reload();
    },
    dropped: () => {
      if (closed) return;
      if (sessionId !== null && status !== "failed") status = "reconnecting";
      changed();
    },
    unreachable: () => {
      if (closed || sessionId === null) return;
      status = "failed";
      conversation = {
        ...conversation,
        messages: failQueuedOnDisconnect(conversation.messages),
      };
      changed();
    },
    ended: () => {
      if (closed) return;
      settleReady(new FollowerClosedError("The agent's access was revoked"));
      status = "closed";
      changed();
    },
  });

  if (sessionId !== null) {
    channel.follow(sessionId);
    channel.live().catch((err: unknown) => {
      if (!loadedOnce) settleReady(err);
    });
  }

  const startSession = async (): Promise<string> => {
    releaseStart = channel.hold();
    try {
      const live = await channel.live();
      const session = await live.agent.request(
        "session/new",
        sessionNewRequest({ mode: SessionMode.Chat, ...startPlatform }),
      );
      sessionId = session.sessionId;
      unprompted = true;
      channel.follow(session.sessionId);
      if (closed) throw new FollowerClosedError("The conversation was closed");
      status = "live";
      void queryClient.invalidateQueries({
        queryKey: acpSessionsKeys.agent(agentId),
      });
      changed();
      return session.sessionId;
    } catch (err) {
      releaseStart();
      throw err;
    }
  };

  const started = (): Promise<string> => {
    if (sessionId !== null) return Promise.resolve(sessionId);
    if (starting === null) {
      const attempt = startSession();
      starting = attempt;
      attempt.catch(() => {
        if (starting === attempt) starting = null;
      });
    }
    return starting;
  };

  const send = async (text: string): Promise<SentPrompt> => {
    if (closed) throw new FollowerClosedError("The conversation was closed");
    if (!text) throw new Error("A message needs text");
    let running: () => void = () => {};
    const mark = new Promise<void>((resolve) => {
      running = resolve;
    });
    unrun.add(mark);
    void mark.then(() => unrun.delete(mark));
    try {
      return await sends.send(await started(), text, {
        issued: () => releaseStart(),
        running,
      });
    } catch (err) {
      running();
      throw err;
    } finally {
      releaseStart();
    }
  };

  const stop = async (): Promise<void> => {
    await Promise.all([...unrun]);
    if (closed || sessionId === null) return;
    const sid = sessionId;
    const live = await channel.live();
    await live.agent.notify("session/cancel", { sessionId: sid });
    const stopping = stoppingReplies(conversation.messages);
    later(() => {
      conversation = {
        ...conversation,
        messages: settleStoppedReplies(conversation.messages, stopping),
      };
      changed();
    }, STOP_SETTLE_MS);
  };

  const loadPage = async (sid: string, before: string): Promise<Message[]> => {
    const live = await channel.live();
    const loadToken = crypto.randomUUID();
    const replayed: CachedLine[] = [];
    collectors.set(loadToken, replayed);
    let result: unknown;
    try {
      result = await live.agent.request(
        "session/load",
        sessionLoadRequest(sid, { loadToken, replayBefore: before }),
      );
    } finally {
      collectors.delete(loadToken);
    }
    if (closed) return [];
    const answer = readLoadAnswer(result);
    const { updates } = loadedLines(answer, replayed, null);
    const { messages: page } = loadedConversation(updates, answer, {
      page: true,
      recorded: [],
    });
    lines = withOlderPage(lines, before, updates);
    conversation = {
      ...conversation,
      messages: [
        ...page,
        ...conversation.messages.filter((m) => m.loadOlderBefore !== before),
      ],
    };
    cursors.delete(before);
    noteCursors(page);
    changed();
    return page;
  };

  const loadOlder = async (before: string): Promise<Message[]> => {
    if (closed || sessionId === null) return [];
    if (!cursors.has(before))
      throw new Error("This conversation has no older page at that cursor");
    const sid = sessionId;
    try {
      return await serially(() => loadPage(sid, before));
    } catch (err) {
      if (!closed) void reload();
      throw err;
    }
  };

  const close = () => {
    if (closed) return;
    closed = true;
    status = "closed";
    current = snapshotOf();
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
    sends.closeAll();
    delivery.cancelAll();
    settleReady(new FollowerClosedError("The conversation was closed"));
    releaseStart();
    if (starting === null) channel.leave();
    else void starting.catch(() => {}).finally(() => channel.leave());
  };

  return {
    ready,
    snapshot: () => current,
    send,
    stop,
    loadOlder,
    close,
  };
}
