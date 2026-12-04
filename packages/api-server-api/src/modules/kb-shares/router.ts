import { t } from "../../trpc.js";
import {
  agentTarget,
  actsOnAgent,
  browserOnlyProcedure,
  readOwnerProcedure,
} from "../../auth-procedures.js";
import {
  kbShareAgentInputSchema,
  kbShareCreateInputSchema,
  kbShareRefreshInputSchema,
} from "./schemas.js";

export const kbSharesRouter = t.router({
  status: actsOnAgent({
    needs: "knowledge:read",
    input: kbShareAgentInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.kbShares.status(input.agentId);
  }),

  list: readOwnerProcedure.query(({ ctx }) => ctx.kbShares.list()),

  create: browserOnlyProcedure
    .input(kbShareCreateInputSchema)
    .mutation(({ ctx, input }) => ctx.kbShares.create(input)),

  reveal: browserOnlyProcedure
    .input(kbShareAgentInputSchema)
    .mutation(({ ctx, input }) => ctx.kbShares.reveal(input.agentId)),

  rotate: browserOnlyProcedure
    .input(kbShareAgentInputSchema)
    .mutation(({ ctx, input }) => ctx.kbShares.rotate(input.agentId)),

  revoke: browserOnlyProcedure
    .input(kbShareAgentInputSchema)
    .mutation(({ ctx, input }) => ctx.kbShares.revoke(input.agentId)),

  refresh: browserOnlyProcedure
    .input(kbShareRefreshInputSchema)
    .mutation(({ ctx, input }) => ctx.kbShares.refresh(input)),
});
