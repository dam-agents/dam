import { TRPCError } from "@trpc/server";
import { onAccount } from "../../access-procedures.js";
import { t } from "../../trpc.js";
import {
  e2eAgentIdInputSchema,
  e2eGetEnvInputSchema,
  e2ePerformFetchInputSchema,
  e2eSetScriptInputSchema,
  getEnvResultSchema,
  getReceivedPromptsResultSchema,
  performFetchResultSchema,
  resetResultSchema,
  slackFireCommandInputSchema,
  slackFireCommandResultSchema,
  slackConnectWorkspaceInputSchema,
  slackFireMentionInputSchema,
  slackFireMessageInputSchema,
  slackReadOutboundResultSchema,
  slackImportHelmTokenInputSchema,
  slackSetChannelsInputSchema,
  slackAddMemberInputSchema,
  slackRenewTokensInputSchema,
  slackTokenStateInputSchema,
  slackTokenStateResultSchema,
} from "./schemas.js";

/* UNIT_BOUNDARY_DESCRIPTION: a test hook. It drives the caller's own Agents and test channels, so it needs managing sessions on the caller's account; on an install that does not run end-to-end tests it then answers as a procedure that does not exist, before its input is read. Every procedure of this router starts here, so a new hook cannot be reachable where the others are not. */
const testHook = onAccount({ permission: "sessions:manage" }).use(
  ({ ctx, next }) => {
    if (!ctx.e2eEnabled) throw new TRPCError({ code: "NOT_FOUND" });
    return next();
  },
);

export const e2eRouter = t.router({
  setScript: testHook
    .input(e2eSetScriptInputSchema)
    .output(resetResultSchema)
    .mutation(({ ctx, input }) => {
      return ctx.e2e.setScript(input.agentId, input.script);
    }),

  getReceivedPrompts: testHook
    .input(e2eAgentIdInputSchema)
    .output(getReceivedPromptsResultSchema)
    .query(({ ctx, input }) => {
      return ctx.e2e.getReceivedPrompts(input.agentId);
    }),

  getEnv: testHook
    .input(e2eGetEnvInputSchema)
    .output(getEnvResultSchema)
    .query(({ ctx, input }) => {
      return ctx.e2e.getEnv(input.agentId, input.name);
    }),

  performFetch: testHook
    .input(e2ePerformFetchInputSchema)
    .output(performFetchResultSchema)
    .mutation(({ ctx, input }) => {
      return ctx.e2e.performFetch(input.agentId, {
        url: input.url,
        method: input.method,
        headers: input.headers,
        body: input.body,
        timeoutMs: input.timeoutMs,
      });
    }),

  slackFireMention: testHook
    .input(slackFireMentionInputSchema)
    .output(resetResultSchema)
    .mutation(({ ctx, input }) => {
      return ctx.e2e.slackFireMention(input);
    }),

  slackFireMessage: testHook
    .input(slackFireMessageInputSchema)
    .output(resetResultSchema)
    .mutation(({ ctx, input }) => {
      return ctx.e2e.slackFireMessage(input);
    }),

  slackFireCommand: testHook
    .input(slackFireCommandInputSchema)
    .output(slackFireCommandResultSchema)
    .mutation(({ ctx, input }) => {
      return ctx.e2e.slackFireCommand(input);
    }),

  slackReadOutbound: testHook
    .output(slackReadOutboundResultSchema)
    .query(({ ctx }) => {
      return ctx.e2e.slackReadOutbound();
    }),

  slackConnectWorkspace: testHook
    .input(slackConnectWorkspaceInputSchema)
    .mutation(async ({ ctx, input }) => {
      return ctx.e2e.slackConnectWorkspace(input);
    }),

  slackResetOutbound: testHook.output(resetResultSchema).mutation(({ ctx }) => {
    return ctx.e2e.slackResetOutbound();
  }),

  slackSetChannels: testHook
    .input(slackSetChannelsInputSchema)
    .output(resetResultSchema)
    .mutation(({ ctx, input }) => {
      return ctx.e2e.slackSetChannels(input);
    }),

  slackAddMember: testHook
    .input(slackAddMemberInputSchema)
    .output(resetResultSchema)
    .mutation(({ ctx, input }) => {
      return ctx.e2e.slackAddMember(ctx.access.account, input);
    }),

  slackEnableTokenRotation: testHook
    .output(resetResultSchema)
    .mutation(({ ctx }) => {
      return ctx.e2e.slackEnableTokenRotation();
    }),

  slackImportHelmToken: testHook
    .input(slackImportHelmTokenInputSchema)
    .output(resetResultSchema)
    .mutation(({ ctx, input }) => {
      return ctx.e2e.slackImportHelmToken(input);
    }),

  slackRenewTokens: testHook
    .input(slackRenewTokensInputSchema)
    .output(resetResultSchema)
    .mutation(({ ctx, input }) => {
      return ctx.e2e.slackRenewTokens(input);
    }),

  slackTokenState: testHook
    .input(slackTokenStateInputSchema)
    .output(slackTokenStateResultSchema)
    .query(({ ctx, input }) => {
      return ctx.e2e.slackTokenState(input);
    }),
});
