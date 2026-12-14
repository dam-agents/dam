import { t } from "../../trpc.js";
import { onAccount, onInstall } from "../../access-procedures.js";
import {
  userBudgetRemoveInputSchema,
  userBudgetSetInputSchema,
  userBudgetsListInputSchema,
} from "./schemas.js";

export const budgetsRouter = t.router({
  reserved: onAccount({ permission: "spend:read" }).query(({ ctx }) =>
    ctx.budgets.reserved(),
  ),

  users: t.router({
    list: onInstall({ permission: "install:manage" })
      .input(userBudgetsListInputSchema)
      .query(({ ctx, input }) => ctx.userBudgets.list(input)),

    set: onInstall({ permission: "install:manage" })
      .input(userBudgetSetInputSchema)
      .mutation(({ ctx, input }) => ctx.userBudgets.set(input)),

    remove: onInstall({ permission: "install:manage" })
      .input(userBudgetRemoveInputSchema)
      .mutation(({ ctx, input }) => ctx.userBudgets.remove(input)),
  }),
});
