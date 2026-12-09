import type { ClientChannel } from "./client-channel.js";

interface JsonRpcResponseFrame {
  id: number;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

function describeError(
  error: NonNullable<JsonRpcResponseFrame["error"]>,
): string {
  const { data } = error;
  const detail =
    typeof data === "string"
      ? data
      : data && typeof data === "object"
        ? ((data as { message?: unknown; details?: unknown }).message ??
          (data as { details?: unknown }).details ??
          JSON.stringify(data))
        : undefined;
  const message = error.message ?? JSON.stringify(error);
  return typeof detail === "string" && detail !== "" && detail !== message
    ? `${message}: ${detail}`
    : message;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: a request the runtime answered with an error. It
 * keeps the error's `code` and `data`, which a caller acts on: a harness's
 * resource-not-found code, and the `platform.unstored` the runtime puts on a
 * failed load of a Session it flagged unstored.
 */
export class InProcessRequestError extends Error {
  constructor(
    message: string,
    readonly code: number | undefined,
    readonly data: unknown,
  ) {
    super(message);
    this.name = "InProcessRequestError";
  }
}

export interface InProcessCaller {
  request<T>(method: string, params: unknown): Promise<T>;
  notify(method: string, params: unknown): void;
  // UNIT_BOUNDARY_DESCRIPTION: a notify that settles once the runtime sends a frame `accepted` matches, and fails on an error answer, on the connection closing first, or after `timeoutMs`; the answer at the end of the work counts as accepted.
  notifyUntil(
    method: string,
    params: unknown,
    accepted: (frame: object) => boolean,
    timeoutMs: number,
  ): Promise<void>;
  // UNIT_BOUNDARY_DESCRIPTION: a JSON-RPC notification, with no id, for a method the protocol defines as one (session/cancel); notify carries an id, which the runtime schedules as a request.
  signal(method: string, params: unknown): void;
  close(): void;
}

export function createInProcessCaller(
  attach: (channel: ClientChannel) => void,
): InProcessCaller {
  const pending = new Map<number, (frame: JsonRpcResponseFrame) => void>();
  const watchers = new Set<(frame: object) => void>();
  let nextId = 1;
  let open = true;
  let closedBecause = "";
  let onMessageHandler: ((data: string) => void) | null = null;
  let onCloseHandler: (() => void) | null = null;

  const sendToServer = (line: string): void => {
    if (open) onMessageHandler?.(line);
  };

  const close = (_code?: number, reason?: string): void => {
    if (!open) return;
    open = false;
    closedBecause = reason ? `: ${reason}` : "";
    onCloseHandler?.();
    for (const [id, handler] of [...pending]) {
      pending.delete(id);
      handler({
        id,
        error: {
          message: `the runtime closed the connection before answering${closedBecause}`,
        },
      });
    }
  };

  const rejectWith = (
    method: string,
    error: NonNullable<JsonRpcResponseFrame["error"]>,
  ): InProcessRequestError =>
    new InProcessRequestError(
      `${method} failed: ${describeError(error)}`,
      error.code,
      error.data,
    );

  attach({
    send(line) {
      if (!open) return;
      let frame: unknown;
      try {
        frame = JSON.parse(line);
      } catch {
        return;
      }
      if (!frame || typeof frame !== "object") return;
      for (const watch of [...watchers]) watch(frame);
      if (
        !("id" in frame) ||
        typeof (frame as { id: unknown }).id !== "number" ||
        !("result" in frame || "error" in frame)
      ) {
        return;
      }
      const response = frame as JsonRpcResponseFrame;
      const handler = pending.get(response.id);
      if (!handler) return;
      pending.delete(response.id);
      handler(response);
    },
    close,
    isOpen: () => open,
    onMessage(handler) {
      onMessageHandler = handler;
    },
    onClose(handler) {
      onCloseHandler = handler;
    },
  });

  return {
    request<T>(method: string, params: unknown): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        const id = nextId++;
        pending.set(id, (frame) => {
          if (frame.error) {
            reject(rejectWith(method, frame.error));
            return;
          }
          resolve(frame.result as T);
        });
        sendToServer(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
      });
    },
    notify(method: string, params: unknown) {
      const id = nextId++;
      sendToServer(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    },
    notifyUntil(method, params, accepted, timeoutMs) {
      return new Promise<void>((resolve, reject) => {
        const id = nextId++;
        const settle = (error?: Error): void => {
          clearTimeout(timer);
          watchers.delete(watch);
          pending.delete(id);
          if (error) reject(error);
          else resolve();
        };
        const watch = (frame: object): void => {
          if (accepted(frame)) settle();
        };
        const timer = setTimeout(
          () =>
            settle(
              new Error(
                `${method} failed: the runtime did not take it within ${String(timeoutMs / 1000)} s`,
              ),
            ),
          timeoutMs,
        );
        watchers.add(watch);
        pending.set(id, (frame) =>
          settle(frame.error ? rejectWith(method, frame.error) : undefined),
        );
        if (!open) {
          settle(
            rejectWith(method, {
              message: `the runtime closed the connection${closedBecause}`,
            }),
          );
          return;
        }
        sendToServer(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
      });
    },
    signal(method: string, params: unknown) {
      sendToServer(JSON.stringify({ jsonrpc: "2.0", method, params }));
    },
    close,
  };
}
