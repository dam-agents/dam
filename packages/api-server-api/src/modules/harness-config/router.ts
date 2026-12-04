import { actsOnAgent, agentTarget } from "../../auth-procedures.js";
import { t } from "../../trpc.js";
import {
  harnessConfigApplyInputSchema,
  harnessConfigDefaultForInputSchema,
  harnessConfigSettledSchema,
  harnessConfigSnapshotInputSchema,
  harnessConfigSnapshotResultSchema,
  rememberSessionPairInputSchema,
  clearSessionDefaultInputSchema,
  sessionDefaultsViewSchema,
  setToolApprovalInputSchema,
  sessionPairInputSchema,
  sessionPairSchema,
  harnessConfigStatusInputSchema,
  harnessConfigStatusSchema,
} from "./schemas.js";

export const harnessConfigRouter = t.router({
  status: actsOnAgent({
    needs: "settings:read",
    input: harnessConfigStatusInputSchema,
    target: (input) => agentTarget(input.agentId),
  })
    .output(harnessConfigStatusSchema)
    .query(({ ctx, input }) => {
      return ctx.harnessConfig.status(input.agentId);
    }),

  settled: actsOnAgent({
    needs: "settings:read",
    input: harnessConfigStatusInputSchema,
    target: (input) => agentTarget(input.agentId),
  })
    .output(harnessConfigSettledSchema)
    .query(({ ctx, input }) => {
      return ctx.harnessConfig.settled(input.agentId);
    }),

  snapshot: actsOnAgent({
    needs: "settings:read",
    input: harnessConfigSnapshotInputSchema,
    target: (input) => agentTarget(input.agentId),
  })
    .output(harnessConfigSnapshotResultSchema)
    .query(({ ctx, input }) => {
      return ctx.harnessConfig.snapshot(input.agentId, input.harness);
    }),

  sessionPair: actsOnAgent({
    needs: "settings:read",
    input: sessionPairInputSchema,
    target: (input) => agentTarget(input.agentId),
  })
    .output(sessionPairSchema.nullable())
    .query(({ ctx, input }) => {
      return ctx.harnessConfig.sessionPair(input.agentId, input.kind);
    }),

  sessionDefaults: actsOnAgent({
    needs: "settings:read",
    input: harnessConfigStatusInputSchema,
    target: (input) => agentTarget(input.agentId),
  })
    .output(sessionDefaultsViewSchema)
    .query(({ ctx, input }) => {
      return ctx.harnessConfig.sessionDefaults(input.agentId);
    }),

  defaultFor: actsOnAgent({
    needs: "settings:read",
    input: harnessConfigDefaultForInputSchema,
    target: (input) => agentTarget(input.agentId),
  })
    .output(sessionPairSchema.nullable())
    .query(({ ctx, input }) => {
      return ctx.harnessConfig.defaultFor(
        input.agentId,
        input.kind,
        input.harness,
      );
    }),

  rememberSessionPair: actsOnAgent({
    needs: "settings:manage",
    input: rememberSessionPairInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).mutation(({ ctx, input }) => {
    const { agentId, kind, profileId, platformSubagentProfileId, ...pair } =
      input;
    return ctx.harnessConfig.rememberSessionPair(agentId, kind, pair, {
      ...(profileId !== undefined && { profileId }),
      ...(platformSubagentProfileId !== undefined && {
        platformSubagentProfileId,
      }),
    });
  }),

  clearSessionDefault: actsOnAgent({
    needs: "settings:manage",
    input: clearSessionDefaultInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).mutation(({ ctx, input }) =>
    ctx.harnessConfig.clearSessionDefault(input.agentId, input.kind),
  ),

  setToolApproval: actsOnAgent({
    needs: "settings:manage",
    input: setToolApprovalInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).mutation(({ ctx, input }) =>
    ctx.harnessConfig.setToolApproval(input.agentId, input.toolApproval),
  ),

  set: actsOnAgent({
    needs: "settings:manage",
    input: harnessConfigApplyInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).mutation(({ ctx, input }) => {
    const { agentId, ...change } = input;
    return ctx.harnessConfig.apply(agentId, change);
  }),
});
