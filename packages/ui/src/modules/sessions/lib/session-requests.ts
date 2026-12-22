import type {
  LoadSessionRequest,
  NewSessionRequest,
} from "@agentclientprotocol/sdk";
import type { PlatformLineAddress } from "api-server-api";

/**
 * UNIT_BOUNDARY_DESCRIPTION: The `session/new` request that starts a Session
 * with the platform's own metadata, the one frame shape the chat's new
 * Session and a Page Conversation's first send both use.
 */
export function sessionNewRequest(
  platform: Record<string, unknown>,
): NewSessionRequest {
  return { cwd: ".", mcpServers: [], _meta: { platform } };
}

interface LoadPosition {
  loadToken: string;
  replayBefore?: string;
  since?: PlatformLineAddress;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The `session/load` request of a client that
 * shows a Session: a page of older history before a cursor, or the newest
 * tail with the client's own echoes marked, from the Address of the last
 * whole line the client holds when it holds one. Every replayed frame comes
 * back stamped with the load token, so the client tells its replay apart from
 * live frames on the same connection.
 */
export function sessionLoadRequest(
  sessionId: string,
  { loadToken, replayBefore, since }: LoadPosition,
): LoadSessionRequest {
  return {
    sessionId,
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
              ...(since && { since }),
            },
    },
  };
}

interface UiPromptMeta {
  promptId: string;
  harness?: string;
  retryOf?: string;
  firstSentAt?: string;
  initiator?: "user" | "system";
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The `session/prompt` request a person's send
 * makes from the browser: its prompt id lets the runtime report the prompt's
 * fate and answer a resend as a duplicate, and the `ui` surface makes it a
 * chat prompt the queue lets the person edit and steer. A prompt sent again
 * says how long ago it was first sent, so it keeps its place in the queue.
 */
export function uiPromptRequest<Prompt>(
  sessionId: string,
  prompt: Prompt,
  { promptId, harness, retryOf, firstSentAt, initiator }: UiPromptMeta,
) {
  return {
    sessionId,
    prompt,
    _meta: {
      platform: {
        promptId,
        surface: "ui",
        ...(harness ? { harness } : {}),
        ...(retryOf !== undefined ? { retryOf } : {}),
        ...(firstSentAt !== undefined
          ? {
              firstSentMsAgo: Math.max(0, Date.now() - Date.parse(firstSentAt)),
            }
          : {}),
        ...(initiator ? { initiator } : {}),
      },
    },
  };
}
