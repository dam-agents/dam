import { TRPCError } from "@trpc/server";

import { agentRef, onAgent } from "../../access-procedures.js";
import { t } from "../../trpc.js";
import { actingAgentOf } from "../access/targets.js";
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
 * opens nothing else. A message between sessions is framed for the
 * receiving session as coming from another session of the same Agent, so
 * only the Agent itself sends one; everyone else who may talk to the Agent
 * prompts the session instead.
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
  }).mutation(({ ctx, input }) => {
    if (actingAgentOf(ctx.access) !== input.agentId)
      throw new TRPCError({
        code: "FORBIDDEN",
        message:
          "only the Agent itself sends a message from one of its sessions into another; prompt the session instead",
      });
    return ctx.agentSessions.sendMessage(input);
  }),
});
