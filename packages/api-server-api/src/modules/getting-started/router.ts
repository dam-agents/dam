import { t } from "../../trpc.js";
import { onAccount } from "../../auth-procedures.js";
import {
  markAvatarPickedInputSchema,
  markUnlockSeenInputSchema,
  setChecklistDismissedInputSchema,
} from "./schemas.js";

export const gettingStartedRouter = t.router({
  progress: onAccount({ needs: "preferences:read" }).query(({ ctx }) =>
    ctx.gettingStarted.progress(),
  ),

  markUnlockSeen: onAccount({ needs: "preferences:manage" })
    .input(markUnlockSeenInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.gettingStarted.markUnlockSeen(input.task),
    ),

  markAvatarPicked: onAccount({ needs: "preferences:manage" })
    .input(markAvatarPickedInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.gettingStarted.markAvatarPicked(input.character),
    ),

  setDismissed: onAccount({ needs: "preferences:manage" })
    .input(setChecklistDismissedInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.gettingStarted.setDismissed(input.dismissed),
    ),
});
