import { t } from "../../trpc.js";
import { onAgents, onAccount } from "../../access-procedures.js";
import { featureSetFlagInputSchema } from "./schemas.js";

export const featuresRouter = t.router({
  flags: onAgents({ permission: "platform:read" }).query(({ ctx }) =>
    ctx.features.flags(),
  ),

  install: onAgents({ permission: "platform:read" }).query(({ ctx }) => ({
    features: ctx.featureModes,
    telemetryBackend: ctx.telemetryBackend,
    ...(ctx.sentry && { sentry: ctx.sentry }),
  })),

  setFlag: onAccount({ permission: "preferences:manage" })
    .input(featureSetFlagInputSchema)
    .mutation(async ({ ctx, input }) => {
      const flags = await ctx.features.setFlag(input.feature, input.enabled);
      // UNIT_BOUNDARY_DESCRIPTION: what a switch makes or takes away for this person, since a flag change makes no new request context. Switching the security check on gives their assistant the weekly check, and switching it off takes that Schedule and its last report away. A step that failed puts the switch back, so the person is not shown a switch that promises what nothing made, and its error reaches them.
      const follow =
        input.feature === "security-check"
          ? input.enabled
            ? () => ctx.securityChecks.enable()
            : () => ctx.securityChecks.disable()
          : undefined;
      if (follow === undefined) return flags;
      try {
        await follow();
        return flags;
      } catch (err) {
        await ctx.features
          .setFlag(input.feature, !input.enabled)
          .catch(() => undefined);
        throw err;
      }
    }),
});
