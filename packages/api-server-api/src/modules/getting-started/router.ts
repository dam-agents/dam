import { t } from "../../trpc.js";
import { onAccount } from "../../access-procedures.js";
import {
  markAvatarPickedInputSchema,
  markUnlockSeenInputSchema,
  setChecklistDismissedInputSchema,
} from "./schemas.js";

export const gettingStartedRouter = t.router({
  progress: onAccount({ permission: "preferences:read" }).query(({ ctx }) =>
    ctx.gettingStarted.progress(),
  ),

  markUnlockSeen: onAccount({ permission: "preferences:manage" })
    .input(markUnlockSeenInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.gettingStarted.markUnlockSeen(input.task),
    ),

  markAvatarPicked: onAccount({ permission: "preferences:manage" })
    .input(markAvatarPickedInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.gettingStarted.markAvatarPicked(input.character),
    ),

  setDismissed: onAccount({ permission: "preferences:manage" })
    .input(setChecklistDismissedInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.gettingStarted.setDismissed(input.dismissed),
    ),
});
