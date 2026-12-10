import { onAccount } from "../../access-procedures.js";
import { t } from "../../trpc.js";
import { entryPointChosenInputSchema } from "./schemas.js";

export const usageRouter = t.router({
  entryPointChosen: onAccount({ permission: "preferences:manage" })
    .input(entryPointChosenInputSchema)
    .mutation(({ ctx, input }) => {
      ctx.usage.entryPointChosen(input.choice, input.restricted);
    }),
});
