import { t } from "../../trpc.js";
import { onAgent, agentRef } from "../../access-procedures.js";
import {
  telemetryInvocationTurnsInputSchema,
  telemetryTurnInputSchema,
  telemetryTurnsInputSchema,
} from "./schemas.js";

export const telemetryRouter = t.router({
  turns: onAgent({
    permission: "telemetry:read",
    input: telemetryTurnsInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.telemetry.turns(input);
  }),
  turn: onAgent({
    permission: "telemetry:read",
    input: telemetryTurnInputSchema,
    agent: (input) => agentRef(input.agentId),
  }).query(({ ctx, input }) => {
    return ctx.telemetry.turn(input);
  }),
  invocationTurns: onAgent({
    permission: "telemetry:read",
    input: telemetryInvocationTurnsInputSchema,
    agent: (input) => agentRef(input.driverAgentId),
  }).query(({ ctx, input }) => {
    return ctx.telemetry.invocationTurns(input);
  }),
});
