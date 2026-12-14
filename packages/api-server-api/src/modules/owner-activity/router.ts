import { t } from "../../trpc.js";
import { onAccount } from "../../access-procedures.js";

export const ownerActivityRouter = t.router({
  touch: onAccount({ permission: "preferences:manage" }).mutation(({ ctx }) =>
    ctx.ownerActivity.touch(),
  ),
});
