import { onAccount } from "../../access-procedures.js";
import { t } from "../../trpc.js";
import { signedInEmailOf } from "../access/principals.js";

export const eventsRouter = t.router({
  owner: onAccount({ permission: "feed:read" }).subscription(
    ({ ctx, signal }) =>
      ctx.liveEvents.ownerStream(
        { sub: ctx.access.account, editorEmail: signedInEmailOf(ctx.caller) },
        signal,
      ),
  ),
});
