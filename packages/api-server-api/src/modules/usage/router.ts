import { onAccount } from "../../access-procedures.js";
import { t } from "../../trpc.js";
import { entryPointChosenInputSchema, uiEventsInputSchema } from "./schemas.js";

export const usageRouter = t.router({
  entryPointChosen: onAccount({ permission: "preferences:manage" })
    .input(entryPointChosenInputSchema)
    .mutation(({ ctx, input }) => {
      ctx.usage.entryPointChosen(input.choice, input.restricted);
    }),
  uiTelemetry: onAccount({ permission: "preferences:read" }).query(({ ctx }) =>
    ctx.usage.uiTelemetry(),
  ),
  uiEvents: onAccount({ permission: "preferences:manage" })
    .input(uiEventsInputSchema)
    .mutation(({ ctx, input }) => ctx.usage.uiEvents(input)),
});
