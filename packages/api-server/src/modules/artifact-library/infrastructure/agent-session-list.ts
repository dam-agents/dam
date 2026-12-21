import type { Session } from "agent-runtime-api";

import { agentServiceClient } from "../../../core/agent-service-client.js";
import type { ListedSession } from "../domain/page-conversation.js";

export type AgentSessionList = (agentId: string) => Promise<ListedSession[]>;

function listedSession(session: Session): ListedSession {
  return {
    sessionId: session.sessionId,
    type: session.type,
    key: session.threadTs,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    startedBy: session.startedBy?.sub ?? null,
    title: session.promptTitle ?? null,
  };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: an Agent's page Sessions, those its runtime
 * files under the `artifact` channel type, each with its starter: the Sender
 * of the first prompt that carried one, which the runtime records when that
 * prompt's turn starts. The platform's chat relay writes the Sender from the
 * signed-in caller over what the client sent, so a Session that another
 * person started through the relay names that person. The runtime takes any
 * Sender on its own loopback socket, so code inside the Agent's machine can
 * write any starter, and a Session's starter says nothing about who wrote in
 * it later. The title is the runtime's `promptTitle`, the start of the first
 * typed message, never its `title` or `autoTitle`, which take the harness's
 * own title first, and a harness title can sum up tool output.
 */
export function createAgentSessionList(namespace: string): AgentSessionList {
  return async (agentId) => {
    const page = await agentServiceClient(agentId, namespace, {
      batch: false,
    }).sessions.list.query({ channelTypes: ["artifact"] });
    return page.sessions.map(listedSession);
  };
}
