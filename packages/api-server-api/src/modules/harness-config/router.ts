import {
  onAgent,
  agentTarget,
  checkAgentBinding,
  manageAgentsProcedure,
  readBoundAgentProcedure,
} from "../../auth-procedures.js";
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
  status: onAgent(
    readBoundAgentProcedure,
    "view",
    harnessConfigStatusInputSchema,
    (input) => agentTarget(input.agentId),
  )
    .output(harnessConfigStatusSchema)
    .query(({ ctx, input }) => {
      checkAgentBinding(ctx, input.agentId);
      return ctx.harnessConfig.status(input.agentId);
    }),

  settled: onAgent(
    readBoundAgentProcedure,
    "view",
    harnessConfigStatusInputSchema,
    (input) => agentTarget(input.agentId),
  )
    .output(harnessConfigSettledSchema)
    .query(({ ctx, input }) => {
      checkAgentBinding(ctx, input.agentId);
      return ctx.harnessConfig.settled(input.agentId);
    }),

  snapshot: onAgent(
    readBoundAgentProcedure,
    "view",
    harnessConfigSnapshotInputSchema,
    (input) => agentTarget(input.agentId),
  )
    .output(harnessConfigSnapshotResultSchema)
    .query(({ ctx, input }) => {
      checkAgentBinding(ctx, input.agentId);
      return ctx.harnessConfig.snapshot(input.agentId, input.harness);
    }),

  sessionPair: onAgent(
    readBoundAgentProcedure,
    "view",
    sessionPairInputSchema,
    (input) => agentTarget(input.agentId),
  )
    .output(sessionPairSchema.nullable())
    .query(({ ctx, input }) => {
      checkAgentBinding(ctx, input.agentId);
      return ctx.harnessConfig.sessionPair(input.agentId, input.kind);
    }),

  sessionDefaults: onAgent(
    readBoundAgentProcedure,
    "view",
    harnessConfigStatusInputSchema,
    (input) => agentTarget(input.agentId),
  )
    .output(sessionDefaultsViewSchema)
    .query(({ ctx, input }) => {
      checkAgentBinding(ctx, input.agentId);
      return ctx.harnessConfig.sessionDefaults(input.agentId);
    }),

  defaultFor: onAgent(
    readBoundAgentProcedure,
    "view",
    harnessConfigDefaultForInputSchema,
    (input) => agentTarget(input.agentId),
  )
    .output(sessionPairSchema.nullable())
    .query(({ ctx, input }) => {
      checkAgentBinding(ctx, input.agentId);
      return ctx.harnessConfig.defaultFor(
        input.agentId,
        input.kind,
        input.harness,
      );
    }),

  rememberSessionPair: onAgent(
    manageAgentsProcedure,
    "settings",
    rememberSessionPairInputSchema,
    (input) => agentTarget(input.agentId),
  ).mutation(({ ctx, input }) => {
    const { agentId, kind, profileId, platformSubagentProfileId, ...pair } =
      input;
    return ctx.harnessConfig.rememberSessionPair(agentId, kind, pair, {
      ...(profileId !== undefined && { profileId }),
      ...(platformSubagentProfileId !== undefined && {
        platformSubagentProfileId,
      }),
    });
  }),

  clearSessionDefault: onAgent(
    manageAgentsProcedure,
    "settings",
    clearSessionDefaultInputSchema,
    (input) => agentTarget(input.agentId),
  ).mutation(({ ctx, input }) =>
    ctx.harnessConfig.clearSessionDefault(input.agentId, input.kind),
  ),

  setToolApproval: onAgent(
    manageAgentsProcedure,
    "settings",
    setToolApprovalInputSchema,
    (input) => agentTarget(input.agentId),
  ).mutation(({ ctx, input }) =>
    ctx.harnessConfig.setToolApproval(input.agentId, input.toolApproval),
  ),

  set: onAgent(
    manageAgentsProcedure,
    "settings",
    harnessConfigApplyInputSchema,
    (input) => agentTarget(input.agentId),
  ).mutation(({ ctx, input }) => {
    const { agentId, ...change } = input;
    return ctx.harnessConfig.apply(agentId, change);
  }),
});
