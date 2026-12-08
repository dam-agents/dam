import { onAgent, agentRef } from "../../access-procedures.js";
import { t } from "../../trpc.js";
import {
  harnessConfigApplyInputSchema,
  harnessConfigDefaultForInputSchema,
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
  status: onAgent({
    permission: "harnessConfig:read",
    input: harnessConfigStatusInputSchema,
    agent: (input) => agentRef(input.agentId),
  })
    .output(harnessConfigStatusSchema)
    .query(({ ctx, input }) => {
      return ctx.harnessConfig.status(input.agentId);
    }),

  snapshot: onAgent({
    permission: "harnessConfig:read",
    input: harnessConfigSnapshotInputSchema,
    agent: (input) => agentRef(input.agentId),
  })
    .output(harnessConfigSnapshotResultSchema)
    .query(({ ctx, input }) => {
      return ctx.harnessConfig.snapshot(input.agentId, input.harness);
    }),

  sessionPair: onAgent({
    permission: "harnessConfig:read",
    input: sessionPairInputSchema,
    agent: (input) => agentRef(input.agentId),
  })
    .output(sessionPairSchema.nullable())
    .query(({ ctx, input }) => {
      return ctx.harnessConfig.sessionPair(input.agentId, input.kind);
    }),

  sessionDefaults: onAgent({
    permission: "harnessConfig:read",
    input: harnessConfigStatusInputSchema,
    agent: (input) => agentRef(input.agentId),
  })
    .output(sessionDefaultsViewSchema)
    .query(({ ctx, input }) => {
      return ctx.harnessConfig.sessionDefaults(input.agentId);
    }),

  defaultFor: onAgent({
    permission: "harnessConfig:read",
    input: harnessConfigDefaultForInputSchema,
    agent: (input) => agentRef(input.agentId),
  })
    .output(sessionPairSchema.nullable())
    .query(({ ctx, input }) => {
      return ctx.harnessConfig.defaultFor(
        input.agentId,
        input.kind,
        input.harness,
      );
    }),

  rememberSessionPair: onAgent({
    permission: "harnessConfig:manage",
    input: rememberSessionPairInputSchema,
    agent: (input) => agentRef(input.agentId),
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

  clearSessionDefault: onAgent({
    permission: "harnessConfig:manage",
    input: clearSessionDefaultInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).mutation(({ ctx, input }) =>
    ctx.harnessConfig.clearSessionDefault(input.agentId, input.kind),
  ),

  setToolApproval: onAgent({
    permission: "harnessConfig:manage",
    input: setToolApprovalInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).mutation(({ ctx, input }) =>
    ctx.harnessConfig.setToolApproval(input.agentId, input.toolApproval),
  ),

  set: onAgent({
    permission: "harnessConfig:manage",
    input: harnessConfigApplyInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).mutation(({ ctx, input }) => {
    const { agentId, ...change } = input;
    return ctx.harnessConfig.apply(agentId, change);
  }),
});
