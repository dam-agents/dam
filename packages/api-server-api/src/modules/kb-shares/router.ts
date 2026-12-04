import { t } from "../../trpc.js";
import { actsOnAgent, agentTarget, onAccount } from "../../auth-procedures.js";
import {
  kbShareAgentInputSchema,
  kbShareCreateInputSchema,
  kbShareRefreshInputSchema,
  kbShareResolveInputSchema,
  kbShareSetNameInputSchema,
} from "./schemas.js";

export const kbSharesRouter = t.router({
  status: actsOnAgent({
    needs: "knowledge:read",
    input: kbShareAgentInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.kbShares.status(input.agentId);
  }),

  list: onAccount({ needs: "kbShares:read" }).query(({ ctx }) =>
    ctx.kbShares.list(),
  ),

  defaults: actsOnAgent({
    needs: "knowledge:read",
    input: kbShareAgentInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.kbShares.defaults(input.agentId);
  }),

  create: onAccount({ needs: "kbShares:manage" })
    .input(kbShareCreateInputSchema)
    .mutation(({ ctx, input }) => ctx.kbShares.create(input)),

  reveal: onAccount({ needs: "kbShares:manage" })
    .input(kbShareAgentInputSchema)
    .mutation(({ ctx, input }) => ctx.kbShares.reveal(input.agentId)),

  rotate: onAccount({ needs: "kbShares:manage" })
    .input(kbShareAgentInputSchema)
    .mutation(({ ctx, input }) => ctx.kbShares.rotate(input.agentId)),

  revoke: onAccount({ needs: "kbShares:manage" })
    .input(kbShareAgentInputSchema)
    .mutation(({ ctx, input }) => ctx.kbShares.revoke(input.agentId)),

  refresh: onAccount({ needs: "kbShares:manage" })
    .input(kbShareRefreshInputSchema)
    .mutation(({ ctx, input }) => ctx.kbShares.refresh(input)),

  setName: onAccount({ needs: "kbShares:manage" })
    .input(kbShareSetNameInputSchema)
    .mutation(({ ctx, input }) => ctx.kbShares.setName(input)),

  resolveLink: onAccount({ needs: "kbShares:manage" })
    .input(kbShareResolveInputSchema)
    .mutation(({ ctx, input }) => ctx.kbShares.resolveLink(input)),
});
