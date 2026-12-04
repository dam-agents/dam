import { TRPCError } from "@trpc/server";
import { t } from "../../trpc.js";
import { anyoneProcedure, ownerActProcedure } from "../../auth-procedures.js";
import { termsAcceptInputSchema } from "./schemas.js";
import type { StaleAcceptance } from "./types.js";

export const termsRouter = t.router({
  current: anyoneProcedure.query(({ ctx }) => ctx.terms.current()),

  latestAcceptance: anyoneProcedure.query(({ ctx }) =>
    ctx.terms.latestAcceptance(ctx.user.sub),
  ),

  accept: ownerActProcedure
    .input(termsAcceptInputSchema)
    .mutation(async ({ ctx, input }) => {
      const current = ctx.terms.current();
      if (input.version !== current.version) {
        const stale: StaleAcceptance = {
          error: "terms_stale",
          currentVersion: current.version,
          currentHash: current.hash,
        };
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "terms_stale",
          cause: stale,
        });
      }
      const accepted = await ctx.terms.accept(ctx.user.sub, input.version);
      if (!accepted.ok) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "Sign-ups are closed for now, so new users cannot start yet. Please try again later.",
        });
      }
      await ctx.provisionAssistant();
    }),
});
