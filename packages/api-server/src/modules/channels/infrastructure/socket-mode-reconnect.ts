const SOCKET_RECONNECT_DELAYS_MS = [1_000, 5_000, 15_000, 30_000, 60_000];

const AUTH_REFUSALS = new Set([
  "invalid_auth",
  "not_authed",
  "token_revoked",
  "token_expired",
  "account_inactive",
]);

/* UNIT_BOUNDARY_DESCRIPTION: a refused reconnect is either Slack turning the
 * app token down, which an operator fixes by setting a new one, or a failure
 * that passes, which needs nobody. The refusal's code is named only when it is
 * one of those, and a transport failure by its HTTP status; anything else the
 * error holds is its own text. */
export function socketRefusalSummary(err: unknown): string {
  const data = (err as { data?: { error?: unknown } } | null)?.data;
  const code = typeof data?.error === "string" ? data.error : undefined;
  if (code !== undefined && AUTH_REFUSALS.has(code)) return ` (${code})`;
  const status = (err as { statusCode?: unknown } | null)?.statusCode;
  return typeof status === "number" && status >= 400 && status < 600
    ? ` (status ${status})`
    : "";
}

export interface ReconnectableSocket {
  on(event: "disconnected", listener: () => void): unknown;
  start(): Promise<unknown>;
  disconnect(): Promise<unknown>;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Reconnecting the Slack Socket Mode connection
 * after it drops. The Socket Mode client runs with its own reconnect turned
 * off, because that reconnect leaves a refused `apps.connections.open` (such
 * as `invalid_auth`) as an unhandled rejection, and an unhandled rejection
 * ends the api-server process. Here every reconnect is awaited: a refused one
 * is logged and tried again after the next delay, up to the last delay, so a
 * Slack outage takes down only Slack and the socket comes back once Slack
 * accepts the app token again. A reconnect that succeeds resets the delays,
 * and one that succeeds after the gateway stopped is closed again.
 */
export function keepSocketModeConnected(
  socket: ReconnectableSocket,
  delaysMs: readonly number[] = SOCKET_RECONNECT_DELAYS_MS,
): { stop(): void } {
  let stopped = false;
  let reconnecting = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function schedule(): number {
    const delayMs = delaysMs[Math.min(failures, delaysMs.length - 1)]!;
    timer = setTimeout(() => void reconnect(), delayMs);
    timer.unref?.();
    return delayMs;
  }

  async function reconnect() {
    timer = null;
    if (stopped) return;
    reconnecting = true;
    try {
      await socket.start();
      failures = 0;
      if (stopped) {
        await socket.disconnect();
        return;
      }
      process.stderr.write("[slack] Socket Mode reconnected\n");
    } catch (err) {
      failures += 1;
      if (stopped) return;
      const delayMs = schedule();
      process.stderr.write(
        `[slack] Socket Mode reconnect failed, retrying in ${delayMs / 1000}s${socketRefusalSummary(err)}\n`,
      );
    } finally {
      reconnecting = false;
    }
  }

  socket.on("disconnected", () => {
    if (stopped || reconnecting || timer) return;
    process.stderr.write("[slack] Socket Mode disconnected, reconnecting\n");
    schedule();
  });

  return {
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  };
}
