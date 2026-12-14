import { t } from "../../trpc.js";
import { onAccount } from "../../access-procedures.js";
import { assistantFirstResultInputSchema } from "./schemas.js";

export const assistantsRouter = t.router({
  state: onAccount({ permission: "assistant:manage" }).query(({ ctx }) =>
    ctx.assistants.state(),
  ),
  /* UNIT_BOUNDARY_DESCRIPTION: the assistant's own report of the person's first result, over the Connection that lets it act as them. It takes the write scope an Agent's own key carries, and an unrestricted key: the record it writes is the person's, not one Agent's, so a key bound to some agents may not reach it. */
  recordFirstResult: onAccount({ permission: "firstResult:manage" })
    .input(assistantFirstResultInputSchema)
    .mutation(({ ctx, input }) => ctx.assistants.recordFirstResult(input)),
  resetOnboarding: onAccount({ permission: "assistant:manage" }).mutation(
    ({ ctx }) => ctx.assistants.resetOnboarding(),
  ),
  markWelcomed: onAccount({ permission: "assistant:manage" }).mutation(
    ({ ctx }) => ctx.assistants.markWelcomed(),
  ),
});
