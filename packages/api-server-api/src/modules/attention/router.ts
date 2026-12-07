import {
  agentPermission,
  agentTarget,
  checkAgentBinding,
  operateAgentsProcedure,
  readBoundAgentProcedure,
  readOwnerProcedure,
  requireWildcardBinding,
} from "../../auth-procedures.js";
import { t } from "../../trpc.js";

import {
  attentionDismissInputSchema,
  attentionListForOwnerPageInputSchema,
  attentionSessionsForAgentInputSchema,
} from "./schemas.js";

export const attentionRouter = t.router({
  listForOwner: readOwnerProcedure
    .use(requireWildcardBinding)
    .query(({ ctx }) => ctx.attention.listForOwner()),

  treeForOwner: readOwnerProcedure
    .use(requireWildcardBinding)
    .query(({ ctx }) => ctx.attention.treeForOwner()),

  listForOwnerPage: readOwnerProcedure
    .use(requireWildcardBinding)
    .input(attentionListForOwnerPageInputSchema)
    .query(({ ctx, input }) => ctx.attention.listForOwnerPage(input)),

  sessionsForAgent: readBoundAgentProcedure
    .input(attentionSessionsForAgentInputSchema)
    .use(agentPermission("sessions", (input) => agentTarget(input.agentId)))
    .query(({ ctx, input }) => {
      checkAgentBinding(ctx, input.agentId);
      return ctx.attention.sessionsForAgent(input.agentId);
    }),

  dismiss: operateAgentsProcedure
    .use(requireWildcardBinding)
    .input(attentionDismissInputSchema)
    .mutation(({ ctx, input }) => ctx.attention.dismiss(input)),
});
