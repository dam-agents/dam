import type { ClientConnection } from "@agentclientprotocol/sdk";

import { openInitializedConnection } from "../../acp/acp.js";
import type { UpdateHandler } from "../../acp/types.js";
import { RECONNECT_DELAYS, reconnectDelay } from "../../acp/utils.js";
import { isAccessRevokedClose } from "../../agents/lib/access-revoked.js";

export interface ConnectionMember {
  update: UpdateHandler;
  permission: (toolCallId: string) => void;
  opened: () => void;
  dropped: () => void;
  unreachable: () => void;
  ended: () => void;
}

export interface MemberChannel {
  follow: (sessionId: string) => void;
  live: () => Promise<ClientConnection>;
  nextOpen: () => Promise<ClientConnection>;
  isOpen: () => boolean;
  hold: () => () => void;
  leave: () => void;
}

export interface SharedConnection {
  readonly agentId: string;
  join: (member: ConnectionMember) => MemberChannel;
}

interface Socket {
  connection: ClientConnection;
  ws: WebSocket;
}

interface MemberState {
  sessionId: string | null;
  waiters: {
    resolve: (connection: ClientConnection) => void;
    reject: (err: Error) => void;
  }[];
}

class ConnectionEndedError extends Error {
  readonly name = "ConnectionEndedError";
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: One ACP connection to an agent that several
 * followers share, each following one Session, so a page frame holds one
 * socket however many of its conversations it follows. The connection is
 * not passive: the runtime counts the owner as watching each Session a
 * member follows and asks it for that Session's permissions. Frames, and the
 * permission requests that arrive on this socket, go to the members by the
 * Session they name. A dropped socket comes back with the chat's backoff, at
 * once when the tab comes back to the front, and never after the agent's
 * access was revoked; every member hears of each new socket to load its
 * Session again, and hears once per outage when the backoff has run out
 * without one, while the attempts go on at its longest delay. A member that
 * leaves while others stay has the socket replaced, since a socket never
 * stops watching a Session it once followed, so the runtime reports that
 * Session's approvals as unwatched again; the replacement waits while a
 * member holds the socket for a Session it is starting, whose answer would
 * otherwise be lost. The last member to leave closes it, and members that
 * leave together replace nothing.
 */
export function createSharedConnection(
  agentId: string,
  opts: { operable?: () => boolean } = {},
): SharedConnection {
  const operable = opts.operable ?? (() => true);
  const members = new Map<ConnectionMember, MemberState>();
  let socket: Socket | null = null;
  let retiring: Socket | null = null;
  let opening: Promise<ClientConnection> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let attempt = 0;
  let ended = false;
  let holds = 0;
  let replaceWanted = false;
  let toldUnreachable = false;

  const isOpen = () => socket?.ws.readyState === WebSocket.OPEN;
  const everyMember = () => [...members.keys()];

  const route: UpdateHandler = (update, sessionId, frame) => {
    for (const [member, state] of [...members])
      if (state.sessionId === sessionId)
        member.update(update, sessionId, frame);
  };

  const routePermission = (request: {
    sessionId: string;
    toolCallId: string;
  }) => {
    for (const [member, state] of [...members])
      if (state.sessionId === request.sessionId)
        member.permission(request.toolCallId);
  };

  const clearTimer = () => {
    if (timer === null) return;
    clearTimeout(timer);
    timer = null;
  };

  const closeRetiring = () => {
    const stale = retiring;
    retiring = null;
    try {
      stale?.ws.close();
    } catch {}
  };

  const onVisible = () => {
    if (document.visibilityState !== "visible" || timer === null) return;
    clearTimer();
    attempt = 0;
    void open().catch(() => {});
  };

  const settleWaiters = (outcome: ClientConnection | Error) => {
    for (const state of members.values()) {
      const waiting = state.waiters;
      state.waiters = [];
      for (const w of waiting)
        if (outcome instanceof Error) w.reject(outcome);
        else w.resolve(outcome);
    }
  };

  const scheduleReconnect = () => {
    if (timer !== null || opening !== null || ended || members.size === 0)
      return;
    if (attempt >= RECONNECT_DELAYS.length && !toldUnreachable) {
      toldUnreachable = true;
      for (const member of everyMember()) member.unreachable();
    }
    const delay = reconnectDelay(attempt);
    attempt += 1;
    timer = setTimeout(() => {
      timer = null;
      if (!operable()) {
        scheduleReconnect();
        return;
      }
      void open().catch(() => {});
    }, delay);
  };

  const closed = (ws: WebSocket, event: CloseEvent) => {
    if (socket?.ws !== ws) return;
    socket = null;
    for (const member of everyMember()) member.dropped();
    if (isAccessRevokedClose(event.code)) {
      ended = true;
      settleWaiters(new ConnectionEndedError("The agent's access was revoked"));
      for (const member of everyMember()) member.ended();
      return;
    }
    scheduleReconnect();
  };

  function open(): Promise<ClientConnection> {
    if (socket && isOpen()) return Promise.resolve(socket.connection);
    if (ended) return Promise.reject(new ConnectionEndedError("Ended"));
    if (opening) return opening;
    clearTimer();
    const attemptOpen = openInitializedConnection(agentId, route, {
      onPermission: routePermission,
    }).then(
      ({ connection, ws }) => {
        opening = null;
        if (members.size === 0) {
          ws.close();
          throw new ConnectionEndedError("Nobody follows a Session here");
        }
        closeRetiring();
        socket = { connection, ws };
        ws.addEventListener("close", (event) => closed(ws, event));
        attempt = 0;
        toldUnreachable = false;
        settleWaiters(connection);
        for (const member of everyMember()) member.opened();
        return connection;
      },
      (err: unknown) => {
        opening = null;
        if (retiring !== null) {
          closeRetiring();
          for (const member of everyMember()) member.dropped();
        }
        scheduleReconnect();
        throw err;
      },
    );
    opening = attemptOpen;
    return attemptOpen;
  }

  const replaceSocket = () => {
    if (members.size === 0 || socket === null || retiring !== null) return;
    if (holds > 0) {
      replaceWanted = true;
      return;
    }
    replaceWanted = false;
    retiring = socket;
    socket = null;
    void open().catch(() => {});
  };

  const join = (member: ConnectionMember): MemberChannel => {
    if (members.size === 0)
      document.addEventListener("visibilitychange", onVisible);
    const state: MemberState = { sessionId: null, waiters: [] };
    members.set(member, state);
    if (socket && isOpen())
      queueMicrotask(() => {
        if (members.has(member)) member.opened();
      });
    return {
      follow: (sessionId) => {
        state.sessionId = sessionId;
      },
      live: open,
      nextOpen: () => {
        if (socket && isOpen()) return Promise.resolve(socket.connection);
        if (ended) return Promise.reject(new ConnectionEndedError("Ended"));
        scheduleReconnect();
        return new Promise((resolve, reject) =>
          state.waiters.push({ resolve, reject }),
        );
      },
      isOpen,
      hold: () => {
        holds += 1;
        let released = false;
        return () => {
          if (released) return;
          released = true;
          holds -= 1;
          if (holds === 0 && replaceWanted) queueMicrotask(replaceSocket);
        };
      },
      leave: () => {
        if (!members.delete(member)) return;
        for (const w of state.waiters)
          w.reject(new ConnectionEndedError("Left the connection"));
        state.waiters = [];
        if (members.size === 0) {
          document.removeEventListener("visibilitychange", onVisible);
          clearTimer();
          attempt = 0;
          toldUnreachable = false;
          replaceWanted = false;
          const last = socket;
          socket = null;
          closeRetiring();
          try {
            last?.ws.close();
          } catch {}
          return;
        }
        const stillFollowed = [...members.values()].some(
          (s) => s.sessionId === state.sessionId,
        );
        if (state.sessionId === null || stillFollowed) return;
        queueMicrotask(replaceSocket);
      },
    };
  };

  return { agentId, join };
}
