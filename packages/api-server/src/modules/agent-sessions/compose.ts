import type { AgentSessionsService } from "api-server-api";
import type { SessionMessages } from "../runtime-delivery/index.js";
import { createRuntimeSessions } from "./infrastructure/runtime-sessions.js";
import { createAgentSessionsService } from "./services/agent-sessions-service.js";

export function composeAgentSessions(deps: {
  namespace: string;
  sessionMessages: Pick<SessionMessages, "accepts" | "send">;
}): AgentSessionsService {
  const runtime = createRuntimeSessions(deps.namespace);
  return createAgentSessionsService({
    list: runtime.list,
    setTitle: runtime.setTitle,
    acceptsSessionMessages: (agentId) => deps.sessionMessages.accepts(agentId),
    send: async (agentId, payload) => {
      await deps.sessionMessages.send(agentId, payload);
    },
  });
}
