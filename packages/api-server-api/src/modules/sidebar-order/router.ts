import { t } from "../../trpc.js";
import {
  browserOnlyProcedure,
  readOwnerProcedure,
  requireWildcardBinding,
} from "../../auth-procedures.js";
import { sidebarOrderAgentsInputSchema } from "./schemas.js";

export const sidebarOrderRouter = t.router({
  get: readOwnerProcedure
    .use(requireWildcardBinding)
    .query(({ ctx }) => ctx.sidebarOrder.get()),

  setAgents: browserOnlyProcedure
    .input(sidebarOrderAgentsInputSchema)
    .mutation(({ ctx, input }) => ctx.sidebarOrder.setAgents(input.agentIds)),
});
