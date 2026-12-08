import { TRPCError } from "@trpc/server";
import { onAccount } from "../../access-procedures.js";
import { t } from "../../trpc.js";
import { termsAcceptInputSchema } from "./schemas.js";
import type { StaleAcceptance } from "./types.js";

export const termsRouter = t.router({
  current: onAccount({ permission: "preferences:read" }).query(({ ctx }) =>
    ctx.terms.current(),
  ),

  latestAcceptance: onAccount({ permission: "preferences:read" }).query(
    ({ ctx }) => ctx.terms.latestAcceptance(ctx.access.account),
  ),

  accept: onAccount({ permission: "preferences:manage" })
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
      const accepted = await ctx.terms.accept(
        ctx.access.account,
        input.version,
      );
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
