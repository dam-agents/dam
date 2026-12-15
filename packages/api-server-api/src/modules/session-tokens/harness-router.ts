import { z } from "zod";

import { harnessT } from "../../harness-trpc.js";

const SESSION_REF_MAX = 200;

const v1Router = harnessT.router({
  issue: harnessT.procedure
    .input(z.object({ ref: z.string().trim().min(1).max(SESSION_REF_MAX) }))
    .mutation(async ({ ctx, input }) => ({
      token: await ctx.sessionTokens.issue(ctx.agentId, input.ref),
    })),
});

export const harnessSessionTokensRouter = harnessT.router({ v1: v1Router });
