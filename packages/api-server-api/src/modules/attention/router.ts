import {
  onAgent,
  agentTarget,
  checkAgentBinding,
  readBoundAgentProcedure,
  readOwnerProcedure,
  operateOwnerProcedure,
} from "../../auth-procedures.js";
import { t } from "../../trpc.js";

import {
  attentionDismissInputSchema,
  attentionListForOwnerPageInputSchema,
  attentionSessionsForAgentInputSchema,
} from "./schemas.js";

export const attentionRouter = t.router({
  listForOwner: readOwnerProcedure.query(({ ctx }) =>
    ctx.attention.listForOwner(),
  ),

  listForOwnerPage: readOwnerProcedure
    .input(attentionListForOwnerPageInputSchema)
    .query(({ ctx, input }) => ctx.attention.listForOwnerPage(input)),

  sessionsForAgent: onAgent(
    readBoundAgentProcedure,
    "sessions",
    attentionSessionsForAgentInputSchema,
    (input) => agentTarget(input.agentId),
  ).query(({ ctx, input }) => {
    checkAgentBinding(ctx, input.agentId);
    return ctx.attention.sessionsForAgent(input.agentId);
  }),

  dismiss: operateOwnerProcedure
    .input(attentionDismissInputSchema)
    .mutation(({ ctx, input }) => ctx.attention.dismiss(input)),
});
