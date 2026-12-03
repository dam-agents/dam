import { t } from "../../trpc.js";
import { anyoneProcedure } from "../../auth-procedures.js";
import { operatorStatusSchema } from "./schemas.js";

export const operatorRouter = t.router({
  status: anyoneProcedure
    .output(operatorStatusSchema)
    .query(({ ctx }) => ({ isOperator: ctx.user.isOperator === true })),
});
