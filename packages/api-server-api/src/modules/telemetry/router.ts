import { t } from "../../trpc.js";
import {
  agentTarget,
  onAgent,
  readBoundAgentProcedure,
} from "../../auth-procedures.js";
import {
  telemetryInvocationTurnsInputSchema,
  telemetryLogsInputSchema,
  telemetryTurnInputSchema,
  telemetryTurnsInputSchema,
} from "./schemas.js";

export const telemetryRouter = t.router({
  turns: onAgent(
    readBoundAgentProcedure,
    null,
    telemetryTurnsInputSchema,
    (input) => agentTarget(input.agentId),
  ).query(({ ctx, input }) => {
    return ctx.telemetry.turns(input);
  }),
  turn: onAgent(
    readBoundAgentProcedure,
    null,
    telemetryTurnInputSchema,
    (input) => agentTarget(input.agentId),
  ).query(({ ctx, input }) => {
    return ctx.telemetry.turn(input);
  }),
  invocationTurns: onAgent(
    readBoundAgentProcedure,
    null,
    telemetryInvocationTurnsInputSchema,
    (input) => agentTarget(input.driverAgentId),
  ).query(({ ctx, input }) => {
    return ctx.telemetry.invocationTurns(input);
  }),
  logs: onAgent(
    readBoundAgentProcedure,
    null,
    telemetryLogsInputSchema,
    (input) => agentTarget(input.agentId),
  ).query(({ ctx, input }) => {
    return ctx.telemetry.logs(input);
  }),
});
