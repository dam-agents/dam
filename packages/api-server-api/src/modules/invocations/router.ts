import { t } from "../../trpc.js";
import { onAgent, agentRef } from "../../access-procedures.js";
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
  tree: onAgent({
    permission: "invocations:read",
    input: invocationsTreeInputSchema,
    agent: (input) => agentRef(input.driverAgentId),
  }).query(({ ctx, input }) => {
    return ctx.invocationsQuery.tree(input);
  }),
  kept: onAgent({
    permission: "invocations:read",
    input: invocationsKeptInputSchema,
    agent: (input) => agentRef(input.driverAgentId),
  }).query(({ ctx, input }) => {
    return ctx.invocationsQuery.kept(input);
  }),
  running: onAgent({
    permission: "invocations:read",
    input: invocationsRunningInputSchema,
    agent: (input) => agentRef(input.driverAgentId),
  }).query(({ ctx, input }) => {
    return ctx.invocationsQuery.running(input);
  }),
  transcript: onAgent({
    permission: "invocations:read",
    input: invocationTranscriptInputSchema,
    agent: (input) => agentRef(input.driverAgentId),
  }).query(({ ctx, input }) => {
    return ctx.invocationsQuery.transcript(input);
  }),
  questions: onAgent({
    permission: "invocations:read",
    input: invocationsQuestionsInputSchema,
    agent: (input) => agentRef(input.driverAgentId),
  }).query(({ ctx, input }) => {
    return ctx.invocationsQuery.questions(input);
  }),
  answer: onAgent({
    permission: "invocations:manage",
    input: invocationAnswerInputSchema,
    agent: (input) => agentRef(input.driverAgentId),
  }).mutation(({ ctx, input }) => {
    return ctx.invocationsControl.answer(input);
  }),
  stop: onAgent({
    permission: "invocations:manage",
    input: invocationStopInputSchema,
    agent: (input) => agentRef(input.driverAgentId),
  }).mutation(({ ctx, input }) => {
    return ctx.invocationsControl.stop(input);
  }),
});
