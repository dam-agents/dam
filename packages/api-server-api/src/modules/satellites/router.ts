import { t } from "../../trpc.js";
import {
  acrossAgents,
  actsOnAgent,
  agentTarget,
  onAccount,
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
  list: onAccount({ needs: "satellites:read" }).query(({ ctx }) =>
    ctx.satellites.list(),
  ),

  jobs: acrossAgents({ needs: "satellites:read" })
    .input(satelliteNameSchema)
    .query(({ ctx, input }) => ctx.satellites.listJobs(input)),

  grant: actsOnAgent({
    needs: "satellites:manage",
    input: satelliteGrantInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).mutation(({ ctx, input }) => {
    return ctx.satellites.grant(input.satellite, input.agentId);
  }),

  revoke: actsOnAgent({
    needs: "satellites:manage",
    input: satelliteGrantInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).mutation(({ ctx, input }) => {
    return ctx.satellites.revoke(input.satellite, input.agentId);
  }),

  remove: onAccount({ needs: "satellites:manage" })
    .input(satelliteNameSchema)
    .mutation(({ ctx, input }) => ctx.satellites.remove(input)),

  cancelJob: acrossAgents({ needs: "satellites:manage" })
    .input(jobRefSchema)
    .mutation(({ ctx, input }) =>
      ctx.satellites.cancelJob(input.satellite, input.job),
    ),

  connect: onAccount({ needs: "satellites:serve" })
    .input(satelliteConnectInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.satelliteWorker.connect(ctx.user.sub, input.manifest, input.host),
    ),

  claim: onAccount({ needs: "satellites:serve" })
    .input(claimInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.satelliteWorker.claim(ctx.user.sub, input),
    ),

  heartbeat: onAccount({ needs: "satellites:serve" })
    .input(heartbeatInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.satelliteWorker.heartbeat(ctx.user.sub, input),
    ),

  report: onAccount({ needs: "satellites:serve" })
    .input(reportInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.satelliteWorker.report(ctx.user.sub, input),
    ),

  connectFenced: onAccount({ needs: "satellites:serve" })
    .input(connectFencedInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.satelliteWorker.connect(
        ctx.user.sub,
        input.manifest,
        input.host,
        input.resume,
      ),
    ),

  claimFenced: onAccount({ needs: "satellites:serve" })
    .input(claimFencedInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.satelliteWorker.claim(ctx.user.sub, input),
    ),

  heartbeatFenced: onAccount({ needs: "satellites:serve" })
    .input(heartbeatFencedInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.satelliteWorker.heartbeat(ctx.user.sub, input),
    ),

  drainFenced: onAccount({ needs: "satellites:serve" })
    .input(drainFencedInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.satelliteWorker.drain(
        ctx.user.sub,
        input.satellite,
        input.incarnation,
      ),
    ),

  fileResult: onAccount({ needs: "satellites:serve" })
    .input(fileResultInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.satelliteWorker.fileResult(ctx.user.sub, input),
    ),

  reportFenced: onAccount({ needs: "satellites:serve" })
    .input(reportFencedInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.satelliteWorker.report(ctx.user.sub, input),
    ),

  drain: onAccount({ needs: "satellites:serve" })
    .input(drainInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.satelliteWorker.drain(ctx.user.sub, input),
    ),
});
