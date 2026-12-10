import { t } from "../../trpc.js";
import {
  agentRef,
  onAccount,
  onAgent,
  onAgents,
} from "../../access-procedures.js";
import {
  claimFencedInputSchema,
  connectFencedInputSchema,
  drainFencedInputSchema,
  drainInputSchema,
  fileResultInputSchema,
  heartbeatFencedInputSchema,
  jobRefSchema,
  reportFencedInputSchema,
  satelliteConnectInputSchema,
  satelliteGrantInputSchema,
  satelliteNameSchema,
} from "./schemas.js";

export const satellitesRouter = t.router({
  list: onAccount({ permission: "satellites:read" }).query(({ ctx }) =>
    ctx.satellites.list(),
  ),

  jobs: onAgents({ permission: "satellites:read" })
    .input(satelliteNameSchema)
    .query(({ ctx, input }) => ctx.satellites.listJobs(input)),

  grant: onAgent({
    permission: "satellites:manage",
    input: satelliteGrantInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).mutation(({ ctx, input }) =>
    ctx.satellites.grant(input.satellite, input.agentId),
  ),

  revoke: onAgent({
    permission: "satellites:manage",
    input: satelliteGrantInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).mutation(({ ctx, input }) =>
    ctx.satellites.revoke(input.satellite, input.agentId),
  ),

  remove: onAccount({ permission: "satellites:manage" })
    .input(satelliteNameSchema)
    .mutation(({ ctx, input }) => ctx.satellites.remove(input)),

  cancelJob: onAgents({ permission: "satellites:manage" })
    .input(jobRefSchema)
    .mutation(({ ctx, input }) =>
      ctx.satellites.cancelJob(input.satellite, input.job),
    ),

  connect: onAccount({ permission: "satelliteJobs:manage" })
    .input(satelliteConnectInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.satelliteWorker.connect(
        ctx.access.account,
        input.manifest,
        input.host,
      ),
    ),

  connectFenced: onAccount({ permission: "satelliteJobs:manage" })
    .input(connectFencedInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.satelliteWorker.connect(
        ctx.access.account,
        input.manifest,
        input.host,
        input.resume,
      ),
    ),

  claimFenced: onAccount({ permission: "satelliteJobs:manage" })
    .input(claimFencedInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.satelliteWorker.claim(ctx.access.account, input),
    ),

  heartbeatFenced: onAccount({ permission: "satelliteJobs:manage" })
    .input(heartbeatFencedInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.satelliteWorker.heartbeat(ctx.access.account, input),
    ),

  drainFenced: onAccount({ permission: "satelliteJobs:manage" })
    .input(drainFencedInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.satelliteWorker.drain(
        ctx.access.account,
        input.satellite,
        input.incarnation,
      ),
    ),

  fileResult: onAccount({ permission: "satelliteJobs:manage" })
    .input(fileResultInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.satelliteWorker.fileResult(ctx.access.account, input),
    ),

  reportFenced: onAccount({ permission: "satelliteJobs:manage" })
    .input(reportFencedInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.satelliteWorker.report(ctx.access.account, input),
    ),

  drain: onAccount({ permission: "satelliteJobs:manage" })
    .input(drainInputSchema)
    .mutation(({ ctx, input }) =>
      ctx.satelliteWorker.drain(ctx.access.account, input),
    ),
});
