import { t } from "../../trpc.js";
import { onAccount } from "../../access-procedures.js";
import { sidebarOrderAgentsInputSchema } from "./schemas.js";

export const sidebarOrderRouter = t.router({
  get: onAccount({ permission: "preferences:read" }).query(({ ctx }) =>
    ctx.sidebarOrder.get(),
  ),

  setAgents: onAccount({ permission: "preferences:manage" })
    .input(sidebarOrderAgentsInputSchema)
    .mutation(({ ctx, input }) => ctx.sidebarOrder.setAgents(input.agentIds)),
});
