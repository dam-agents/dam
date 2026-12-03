import { t } from "../../trpc.js";
import { ownerActProcedure } from "../../auth-procedures.js";
import { entryPointChosenInputSchema } from "./schemas.js";

export const usageRouter = t.router({
  entryPointChosen: ownerActProcedure
    .input(entryPointChosenInputSchema)
    .mutation(({ ctx, input }) => {
      ctx.usage.entryPointChosen(input.choice);
    }),
});
