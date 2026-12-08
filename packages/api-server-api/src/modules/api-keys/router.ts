import { t } from "../../trpc.js";
import { onAccount } from "../../access-procedures.js";
import { apiKeyCreateInputSchema, apiKeyRevokeInputSchema } from "./schemas.js";

export const apiKeysRouter = t.router({
  list: onAccount({ permission: "apiKeys:manage" }).query(({ ctx }) =>
    ctx.apiKeys.list(),
  ),

  create: onAccount({ permission: "apiKeys:manage" })
    .input(apiKeyCreateInputSchema)
    .mutation(({ ctx, input }) => ctx.apiKeys.create(input)),

  revoke: onAccount({ permission: "apiKeys:manage" })
    .input(apiKeyRevokeInputSchema)
    .mutation(({ ctx, input }) => ctx.apiKeys.revoke(input.id)),
});
