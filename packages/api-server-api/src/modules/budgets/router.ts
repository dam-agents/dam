import { t } from "../../trpc.js";
import { onAccount } from "../../auth-procedures.js";
import {
  userBudgetRemoveInputSchema,
  userBudgetSetInputSchema,
  userBudgetsListInputSchema,
} from "./schemas.js";

export const budgetsRouter = t.router({
  reserved: onAccount({ needs: "spend:read" }).query(({ ctx }) =>
    ctx.budgets.reserved(),
  ),

  users: t.router({
    list: onAccount({ needs: "install:manage" })
      .input(userBudgetsListInputSchema)
      .query(({ ctx, input }) => ctx.userBudgets.list(input)),

    set: onAccount({ needs: "install:manage" })
      .input(userBudgetSetInputSchema)
      .mutation(({ ctx, input }) => ctx.userBudgets.set(input)),

    remove: onAccount({ needs: "install:manage" })
      .input(userBudgetRemoveInputSchema)
      .mutation(({ ctx, input }) => ctx.userBudgets.remove(input)),
  }),
});
