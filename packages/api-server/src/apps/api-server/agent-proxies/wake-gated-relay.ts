import { WebSocketServer, WebSocket } from "ws";
import { match } from "ts-pattern";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { AgentsRepository } from "../../../modules/agents/infrastructure/agents-repository.js";
import { isAgentWakeTimeoutError } from "../../../modules/agents/index.js";
import { addUpgradeSecurityHeaders, type RelayActor } from "./upgrade.js";
import { keepAlive } from "./heartbeat.js";
import {
  createSendStallWatch,
  SEND_STALL_CLOSE_CODE,
  SEND_STALL_REASON,
} from "./send-stall.js";
import { holdStartOf, readyOrAnswering } from "./ready-or-answering.js";
import {
  createRequestSpans,
  startHoldSpan,
  type WatchedMethod,
} from "./relay-spans.js";
import type { SessionPresence } from "./session-presence.js";

const DEFAULT_PENDING_BUFFER_MAX_BYTES = 1024 * 1024;

export function sanitizeCloseCode(code: number): number {
  if (
    code === 1000 ||
    (code >= 1001 &&
      code <= 1014 &&
      code !== 1004 &&
      code !== 1005 &&
      code !== 1006)
  )
    return code;
  if (code >= 3000 && code <= 4999) return code;
  return 1011;
}

function wakeFailureReason(err: unknown): string {
  return isAgentWakeTimeoutError(err)
    ? `agent not ready: ${err.failure.kind}`
    : "agent unavailable";
}

export type PresenceHold =
  | { when: "none" }
  | { when: "connect" | "open"; port: Pick<SessionPresence, "acquire"> };

export type ClientFrameGate = (
  client: WebSocket,
  data: Buffer,
  isBinary: boolean,
) => Buffer | null;

export interface ActivityTick {
  everyMs: number;
  tick: (agentId: string) => void;
}

export interface WakeGatedRelay {
  handleUpgrade(
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    agentId: string,
    actor: RelayActor,
  ): void;
  close(): void;
}

export interface RelayConnectionHooks {
  refuse?: () => Promise<string | null>;
  onClientMessage?: (
    data: Buffer,
    isBinary: boolean,
    live: boolean,
    forward: (data: Buffer | string, isBinary: boolean) => boolean,
  ) => void;
  onUpstreamMessage?: (data: Buffer, isBinary: boolean) => void;
  onClose?: () => void;
}

