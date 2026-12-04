import { t } from "../../trpc.js";
import { onAccount } from "../../auth-procedures.js";
import { sidebarOrderAgentsInputSchema } from "./schemas.js";

export const sidebarOrderRouter = t.router({
  get: onAccount({ needs: "preferences:read" }).query(({ ctx }) =>
    ctx.sidebarOrder.get(),
  ),

  setAgents: onAccount({ needs: "preferences:manage" })
    .input(sidebarOrderAgentsInputSchema)
    .mutation(({ ctx, input }) => ctx.sidebarOrder.setAgents(input.agentIds)),
});
