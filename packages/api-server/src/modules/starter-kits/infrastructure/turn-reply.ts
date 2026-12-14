import { TRPCClientError } from "@trpc/client";
import { sessionHistorySchema, type Session } from "agent-runtime-api";
import { isNonNullObject, parseFrame } from "api-server-api";

import { agentServiceClient } from "../../../core/agent-service-client.js";

const REPLY_TAIL_FRAMES = 2_000;
const SESSION_LIST_RETRY_BASE_MS = 200;
const SESSION_LIST_RETRY_MAX_MS = 1_000;

const TRANSIENT_ERROR_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
  "ENOTFOUND",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_CLOSED",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
]);

function hasTransientCode(err: unknown): boolean {
  if (!isNonNullObject(err)) return false;
  if (typeof err.code === "string" && TRANSIENT_ERROR_CODES.has(err.code)) {
    return true;
  }
  return "cause" in err && hasTransientCode(err.cause);
}

function isTransientTransportError(err: unknown): boolean {
  if (err instanceof Error && err.name === "AbortError") return false;
  if (err instanceof TRPCClientError) {
    if (err.shape !== undefined || err.data !== undefined) return false;
    const response = (err.meta as { response?: unknown } | undefined)?.response;
    if (response !== undefined) return false;
    return isTransientTransportError(err.cause);
  }
  return hasTransientCode(err);
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function textChunk(line: string, kind: string): string | null {
  const frame = parseFrame(line);
  if (!isNonNullObject(frame) || frame.method !== "session/update") return null;
  const update = isNonNullObject(frame.params) ? frame.params.update : null;
  if (!isNonNullObject(update) || update.sessionUpdate !== kind) return null;
  const content = update.content;
  return isNonNullObject(content) && typeof content.text === "string"
    ? content.text
    : "";
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the text the agent replied with since the last
 * prompt of the Session, read from the newest transcript frames. Frames
 * before that prompt belong to earlier turns and are not part of the reply.
 */
export function lastTurnReply(frames: readonly string[]): string {
  const chunks: string[] = [];
  for (let i = frames.length - 1; i >= 0; i--) {
    const line = frames[i]!;
    if (textChunk(line, "user_message_chunk") !== null) break;
    const text = textChunk(line, "agent_message_chunk");
    if (text) chunks.push(text);
  }
  return chunks.reverse().join("");
}

export function createSessionListReader(
  namespace: string,
  opts: {
    fetch?: Parameters<typeof agentServiceClient>[2] extends
      { fetch?: infer F } | undefined
      ? F
      : never;
    retryBaseMs?: number;
  } = {},
) {
  const retryBaseMs = opts.retryBaseMs ?? SESSION_LIST_RETRY_BASE_MS;
  return async (
    agentId: string,
    signal: AbortSignal,
  ): Promise<{ sessions: Session[] }> => {
    const client = agentServiceClient(agentId, namespace, {
      batch: false,
      fetch: opts.fetch,
    });
    let delayMs = retryBaseMs;
    for (;;) {
      try {
        return await client.sessions.list.query(undefined, { signal });
      } catch (err) {
        if (signal.aborted || !isTransientTransportError(err)) throw err;
        await sleep(delayMs, signal);
        delayMs = Math.min(delayMs * 2, SESSION_LIST_RETRY_MAX_MS);
      }
    }
  };
}

export function createTurnReplyReader(namespace: string) {
  return async (
    agentId: string,
    sessionId: string,
    signal: AbortSignal,
  ): Promise<string> => {
    const { frames } = sessionHistorySchema.parse(
      await agentServiceClient(agentId, namespace).sessions.history.query(
        { sessionId, tail: REPLY_TAIL_FRAMES },
        { signal },
      ),
    );
    return lastTurnReply(frames);
  };
}
