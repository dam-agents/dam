import { sessionNoticeSchema, type Session } from "agent-runtime-api";

import { agentServiceWsClient } from "../../../core/agent-service-client.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: One connection to one agent's runtime, carrying
 * both halves of the pull design — the watch that says "re-read" and the read
 * it triggers. They share a socket because a notice is always followed by a
 * read, and a connection per read costs a handshake on every turn of every
 * awake agent.
 */
export interface WatchedSessionList {
  sessions: Session[];
  incomplete: boolean;
}

export interface SessionSubscription {
  close(): void;
  listSessions(): Promise<WatchedSessionList>;
}

export interface SessionWatchClient {
  watchAgent(
    agentId: string,
    onNotice: () => void,
    onEnd: () => void,
  ): SessionSubscription;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: A live watch's read is bounded so a runtime that
 * stops answering cannot leave a capture waiting until the watch is released.
 *
 * A socket error on a live watch is an end, like a procedure error or a stop.
 * tRPC reports an error the same way whether the socket failed to open or
 * failed after it opened. The tRPC client keeps every failed reconnect
 * attempt, about 50 KB each, in memory until a connect succeeds or the client
 * is closed. A runtime that stays unreachable for hours made the lease holder
 * grow by gigabytes. Ending the watch closes the client, and the watcher holds
 * the Agent again after its backoff, with a fresh read. A socket that closes
 * without an error is still not an end: tRPC sends the subscription again.
 */
const READ_TIMEOUT_MS = 10_000;

export function createSessionWatchClient(
  namespace: string,
  log: (message: string) => void,
  webSocket?: typeof WebSocket,
): SessionWatchClient {
  return {
    watchAgent(agentId, onNotice, onEnd) {
      const { wsClient, client } = agentServiceWsClient(agentId, namespace, {
        webSocket,
        onError: () => {
          log(`session watch errored for ${agentId}`);
          onEnd();
        },
      });
      const subscription = client.sessions.watch.subscribe(undefined, {
        onData: (raw) => {
          if (!sessionNoticeSchema.safeParse(raw).success) {
            log(`dropped unknown session notice from ${agentId}`);
            return;
          }
          onNotice();
        },
        onError: () => {
          log(`session watch dropped for ${agentId}`);
          onEnd();
        },
        onStopped: () => {
          log(`session watch stopped for ${agentId}`);
          onEnd();
        },
      });

      return {
        listSessions: async () => {
          const page = await client.sessions.list.query(undefined, {
            signal: AbortSignal.timeout(READ_TIMEOUT_MS),
          });
          return { sessions: page.sessions, incomplete: !!page.incomplete };
        },
        close() {
          subscription.unsubscribe();
          wsClient.close();
        },
      };
    },
  };
}
