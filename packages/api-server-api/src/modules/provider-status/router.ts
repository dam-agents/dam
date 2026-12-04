import { t } from "../../trpc.js";
import { acrossAgents } from "../../auth-procedures.js";

export const providerStatusRouter = t.router({
  list: acrossAgents({ needs: "platform:read" }).query(({ ctx }) =>
    ctx.providerStatus.view(),
  ),
});
