import { t } from "../../trpc.js";
import { onAccount } from "../../auth-procedures.js";
import { sessionPinKeySchema } from "./schemas.js";

export const sessionPinsRouter = t.router({
  list: onAccount({ needs: "preferences:read" }).query(({ ctx }) =>
    ctx.sessionPins.list(),
  ),

  pin: onAccount({ needs: "preferences:manage" })
    .input(sessionPinKeySchema)
    .mutation(({ ctx, input }) => ctx.sessionPins.pin(input)),

  unpin: onAccount({ needs: "preferences:manage" })
    .input(sessionPinKeySchema)
    .mutation(({ ctx, input }) => ctx.sessionPins.unpin(input)),
});
