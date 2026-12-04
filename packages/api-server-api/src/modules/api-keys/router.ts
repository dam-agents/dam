import { t } from "../../trpc.js";
import { onAccount } from "../../auth-procedures.js";
import { apiKeyCreateInputSchema, apiKeyRevokeInputSchema } from "./schemas.js";

export const apiKeysRouter = t.router({
  list: onAccount({ needs: "apiKeys:manage" }).query(({ ctx }) =>
    ctx.apiKeys.list(),
  ),

  create: onAccount({ needs: "apiKeys:manage" })
    .input(apiKeyCreateInputSchema)
    .mutation(({ ctx, input }) => ctx.apiKeys.create(input)),

  revoke: onAccount({ needs: "apiKeys:manage" })
    .input(apiKeyRevokeInputSchema)
    .mutation(({ ctx, input }) => ctx.apiKeys.revoke(input.id)),
});
