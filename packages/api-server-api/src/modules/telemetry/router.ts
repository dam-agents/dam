import { t } from "../../trpc.js";
import { onAgent, agentRef } from "../../access-procedures.js";
import {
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
});
