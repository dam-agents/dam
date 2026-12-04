import { t } from "../../trpc.js";
import { agentTarget, actsOnAgent } from "../../auth-procedures.js";
import {
  telemetryInvocationTurnsInputSchema,
  telemetryLogsInputSchema,
  telemetryTurnInputSchema,
  telemetryTurnsInputSchema,
} from "./schemas.js";

export const telemetryRouter = t.router({
  turns: actsOnAgent({
    needs: "telemetry:read",
    input: telemetryTurnsInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.telemetry.turns(input);
  }),
  turn: actsOnAgent({
    needs: "telemetry:read",
    input: telemetryTurnInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.telemetry.turn(input);
  }),
  invocationTurns: actsOnAgent({
    needs: "telemetry:read",
    input: telemetryInvocationTurnsInputSchema,
    target: (input) => agentTarget(input.driverAgentId),
  }).query(({ ctx, input }) => {
    return ctx.telemetry.invocationTurns(input);
  }),
  logs: actsOnAgent({
    needs: "telemetry:read",
    input: telemetryLogsInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.telemetry.logs(input);
  }),
});
