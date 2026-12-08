import { onAgent, agentRef, onAccount } from "../../access-procedures.js";
import { t } from "../../trpc.js";

import {
  attentionDismissInputSchema,
  attentionListForOwnerPageInputSchema,
  attentionSessionsForAgentInputSchema,
} from "./schemas.js";

export const attentionRouter = t.router({
  listForOwner: onAccount({ permission: "feed:read" }).query(({ ctx }) =>
    ctx.attention.listForOwner(),
  ),

  treeForOwner: onAccount({ permission: "feed:read" }).query(({ ctx }) =>
    ctx.attention.treeForOwner(),
  ),

  listForOwnerPage: onAccount({ permission: "feed:read" })
    .input(attentionListForOwnerPageInputSchema)
    .query(({ ctx, input }) => ctx.attention.listForOwnerPage(input)),

  sessionsForAgent: onAgent({
    permission: "sessions:read",
    input: attentionSessionsForAgentInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.attention.sessionsForAgent(input.agentId);
  }),

  dismiss: onAccount({ permission: "feed:manage" })
    .input(attentionDismissInputSchema)
    .mutation(({ ctx, input }) => ctx.attention.dismiss(input)),
});
