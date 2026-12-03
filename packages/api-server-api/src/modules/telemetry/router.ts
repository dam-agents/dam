import { t } from "../../trpc.js";
import {
  checkAgentBinding,
  readBoundAgentProcedure,
} from "../../auth-procedures.js";
import {
  telemetryInvocationTurnsInputSchema,
  telemetryLogsInputSchema,
  telemetryTurnInputSchema,
  telemetryTurnsInputSchema,
} from "./schemas.js";

export const telemetryRouter = t.router({
  turns: readBoundAgentProcedure
    .input(telemetryTurnsInputSchema)
    .query(({ ctx, input }) => {
      checkAgentBinding(ctx, input.agentId);
      return ctx.telemetry.turns(input);
    }),
  turn: readBoundAgentProcedure
    .input(telemetryTurnInputSchema)
    .query(({ ctx, input }) => {
      checkAgentBinding(ctx, input.agentId);
      return ctx.telemetry.turn(input);
    }),
  invocationTurns: readBoundAgentProcedure
    .input(telemetryInvocationTurnsInputSchema)
    .query(({ ctx, input }) => {
      checkAgentBinding(ctx, input.driverAgentId);
      return ctx.telemetry.invocationTurns(input);
    }),
  logs: readBoundAgentProcedure
    .input(telemetryLogsInputSchema)
    .query(({ ctx, input }) => {
      if (input.agentId) checkAgentBinding(ctx, input.agentId);
      return ctx.telemetry.logs(input);
    }),
});
