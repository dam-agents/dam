import { t } from "../../trpc.js";
import {
  agentPermission,
  agentTarget,
  checkAgentBinding,
  operateAgentsProcedure,
  requireWildcardBinding,
  readAgentProcedure,
  serveSatellitesProcedure,
} from "../../auth-procedures.js";
import {
  claimFencedInputSchema,
  claimInputSchema,
  connectFencedInputSchema,
  drainFencedInputSchema,
  drainInputSchema,
  fileResultInputSchema,
  heartbeatFencedInputSchema,
  heartbeatInputSchema,
  jobRefSchema,
  reportFencedInputSchema,
  reportInputSchema,
  satelliteConnectInputSchema,
  satelliteGrantInputSchema,
  satelliteNameSchema,
} from "./schemas.js";

export const satellitesRouter = t.router({
  list: readAgentProcedure
    .use(requireWildcardBinding)
    .query(({ ctx }) => ctx.satellites.list()),

  jobs: readAgentProcedure
    .input(satelliteNameSchema)
    .query(({ ctx, input }) => ctx.satellites.listJobs(input)),

  grant: operateAgentsProcedure
    .input(satelliteGrantInputSchema)
    .use(agentPermission("connections", (input) => agentTarget(input.agentId)))
    .mutation(({ ctx, input }) => {
      checkAgentBinding(ctx, input.agentId);
      return ctx.satellites.grant(input.satellite, input.agentId);
    }),

  revoke: operateAgentsProcedure
    .input(satelliteGrantInputSchema)
    .use(agentPermission("connections", (input) => agentTarget(input.agentId)))
    .mutation(({ ctx, input }) => {
      checkAgentBinding(ctx, input.agentId);
      return ctx.satellites.revoke(input.satellite, input.agentId);
    }),

  remove: operateAgentsProcedure
    .use(requireWildcardBinding)
    .input(satelliteNameSchema)
    .mutation(({ ctx, input }) => ctx.satellites.remove(input)),

  cancelJob: operateAgentsProcedure
    .input(jobRefSchema)
    .mutation(({ ctx, input }) =>
      ctx.satellites.cancelJob(input.satellite, input.job),
    ),

  connect: serveSatellitesProcedure
    .input(satelliteConnectInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.satelliteWorker.connect(ctx.user.sub, input.manifest, input.host),
    ),

  claim: serveSatellitesProcedure
    .input(claimInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.satelliteWorker.claim(ctx.user.sub, input),
    ),

  heartbeat: serveSatellitesProcedure
    .input(heartbeatInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.satelliteWorker.heartbeat(ctx.user.sub, input),
    ),

  report: serveSatellitesProcedure
    .input(reportInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.satelliteWorker.report(ctx.user.sub, input),
    ),

  connectFenced: serveSatellitesProcedure
    .input(connectFencedInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.satelliteWorker.connect(
        ctx.user.sub,
        input.manifest,
        input.host,
        input.resume,
      ),
    ),

  claimFenced: serveSatellitesProcedure
    .input(claimFencedInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.satelliteWorker.claim(ctx.user.sub, input),
    ),

  heartbeatFenced: serveSatellitesProcedure
    .input(heartbeatFencedInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.satelliteWorker.heartbeat(ctx.user.sub, input),
    ),

  drainFenced: serveSatellitesProcedure
    .input(drainFencedInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.satelliteWorker.drain(
        ctx.user.sub,
        input.satellite,
        input.incarnation,
      ),
    ),

  fileResult: serveSatellitesProcedure
    .input(fileResultInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.satelliteWorker.fileResult(ctx.user.sub, input),
    ),

  reportFenced: serveSatellitesProcedure
    .input(reportFencedInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.satelliteWorker.report(ctx.user.sub, input),
    ),

  drain: serveSatellitesProcedure
    .input(drainInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.satelliteWorker.drain(ctx.user.sub, input),
    ),
});
