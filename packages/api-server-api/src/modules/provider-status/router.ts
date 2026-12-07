import { t } from "../../trpc.js";
import { onAgents } from "../../access-procedures.js";

export const providerStatusRouter = t.router({
  list: onAgents({ permission: "platform:read" }).query(({ ctx }) =>
    ctx.providerStatus.view(),
  ),
});
