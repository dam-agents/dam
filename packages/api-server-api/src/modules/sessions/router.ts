import { agentRef, onAgent } from "../../access-procedures.js";
import { t } from "../../trpc.js";
import {
  agentSessionsListInputSchema,
  sessionRenameInputSchema,
  sessionSendMessageInputSchema,
} from "./schemas.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: an Agent's sessions, reached through the
 * platform rather than through the Agent's own runtime socket, which takes
 * `sessions:manage`. Listing them is reading the Agent's sessions. Renaming
 * one and sending a message into one take `sessionMessages:manage`, which
 * opens nothing else. The message names its sender only when the service
 * finds that sender among the same Agent's own sessions.
 */
export const sessionsRouter = t.router({
  list: onAgent({
    permission: "sessions:read",
    input: agentSessionsListInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).query(({ ctx, input }) => ctx.agentSessions.list(input)),

  rename: onAgent({
    permission: "sessionMessages:manage",
    input: sessionRenameInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).mutation(({ ctx, input }) => ctx.agentSessions.rename(input)),

  sendMessage: onAgent({
    permission: "sessionMessages:manage",
    input: sessionSendMessageInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).mutation(({ ctx, input }) => ctx.agentSessions.sendMessage(input)),
});
