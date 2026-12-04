import { t } from "../../trpc.js";
import { anyoneProcedure } from "../../auth-procedures.js";
import { entryPointChosenInputSchema } from "./schemas.js";

export const usageRouter = t.router({
  entryPointChosen: anyoneProcedure
    .input(entryPointChosenInputSchema)
    .mutation(({ ctx, input }) => {
      ctx.usage.entryPointChosen(input.choice);
    }),
});
