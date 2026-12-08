import { WebSocket } from "ws";

const HIGH_WATER_BYTES = 32 * 1024 * 1024;
const WINDOW_MS = 30_000;
const POLL_MS = 1_000;

export const SEND_STALL_CLOSE_CODE = 1013;
export const SEND_STALL_REASON = "send queue full";

interface Watch {
  since: number;
  timer: ReturnType<typeof setInterval>;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the send-queue watch the relays share. After a
 * frame is forwarded, the socket it went to is looked at: over the high-water
 * mark it is stalled, and a poll every second looks again. A consumer that lags
 * but reads falls back under the mark and the watch ends, so a slow viewer
 * survives; one that reads nothing for the whole window is gone, and `stalled`
 * closes the relay. No frame is dropped on its own: every frame is either
 * forwarded or the whole relay closes with 1013. A stalled socket therefore
 * holds the mark plus what its producer sends during the window — for a chat,
 * a terminal or a display stream, tens of MiB — and a replica's memory stays
 * bounded by the sockets it serves instead of growing with a peer that never
 * reads.
 */
export function createSendStallWatch(stalled: () => void) {
  const watching = new Map<WebSocket, Watch>();

  const settle = (ws: WebSocket) => {
    const watch = watching.get(ws);
    if (watch) clearInterval(watch.timer);
    watching.delete(ws);
  };

  return {
    afterSend(ws: WebSocket) {
      if (ws.bufferedAmount <= HIGH_WATER_BYTES || watching.has(ws)) return;
      const since = Date.now();
      const timer = setInterval(() => {
        if (
          ws.readyState !== WebSocket.OPEN ||
          ws.bufferedAmount <= HIGH_WATER_BYTES
        ) {
          settle(ws);
          return;
        }
        if (Date.now() - since < WINDOW_MS) return;
        settle(ws);
        stalled();
      }, POLL_MS);
      timer.unref?.();
      watching.set(ws, { since, timer });
    },
  };
}
