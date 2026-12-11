import { TRPCError } from "@trpc/server";
import type { Session, SessionMessageEventPayload } from "agent-runtime-api";
import {
  AGENT_SESSIONS_LIST_DEFAULT,
  AGENT_SESSIONS_LIST_MAX,
  SessionMode,
  type AgentSessionsService,
  type AgentSessionSummary,
} from "api-server-api";

/* UNIT_BOUNDARY_DESCRIPTION: what the service needs of one Agent's runtime and of the platform's delivery of session messages. `setTitle` answers false for a session the runtime does not track; a runtime that cannot be reached throws. */
export interface AgentSessionsPorts {
  list(
    agentId: string,
    query: { sessionId?: string; limit: number },
  ): Promise<Session[]>;
  setTitle(
    agentId: string,
    input: { sessionId: string; title: string | null },
  ): Promise<boolean>;
  acceptsSessionMessages(agentId: string): Promise<boolean>;
  send(agentId: string, payload: SessionMessageEventPayload): Promise<void>;
}

function summaryOf(session: Session): AgentSessionSummary {
  return {
    sessionId: session.sessionId,
    title: session.title,
    type: session.type,
    mode: session.mode as SessionMode,
    running: session.running,
    runStartedAt: session.runStartedAt,
    createdAt: session.createdAt,
    lastActivityAt: session.updatedAt ?? session.createdAt,
  };
}

const noSession = (sessionId: string) =>
  new TRPCError({
    code: "NOT_FOUND",
    message: `this agent has no session ${sessionId}; \`dam session list\` shows the ones it has`,
  });

/**
 * UNIT_BOUNDARY_DESCRIPTION: an Agent's sessions, read and changed in its own
 * runtime, as the procedures that decided the call ask. A message between
 * sessions goes only into a chat session of the same Agent, from a session
 * the service finds among that Agent's own: a sender it does not find is
 * left out, so a failed delivery is reported into no other Agent's session.
 */
export function createAgentSessionsService(
  ports: AgentSessionsPorts,
): AgentSessionsService {
  const find = async (agentId: string, sessionId: string) => {
    const [found] = await ports.list(agentId, { sessionId, limit: 1 });
    return found?.sessionId === sessionId ? found : undefined;
  };

  return {
    async list({ agentId, runningOnly, limit }) {
      const sessions = await ports.list(agentId, {
        limit: AGENT_SESSIONS_LIST_MAX,
      });
      return {
        sessions: sessions
          .filter((s) => !runningOnly || s.running)
          .slice(0, limit ?? AGENT_SESSIONS_LIST_DEFAULT)
          .map(summaryOf),
      };
    },

    async rename({ agentId, sessionId, title }) {
      if (!(await ports.setTitle(agentId, { sessionId, title })))
        throw noSession(sessionId);
      return { sessionId, title };
    },

    async sendMessage({ agentId, sessionId, text, fromSessionId }) {
      if (fromSessionId === sessionId)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "that is the session sending it; a message to yourself needs no command",
        });
      const [target, sender, accepts] = await Promise.all([
        find(agentId, sessionId),
        fromSessionId ? find(agentId, fromSessionId) : undefined,
        ports.acceptsSessionMessages(agentId),
      ]);
      if (!target) throw noSession(sessionId);
      if (target.mode !== SessionMode.Chat)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "that is a terminal session; only a chat session takes messages",
        });
      if (!accepts)
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "this agent's runtime is too old to take messages between sessions; apply its image update first",
        });
      await ports.send(agentId, {
        sessionId,
        text,
        from: sender
          ? {
              sessionId: sender.sessionId,
              ...(sender.title && { title: sender.title }),
              type: sender.type,
            }
          : {},
      });
      return {
        queued: true,
        sessionId,
        running: target.running,
        delivery: target.running
          ? "joins the running turn at its next steer point, or starts the next turn if that one ends first"
          : "starts a new turn in that session",
        ...(!sender && {
          failures:
            "no session of this agent was named as the sender, so a failed delivery cannot be reported back",
        }),
      };
    },
  };
}
