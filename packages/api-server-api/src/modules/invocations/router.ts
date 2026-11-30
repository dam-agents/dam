import { t } from "../../trpc.js";
import {
  checkAgentBinding,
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
  tree: readOwnerProcedure
    .input(invocationsTreeInputSchema)
    .query(({ ctx, input }) => {
      checkAgentBinding(ctx, input.driverAgentId);
      return ctx.invocationsQuery.tree(input);
    }),
  kept: readBoundAgentProcedure
    .input(invocationsKeptInputSchema)
    .query(({ ctx, input }) => {
      checkAgentBinding(ctx, input.driverAgentId);
      return ctx.invocationsQuery.kept(input);
    }),
  running: readBoundAgentProcedure
    .input(invocationsRunningInputSchema)
    .query(({ ctx, input }) => {
      checkAgentBinding(ctx, input.driverAgentId);
      return ctx.invocationsQuery.running(input);
    }),
  transcript: readOwnerProcedure
    .input(invocationTranscriptInputSchema)
    .query(({ ctx, input }) => {
      checkAgentBinding(ctx, input.driverAgentId);
      return ctx.invocationsQuery.transcript(input);
    }),
  questions: readBoundAgentProcedure
    .input(invocationsQuestionsInputSchema)
    .query(({ ctx, input }) => {
      checkAgentBinding(ctx, input.driverAgentId);
      return ctx.invocationsQuery.questions(input);
    }),
  answer: operateAgentsProcedure
    .input(invocationAnswerInputSchema)
    .mutation(({ ctx, input }) => {
      checkAgentBinding(ctx, input.driverAgentId);
      return ctx.invocationsControl.answer(input);
    }),
  stop: operateAgentsProcedure
    .input(invocationStopInputSchema)
    .mutation(({ ctx, input }) => {
      checkAgentBinding(ctx, input.driverAgentId);
      return ctx.invocationsControl.stop(input);
    }),
});
