import { t } from "../../trpc.js";
import {
  agentTarget,
  onAgent,
  operateAgentsProcedure,
  readBoundAgentProcedure,
  readOwnerProcedure,
} from "../../auth-procedures.js";
import {
  invocationAnswerInputSchema,
  invocationsQuestionsInputSchema,
  invocationStopInputSchema,
  invocationsKeptInputSchema,
  invocationTranscriptInputSchema,
  invocationsRunningInputSchema,
  invocationsTreeInputSchema,
} from "./schemas.js";

export const invocationsRouter = t.router({
  tree: onAgent(readOwnerProcedure, null, invocationsTreeInputSchema, (input) =>
    agentTarget(input.driverAgentId),
  ).query(({ ctx, input }) => {
    return ctx.invocationsQuery.tree(input);
  }),
  kept: onAgent(
    readBoundAgentProcedure,
    null,
    invocationsKeptInputSchema,
    (input) => agentTarget(input.driverAgentId),
  ).query(({ ctx, input }) => {
    return ctx.invocationsQuery.kept(input);
  }),
  running: onAgent(
    readBoundAgentProcedure,
    null,
    invocationsRunningInputSchema,
    (input) => agentTarget(input.driverAgentId),
  ).query(({ ctx, input }) => {
    return ctx.invocationsQuery.running(input);
  }),
  transcript: onAgent(
    readOwnerProcedure,
    null,
    invocationTranscriptInputSchema,
    (input) => agentTarget(input.driverAgentId),
  ).query(({ ctx, input }) => {
    return ctx.invocationsQuery.transcript(input);
  }),
  questions: onAgent(
    readBoundAgentProcedure,
    null,
    invocationsQuestionsInputSchema,
    (input) => agentTarget(input.driverAgentId),
  ).query(({ ctx, input }) => {
    return ctx.invocationsQuery.questions(input);
  }),
  answer: onAgent(
    operateAgentsProcedure,
    null,
    invocationAnswerInputSchema,
    (input) => agentTarget(input.driverAgentId),
  ).mutation(({ ctx, input }) => {
    return ctx.invocationsControl.answer(input);
  }),
  stop: onAgent(
    operateAgentsProcedure,
    null,
    invocationStopInputSchema,
    (input) => agentTarget(input.driverAgentId),
  ).mutation(({ ctx, input }) => {
    return ctx.invocationsControl.stop(input);
  }),
});
