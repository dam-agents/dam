import { t } from "../../trpc.js";
import { onAccount } from "../../access-procedures.js";
import { sessionPinKeySchema, sessionPinOrderInputSchema } from "./schemas.js";

export const sessionPinsRouter = t.router({
  list: onAccount({ permission: "preferences:read" }).query(({ ctx }) =>
    ctx.sessionPins.list(),
  ),

  pin: onAccount({ permission: "preferences:manage" })
    .input(sessionPinKeySchema)
    .mutation(({ ctx, input }) => ctx.sessionPins.pin(input)),

  unpin: onAccount({ permission: "preferences:manage" })
    .input(sessionPinKeySchema)
    .mutation(({ ctx, input }) => ctx.sessionPins.unpin(input)),

  setOrder: onAccount({ permission: "preferences:manage" })
    .input(sessionPinOrderInputSchema)
    .mutation(({ ctx, input }) => ctx.sessionPins.setOrder(input)),
});
