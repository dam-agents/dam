import { t } from "../../trpc.js";
import { onAccount } from "../../auth-procedures.js";

export const ownerActivityRouter = t.router({
  touch: onAccount({ needs: "preferences:manage" }).mutation(({ ctx }) =>
    ctx.ownerActivity.touch(),
  ),
});
