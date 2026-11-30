import {
  agentPermission,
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
  status: readBoundAgentProcedure
    .input(harnessConfigStatusInputSchema)
    .use(agentPermission("view", (input) => agentTarget(input.agentId)))
    .output(harnessConfigStatusSchema)
    .query(({ ctx, input }) => {
      checkAgentBinding(ctx, input.agentId);
      return ctx.harnessConfig.status(input.agentId);
    }),

  settled: readBoundAgentProcedure
    .input(harnessConfigStatusInputSchema)
    .use(agentPermission("view", (input) => agentTarget(input.agentId)))
    .output(harnessConfigSettledSchema)
    .query(({ ctx, input }) => {
      checkAgentBinding(ctx, input.agentId);
      return ctx.harnessConfig.settled(input.agentId);
    }),

  snapshot: readBoundAgentProcedure
    .input(harnessConfigSnapshotInputSchema)
    .use(agentPermission("view", (input) => agentTarget(input.agentId)))
    .output(harnessConfigSnapshotResultSchema)
    .query(({ ctx, input }) => {
      checkAgentBinding(ctx, input.agentId);
      return ctx.harnessConfig.snapshot(input.agentId, input.harness);
    }),

  sessionPair: readBoundAgentProcedure
    .input(sessionPairInputSchema)
    .use(agentPermission("view", (input) => agentTarget(input.agentId)))
    .output(sessionPairSchema.nullable())
    .query(({ ctx, input }) => {
      checkAgentBinding(ctx, input.agentId);
      return ctx.harnessConfig.sessionPair(input.agentId, input.kind);
    }),

  sessionDefaults: readBoundAgentProcedure
    .input(harnessConfigStatusInputSchema)
    .use(agentPermission("view", (input) => agentTarget(input.agentId)))
    .output(sessionDefaultsViewSchema)
    .query(({ ctx, input }) => {
      checkAgentBinding(ctx, input.agentId);
      return ctx.harnessConfig.sessionDefaults(input.agentId);
    }),

  defaultFor: readBoundAgentProcedure
    .input(harnessConfigDefaultForInputSchema)
    .use(agentPermission("view", (input) => agentTarget(input.agentId)))
    .output(sessionPairSchema.nullable())
    .query(({ ctx, input }) => {
      checkAgentBinding(ctx, input.agentId);
      return ctx.harnessConfig.defaultFor(
        input.agentId,
        input.kind,
        input.harness,
      );
    }),

  rememberSessionPair: manageAgentsProcedure
    .input(rememberSessionPairInputSchema)
    .use(agentPermission("settings", (input) => agentTarget(input.agentId)))
    .mutation(({ ctx, input }) => {
      const { agentId, kind, profileId, platformSubagentProfileId, ...pair } =
        input;
      return ctx.harnessConfig.rememberSessionPair(agentId, kind, pair, {
        ...(profileId !== undefined && { profileId }),
        ...(platformSubagentProfileId !== undefined && {
          platformSubagentProfileId,
        }),
      });
    }),

  clearSessionDefault: manageAgentsProcedure
    .input(clearSessionDefaultInputSchema)
    .use(agentPermission("settings", (input) => agentTarget(input.agentId)))
    .mutation(({ ctx, input }) =>
      ctx.harnessConfig.clearSessionDefault(input.agentId, input.kind),
    ),

  setToolApproval: manageAgentsProcedure
    .input(setToolApprovalInputSchema)
    .use(agentPermission("settings", (input) => agentTarget(input.agentId)))
    .mutation(({ ctx, input }) =>
      ctx.harnessConfig.setToolApproval(input.agentId, input.toolApproval),
    ),

  set: manageAgentsProcedure
    .input(harnessConfigApplyInputSchema)
    .use(agentPermission("settings", (input) => agentTarget(input.agentId)))
    .mutation(({ ctx, input }) => {
      const { agentId, ...change } = input;
      return ctx.harnessConfig.apply(agentId, change);
    }),
});
