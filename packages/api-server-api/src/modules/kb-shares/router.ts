import { t } from "../../trpc.js";
import {
  onAgent,
  agentRef,
  onAccount,
  onAgentItself,
} from "../../access-procedures.js";
import {
  kbShareAgentInputSchema,
  kbShareCreateInputSchema,
  kbShareRefreshInputSchema,
} from "./schemas.js";

export const kbSharesRouter = t.router({
  status: onAgent({
    permission: "knowledge:read",
    input: kbShareAgentInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.kbShares.status(input.agentId);
  }),

  list: onAccount({ permission: "kbShares:read" }).query(({ ctx }) =>
    ctx.kbShares.list(),
  ),

  create: onAccount({ permission: "kbShares:manage" })
    .input(kbShareCreateInputSchema)
    .mutation(({ ctx, input }) => ctx.kbShares.create(input)),

  reveal: onAccount({ permission: "kbShares:manage" })
    .input(kbShareAgentInputSchema)
    .mutation(({ ctx, input }) => ctx.kbShares.reveal(input.agentId)),

  rotate: onAccount({ permission: "kbShares:manage" })
    .input(kbShareAgentInputSchema)
    .mutation(({ ctx, input }) => ctx.kbShares.rotate(input.agentId)),

  revoke: onAccount({ permission: "kbShares:manage" })
    .input(kbShareAgentInputSchema)
    .mutation(({ ctx, input }) => ctx.kbShares.revoke(input.agentId)),

  refresh: onAccount({ permission: "kbShares:manage" })
    .input(kbShareRefreshInputSchema)
    .mutation(({ ctx, input }) => ctx.kbShares.refresh(input)),

  /* UNIT_BOUNDARY_DESCRIPTION: a knowledge base that is already shared publishes its snapshot again now, as its own machine does after a change: on `artifacts:manage` on itself, from its own key alone, with the roots it is shared with unchanged. */
  republish: onAgentItself({ permission: "artifacts:manage" }).mutation(
    ({ ctx }) => ctx.kbShares.refresh({ agentId: ctx.agentItself }),
  ),
});
