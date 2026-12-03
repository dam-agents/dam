import { TRPCError } from "@trpc/server";
import { t } from "../../trpc.js";
import { anyoneProcedure } from "../../auth-procedures.js";
import {
  e2eAgentIdInputSchema,
  e2eGetEnvInputSchema,
  e2ePerformFetchInputSchema,
  e2eSetScriptInputSchema,
  e2eSpawnInvocationInputSchema,
  spawnInvocationResultSchema,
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

function gate(ctx: { e2eEnabled: boolean }): void {
  if (!ctx.e2eEnabled) throw new TRPCError({ code: "NOT_FOUND" });
}

export const e2eRouter = t.router({
  setScript: anyoneProcedure
    .input(e2eSetScriptInputSchema)
    .output(resetResultSchema)
    .mutation(({ ctx, input }) => {
      gate(ctx);
      return ctx.e2e.setScript(input.agentId, input.script);
    }),

  getReceivedPrompts: anyoneProcedure
    .input(e2eAgentIdInputSchema)
    .output(getReceivedPromptsResultSchema)
    .query(({ ctx, input }) => {
      gate(ctx);
      return ctx.e2e.getReceivedPrompts(input.agentId);
    }),

  getEnv: anyoneProcedure
    .input(e2eGetEnvInputSchema)
    .output(getEnvResultSchema)
    .query(({ ctx, input }) => {
      gate(ctx);
      return ctx.e2e.getEnv(input.agentId, input.name);
    }),

  spawnInvocation: anyoneProcedure
    .input(e2eSpawnInvocationInputSchema)
    .output(spawnInvocationResultSchema)
    .mutation(({ ctx, input }) => {
      gate(ctx);
      const { agentId, ...rest } = input;
      return ctx.e2e.spawnInvocation(agentId, rest);
    }),

  performFetch: anyoneProcedure
    .input(e2ePerformFetchInputSchema)
    .output(performFetchResultSchema)
    .mutation(({ ctx, input }) => {
      gate(ctx);
      return ctx.e2e.performFetch(input.agentId, {
        url: input.url,
        headers: input.headers,
        timeoutMs: input.timeoutMs,
      });
    }),

  slackFireMention: anyoneProcedure
    .input(slackFireMentionInputSchema)
    .output(resetResultSchema)
    .mutation(({ ctx, input }) => {
      gate(ctx);
      return ctx.e2e.slackFireMention(input);
    }),

  slackFireMessage: anyoneProcedure
    .input(slackFireMessageInputSchema)
    .output(resetResultSchema)
    .mutation(({ ctx, input }) => {
      gate(ctx);
      return ctx.e2e.slackFireMessage(input);
    }),

  slackFireCommand: anyoneProcedure
    .input(slackFireCommandInputSchema)
    .output(slackFireCommandResultSchema)
    .mutation(({ ctx, input }) => {
      gate(ctx);
      return ctx.e2e.slackFireCommand(input);
    }),

  slackReadOutbound: anyoneProcedure
    .output(slackReadOutboundResultSchema)
    .query(({ ctx }) => {
      gate(ctx);
      return ctx.e2e.slackReadOutbound();
    }),

  slackConnectWorkspace: anyoneProcedure
    .input(slackConnectWorkspaceInputSchema)
    .mutation(async ({ ctx, input }) => {
      return ctx.e2e.slackConnectWorkspace(input);
    }),

  slackResetOutbound: anyoneProcedure
    .output(resetResultSchema)
    .mutation(({ ctx }) => {
      gate(ctx);
      return ctx.e2e.slackResetOutbound();
    }),

  slackSetChannels: anyoneProcedure
    .input(slackSetChannelsInputSchema)
    .output(resetResultSchema)
    .mutation(({ ctx, input }) => {
      gate(ctx);
      return ctx.e2e.slackSetChannels(input);
    }),

  slackAddMember: anyoneProcedure
    .input(slackAddMemberInputSchema)
    .output(resetResultSchema)
    .mutation(({ ctx, input }) => {
      gate(ctx);
      return ctx.e2e.slackAddMember(ctx.user.sub, input);
    }),

  slackEnableTokenRotation: anyoneProcedure
    .output(resetResultSchema)
    .mutation(({ ctx }) => {
      gate(ctx);
      return ctx.e2e.slackEnableTokenRotation();
    }),

  slackImportHelmToken: anyoneProcedure
    .input(slackImportHelmTokenInputSchema)
    .output(resetResultSchema)
    .mutation(({ ctx, input }) => {
      gate(ctx);
      return ctx.e2e.slackImportHelmToken(input);
    }),

  slackRenewTokens: anyoneProcedure
    .input(slackRenewTokensInputSchema)
    .output(resetResultSchema)
    .mutation(({ ctx, input }) => {
      gate(ctx);
      return ctx.e2e.slackRenewTokens(input);
    }),

  slackTokenState: anyoneProcedure
    .input(slackTokenStateInputSchema)
    .output(slackTokenStateResultSchema)
    .query(({ ctx, input }) => {
      gate(ctx);
      return ctx.e2e.slackTokenState(input);
    }),
});
