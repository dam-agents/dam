import { t } from "../../trpc.js";
import {
  browserOnlyProcedure,
  readOwnerProcedure,
  requireWildcardBinding,
} from "../../auth-procedures.js";
import { sessionPinKeySchema, sessionPinOrderInputSchema } from "./schemas.js";

export const sessionPinsRouter = t.router({
  list: readOwnerProcedure
    .use(requireWildcardBinding)
    .query(({ ctx }) => ctx.sessionPins.list()),

  pin: browserOnlyProcedure
    .input(sessionPinKeySchema)
    .mutation(({ ctx, input }) => ctx.sessionPins.pin(input)),

  unpin: browserOnlyProcedure
    .input(sessionPinKeySchema)
    .mutation(({ ctx, input }) => ctx.sessionPins.unpin(input)),

  setOrder: browserOnlyProcedure
    .input(sessionPinOrderInputSchema)
    .mutation(({ ctx, input }) => ctx.sessionPins.setOrder(input)),
});