export interface WakeGatedRelayOptions {
  name: string;
  repo: Pick<AgentsRepository, "peekCached">;
  upstreamBase: (agentId: string) => string;
  upstreamPath: (
    agentId: string,
    req: IncomingMessage,
    actor: RelayActor,
  ) => string;
  ensureReady: (agentId: string, req: IncomingMessage) => Promise<void> | null;
  bufferMaxBytes?: number;
  refuse: (agentId: string) => Promise<string | null>;
  holdPresence: PresenceHold | ((req: IncomingMessage) => PresenceHold);
  onClient?: (client: WebSocket, agentId: string, req: IncomingMessage) => void;
  onConnection?: (ctx: {
    client: WebSocket;
    agentId: string;
    req: IncomingMessage;
    actor: RelayActor;
    sendToClient: (data: Buffer | string, isBinary?: boolean) => boolean;
  }) => RelayConnectionHooks;
  onClientFrame?: (
    client: WebSocket,
    data: Buffer,
    isBinary: boolean,
  ) => boolean;
  onClientForwarded?: (agentId: string) => void;
  clientFrameGate?: (
    agentId: string,
    actor: RelayActor,
  ) => ClientFrameGate | null;
  activity: ActivityTick | null;
  onWoken?: (agentId: string) => void;
  closeOnWakeFailure?: (err: unknown, agentId: string) => string;
  closeOnClientGone?: { code: number; reason: string };
  closeOnUpstreamClose?: (
    code: number,
    reason: Buffer,
  ) => { code: number; reason: string };
  closeOnUpstreamError?: (err: Error, opened: boolean) => string;
  watchedRequest?: WatchedMethod;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the skeleton every agent relay shares. A client
 * socket is answered with a keep-alive, its frames are held until the agent is
 * ready, and then it is piped to the agent's own socket. The wake wait is a
 * `readyOrAnswering` hold, so a socket held for a hibernated agent opens as
 * soon as the agent answers its health check, and a wake that fails closes the
 * client with the wake's cause. What the client sends before the agent answers
 * is held up to a cap and then refused with 1013, never dropped silently. On
 * shutdown every socket closes with 1001.
 *
 * Once the agent is open, a frame is always forwarded, and the send queue of
 * the socket it went to is watched: one that its peer stops reading for the
 * whole stall window closes both sides with 1013, while one that is merely slow
 * falls back under the mark and stays open. So a few stalled viewers cannot
 * grow the replica's memory without bound, and a lagging one loses nothing.
 *
 * The relays differ only in what they pass here: the upstream path, whether a
 * hibernated agent nobody asked to wake is refused, whether client traffic
 * stamps activity, how an upstream close reaches the client, what a session
 * hold attaches to, and which client frames an Agent Editor may send.
 */
export function createWakeGatedRelay(
  options: WakeGatedRelayOptions,
): WakeGatedRelay {
  const {
    name,
    repo,
    upstreamBase,
    upstreamPath,
    ensureReady,
    bufferMaxBytes = DEFAULT_PENDING_BUFFER_MAX_BYTES,
    refuse,
    holdPresence,
    onClient,
    onConnection,
    onClientFrame,
    onClientForwarded,
    clientFrameGate,
    activity,
    onWoken,
    closeOnWakeFailure,
    closeOnClientGone,
    closeOnUpstreamClose,
    closeOnUpstreamError,
    watchedRequest,
  } = options;

  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false });
  addUpgradeSecurityHeaders(wss);

  const closeWs = (ws?: WebSocket, code?: number, reason?: string) => {
    try {
      ws?.close(code, reason);
    } catch {
      ws?.terminate();
    }
  };

  function handleUpgrade(
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    agentId: string,
    actor: RelayActor,
  ) {
    wss.handleUpgrade(req, socket, head, async (client) => {
      client.on("error", () => {
        try {
          client.terminate();
        } catch {}
      });
      keepAlive(client);
      actor.opened(client);
      onClient?.(client, agentId, req);
      const gate = clientFrameGate?.(agentId, actor) ?? null;

      const presenceHold =
        typeof holdPresence === "function" ? holdPresence(req) : holdPresence;
      const holdAtConnect = match(presenceHold)
        .with({ when: "connect" }, (hold) => hold.port)
        .with({ when: "open" }, { when: "none" }, () => null)
        .exhaustive();
      const holdAtOpen = match(presenceHold)
        .with({ when: "open" }, (hold) => hold.port)
        .with({ when: "connect" }, { when: "none" }, () => null)
        .exhaustive();
      let release = holdAtConnect?.acquire(agentId) ?? (() => {});
      const tick = activity
        ? setInterval(() => activity.tick(agentId), activity.everyMs)
        : undefined;

      let upstream: WebSocket | undefined;
      let clientGone = false;
      let overloaded = false;
      const stall = createSendStallWatch(() => {
        overloaded = true;
        closeWs(client, SEND_STALL_CLOSE_CODE, SEND_STALL_REASON);
        closeWs(upstream, SEND_STALL_CLOSE_CODE, SEND_STALL_REASON);
      });
      const send = (
        target: WebSocket,
        data: Parameters<WebSocket["send"]>[0],
        binary: boolean,
      ): boolean => {
        if (overloaded || target.readyState !== WebSocket.OPEN) return false;
        target.send(data, { binary });
        stall.afterSend(target);
        return true;
      };
      const conn = onConnection?.({
        client,
        agentId,
        req,
        actor,
        sendToClient: (data, isBinary = false) => send(client, data, isBinary),
      });
      const start = holdStartOf(repo.peekCached(agentId));
      const hold = startHoldSpan(name, start);
      const requests = watchedRequest
        ? createRequestSpans(name, watchedRequest, () => hold.link())
        : null;
      const pending: [Buffer, boolean][] = [];
      client.on("close", () => {
        clientGone = true;
        pending.length = 0;
        if (tick) clearInterval(tick);
        release();
        conn?.onClose?.();
        hold.end("gone");
        requests?.close();
        if (!closeOnClientGone || upstream?.readyState === WebSocket.OPEN)
          closeWs(upstream);
      });

      const heldSince = Date.now();
      let pendingBytes = 0;
      let overflow = false;
      const buffer = (d: Buffer, b: boolean) => {
        if (overflow) return;
        if (onClientFrame?.(client, d, b)) return;
        const passed = gate ? gate(client, d, b) : d;
        if (passed === null) return;
        pendingBytes += passed.byteLength;
        if (pendingBytes > bufferMaxBytes) {
          overflow = true;
          closeWs(client, 1013, "buffer full");
          return;
        }
        pending.push([passed, b]);
      };
      client.on("message", buffer);

      try {
        const refused = (await conn?.refuse?.()) ?? (await refuse(agentId));
        if (refused) {
          hold.end("refused");
          closeWs(client, 1011, refused);
          return;
        }
        const ready = ensureReady(agentId, req);
        hold.end(
          ready === null
            ? "ready"
            : await readyOrAnswering(
                repo,
                agentId,
                ready,
                `${upstreamBase(agentId).replace(/^ws/, "http")}/healthz`,
                () => clientGone,
                start,
              ),
        );
        if (clientGone || overflow) return;
        onWoken?.(agentId);
        upstream = new WebSocket(
          `${upstreamBase(agentId)}${upstreamPath(agentId, req, actor)}`,
        );
      } catch (err) {
        hold.end("failed", err);
        if (client.readyState === WebSocket.OPEN)
          closeWs(
            client,
            1011,
            closeOnWakeFailure?.(err, agentId) ?? wakeFailureReason(err),
          );
        return;
      }

      const us = upstream;
      let opened = false;
      us.on("open", () => {
        opened = true;
        if (clientGone || overflow) {
          if (clientGone && !overflow && closeOnClientGone)
            return closeWs(
              us,
              closeOnClientGone.code,
              closeOnClientGone.reason,
            );
          return closeWs(us);
        }
        try {
          if (holdAtOpen) release = holdAtOpen.acquire(agentId);
          actor.attached();
          client.off("message", buffer);
          let queuedMs = Date.now() - heldSince;
          const sendToUpstream = (
            data: Buffer | string,
            isBinary: boolean,
          ): boolean => {
            if (!send(us, data, isBinary)) return false;
            if (!isBinary) requests?.sent(data, queuedMs);
            return true;
          };
          for (const [d, b] of pending) {
            if (conn?.onClientMessage) {
              conn.onClientMessage(d, b, false, sendToUpstream);
            } else {
              sendToUpstream(d, b);
            }
          }
          pending.length = 0;
          queuedMs = 0;
          client.on("message", (d: Buffer, isBinary) => {
            if (us.readyState !== WebSocket.OPEN) return;
            const passed = gate ? gate(client, d, isBinary) : d;
            if (passed === null) return;
            if (conn?.onClientMessage) {
              conn.onClientMessage(passed, isBinary, true, sendToUpstream);
            } else {
              sendToUpstream(passed, isBinary);
            }
            onClientForwarded?.(agentId);
          });
          us.on("message", (d, isBinary) => {
            if (!isBinary && requests) requests.answered(d as Buffer);
            if (!send(client, d, isBinary)) return;
            conn?.onUpstreamMessage?.(d as Buffer, isBinary);
          });
          us.on("close", (code, reason) => {
            if (client.readyState !== WebSocket.OPEN) return;
            const mapped = closeOnUpstreamClose?.(code, reason);
            closeWs(client, mapped?.code, mapped?.reason);
          });
        } catch (err) {
          pending.length = 0;
          hold.end("failed", err);
          closeWs(us);
          if (client.readyState === WebSocket.OPEN)
            closeWs(
              client,
              1011,
              closeOnWakeFailure?.(err, agentId) ?? wakeFailureReason(err),
            );
        }
      });
      us.on("error", (err) => {
        closeWs(us);
        if (client.readyState === WebSocket.OPEN)
          closeWs(
            client,
            1011,
            closeOnUpstreamError?.(err, opened) ?? "agent connection failed",
          );
      });
    });
  }

  return {
    handleUpgrade,
    close() {
      for (const client of wss.clients)
        closeWs(client, 1001, "server shutting down");
    },
  };
}
