import { t } from "../../trpc.js";
import { agentTarget, actsOnAgent } from "../../auth-procedures.js";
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
  tree: actsOnAgent({
    needs: "invocations:read",
    everyAgent: true,
    input: invocationsTreeInputSchema,
    target: (input) => agentTarget(input.driverAgentId),
  }).query(({ ctx, input }) => {
    return ctx.invocationsQuery.tree(input);
  }),
  kept: actsOnAgent({
    needs: "invocations:read",
    input: invocationsKeptInputSchema,
    target: (input) => agentTarget(input.driverAgentId),
  }).query(({ ctx, input }) => {
    return ctx.invocationsQuery.kept(input);
  }),
  running: actsOnAgent({
    needs: "invocations:read",
    input: invocationsRunningInputSchema,
    target: (input) => agentTarget(input.driverAgentId),
  }).query(({ ctx, input }) => {
    return ctx.invocationsQuery.running(input);
  }),
  transcript: actsOnAgent({
    needs: "invocations:read",
    everyAgent: true,
    input: invocationTranscriptInputSchema,
    target: (input) => agentTarget(input.driverAgentId),
  }).query(({ ctx, input }) => {
    return ctx.invocationsQuery.transcript(input);
  }),
  questions: actsOnAgent({
    needs: "invocations:read",
    input: invocationsQuestionsInputSchema,
    target: (input) => agentTarget(input.driverAgentId),
  }).query(({ ctx, input }) => {
    return ctx.invocationsQuery.questions(input);
  }),
  answer: actsOnAgent({
    needs: "invocations:manage",
    input: invocationAnswerInputSchema,
    target: (input) => agentTarget(input.driverAgentId),
  }).mutation(({ ctx, input }) => {
    return ctx.invocationsControl.answer(input);
  }),
  stop: actsOnAgent({
    needs: "invocations:manage",
    input: invocationStopInputSchema,
    target: (input) => agentTarget(input.driverAgentId),
  }).mutation(({ ctx, input }) => {
    return ctx.invocationsControl.stop(input);
  }),
});
