import {
  AGENT_SESSIONS_LIST_MAX,
  SessionType,
  type AgentSessionSummary,
  type SessionView,
} from "api-server-api";
import { err, ok, type Result } from "../../../result.js";
import type { AuthRequiredError, TransportError } from "../../shared/errors.js";
import type { AcpSessionClient } from "../infrastructure/acp-session-client.js";
import { errorMessage } from "../../shared/error-message.js";

export type ChatStrategy =
  | { kind: "new" }
  | { kind: "continue" }
  | { kind: "resume"; sessionId: string };

export interface SessionsPort {
  list(
    agentId: string,
  ): Promise<
    Result<readonly SessionView[], TransportError | AuthRequiredError>
  >;
  latestChat(
    agentId: string,
  ): Promise<Result<string | null, TransportError | AuthRequiredError>>;
}

function transportError(e: unknown): TransportError {
  return {
    kind: "transport",
    reason: errorMessage(e),
  };
}

const activityOf = (s: SessionView): string => s.updatedAt ?? s.createdAt;

/* UNIT_BOUNDARY_DESCRIPTION: the platform's own list of an Agent's sessions, which needs only to read them, for a caller the Agent's chat socket refuses: an Agent's key on itself holds `sessions:read` there and not `sessions:manage`. */
export interface PlatformSessionList {
  list(agentId: string, limit: number): Promise<readonly AgentSessionSummary[]>;
}

// UNIT_BOUNDARY_DESCRIPTION: what the WebSocket client says when the server answers the chat socket's upgrade with 403, a caller that may not use the Agent's sessions.
const REFUSED_UPGRADE = /Unexpected server response: 403\b/;

export const viewOfSummary = (
  agentId: string,
  s: AgentSessionSummary,
): SessionView => ({
  sessionId: s.sessionId,
  agentId,
  type: s.type,
  mode: s.mode,
  createdAt: s.createdAt,
  title: s.title,
  updatedAt: s.lastActivityAt,
  running: s.running,
  runStartedAt: s.runStartedAt,
});

export function createSessionsPort(deps: {
  acp: AcpSessionClient;
  platform?: PlatformSessionList;
}): SessionsPort {
  return {
    async list(agentId) {
      try {
        return ok(await deps.acp.list(agentId));
      } catch (e) {
        if (!deps.platform || !REFUSED_UPGRADE.test(errorMessage(e)))
          return err(transportError(e));
        try {
          const listed = await deps.platform.list(
            agentId,
            AGENT_SESSIONS_LIST_MAX,
          );
          return ok(listed.map((s) => viewOfSummary(agentId, s)));
        } catch (platformError) {
          return err(transportError(platformError));
        }
      }
    },

    async latestChat(agentId) {
      try {
        const chats = (await deps.acp.list(agentId)).filter(
          (s) => s.type === SessionType.Regular,
        );
        const latest = chats.reduce<SessionView | null>(
          (best, s) =>
            best === null || activityOf(s) > activityOf(best) ? s : best,
          null,
        );
        return ok(latest?.sessionId ?? null);
      } catch (e) {
        return err(transportError(e));
      }
    },
  };
}
