import { actsOnAgent, agentTarget, onAccount } from "../../auth-procedures.js";
import { t } from "../../trpc.js";

import {
  attentionDismissInputSchema,
  attentionListForOwnerPageInputSchema,
  attentionSessionsForAgentInputSchema,
} from "./schemas.js";

export const attentionRouter = t.router({
  listForOwner: onAccount({ needs: "feed:read" }).query(({ ctx }) =>
    ctx.attention.listForOwner(),
  ),

  listForOwnerPage: onAccount({ needs: "feed:read" })
    .input(attentionListForOwnerPageInputSchema)
    .query(({ ctx, input }) => ctx.attention.listForOwnerPage(input)),

  sessionsForAgent: actsOnAgent({
    needs: "sessions:read",
    input: attentionSessionsForAgentInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.attention.sessionsForAgent(input.agentId);
  }),

  dismiss: onAccount({ needs: "feed:manage" })
    .input(attentionDismissInputSchema)
    .mutation(({ ctx, input }) => ctx.attention.dismiss(input)),
});
