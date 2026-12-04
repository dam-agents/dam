import { TRPCError } from "@trpc/server";
import { t } from "../../trpc.js";
import { match } from "ts-pattern";
import {
  acrossAgents,
  actsOnAgent,
  agentTarget,
  onAccount,
} from "../../auth-procedures.js";
import {
  agentBackgroundWorkInputSchema,
  agentBindSlackChannelInputSchema,
  agentBindTelegramChatInputSchema,
  agentListTelegramChatsInputSchema,
  agentUnbindTelegramChatInputSchema,
  agentConnectSlackInputSchema,
  agentCreateInputSchema,
  agentDeleteInputSchema,
  agentDisconnectSlackInputSchema,
  agentGetInputSchema,
  agentLeaveInputSchema,
  agentListInputSchema,
  agentSetEditorsInputSchema,
  agentRestartInputSchema,
  agentPeekBindFlowInputSchema,
  agentUpdateInputSchema,
  agentSetCredentialInjectionInputSchema,
  agentSetEnvInputSchema,
  agentSetSecretRefInputSchema,
  agentSetWhisperInputSchema,
  agentSetWebSearchControlInputSchema,
  agentSleepInputSchema,
  agentSetDisabledInputSchema,
  agentUpgradeInputSchema,
  agentWakeInputSchema,
  agentRetryWorkspaceInputSchema,
} from "./schemas.js";
import type { ApiContext } from "../../context.js";
import type { AgentUpdateInput } from "./types.js";
import { AGENT_PERMISSIONS } from "./permissions.js";
import { listedAgents, toAgentView, toListedAgentView } from "./view.js";

async function updated(ctx: ApiContext, patch: AgentUpdateInput) {
  const agent = await ctx.agents.update(patch);
  if (!agent) throw new TRPCError({ code: "NOT_FOUND" });
  return toAgentView(agent);
}

export const agentsRouter = t.router({
  list: acrossAgents({ needs: "agent:read" })
    .input(agentListInputSchema)
    .query(async ({ ctx, input }) => {
      const [listed, targets] = await Promise.all([
        ctx.agents.listWithAccess(input?.scope ?? "mine"),
        ctx.invocationsQuery.listTargets(),
      ]);
      const driverByTarget = new Map(
        targets.map((t) => [t.targetAgentId, t.driverAgentId]),
      );
      const shown = new Set(
        listedAgents(
          listed.map((l) => l.agent),
          ctx.user.agentIds,
        ).map((agent) => agent.id),
      );
      return listed
        .filter((l) => shown.has(l.agent.id))
        .map((l) =>
          toListedAgentView(l, driverByTarget.get(l.agent.id) ?? null),
        );
    }),

  runtimeFleet: acrossAgents({ needs: "agent:read" }).query(({ ctx }) =>
    ctx.agents.runtimeFleet(
      ctx.user.agentIds === "*" ? undefined : ctx.user.agentIds,
    ),
  ),

  get: actsOnAgent({
    needs: "agent:read",
    input: agentGetInputSchema,
    target: (input) => agentTarget(input.id),
  }).query(async ({ ctx, input }) => {
    const [listed, targets] = await Promise.all([
      ctx.agents.getWithAccess(input.id),
      ctx.invocationsQuery.listTargets(),
    ]);
    if (!listed) throw new TRPCError({ code: "NOT_FOUND" });
    const driver = targets.find((t) => t.targetAgentId === listed.agent.id);
    return toListedAgentView(listed, driver?.driverAgentId ?? null);
  }),

  setEditors: actsOnAgent({
    needs: "editors:manage",
    input: agentSetEditorsInputSchema,
    target: (input) => agentTarget(input.id),
  }).mutation(async ({ ctx, input }) => {
    const res = await ctx.agents.setEditors(input.id, input.editors);
    if (res.ok) return { editors: res.value };
    return match(res.error)
      .with({ type: "AgentNotFound" }, () => {
        throw new TRPCError({ code: "NOT_FOUND" });
      })
      .with({ type: "OwnEmail" }, () => {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "You already own this agent.",
        });
      })
      .exhaustive();
  }),

  leave: onAccount({ needs: "editorship:manage" })
    .input(agentLeaveInputSchema)
    .mutation(async ({ ctx, input }) => {
      const res = await ctx.agents.leave(input.id);
      if (res.ok) return res.value;
      return match(res.error)
        .with({ type: "AgentNotFound" }, { type: "NotAnEditor" }, () => {
          throw new TRPCError({ code: "NOT_FOUND" });
        })
        .exhaustive();
    }),

  backgroundWork: actsOnAgent({
    needs: "backgroundWork:read",
    input: agentBackgroundWorkInputSchema,
    target: (input) => agentTarget(input.id),
  }).query(async ({ ctx, input }) => {
    const work = await ctx.agents.backgroundWork(input.id);
    if (work === null) throw new TRPCError({ code: "NOT_FOUND" });
    return work;
  }),

  create: onAccount({ needs: "agent:create" })
    .input(agentCreateInputSchema)
    .mutation(async ({ ctx, input }) => {
      const agent = await ctx.agents.create(input);
      return {
        ...toListedAgentView({
          agent,
          access: {
            role: "owner",
            editors: [],
            permissions: [...AGENT_PERMISSIONS],
          },
        }),
        ...(agent.defaultProvider && {
          defaultProvider: agent.defaultProvider,
        }),
        ...(agent.startsOn && { startsOn: agent.startsOn }),
      };
    }),

  update: actsOnAgent({
    needs: "settings:manage",
    input: agentUpdateInputSchema,
    target: (input) => agentTarget(input.id),
  }).mutation(({ ctx, input }) => updated(ctx, input)),

  setEnv: actsOnAgent({
    needs: "envVars:manage",
    input: agentSetEnvInputSchema,
    target: (input) => agentTarget(input.id),
  }).mutation(({ ctx, input }) => updated(ctx, input)),

  setSecretRef: actsOnAgent({
    needs: "secretRef:manage",
    input: agentSetSecretRefInputSchema,
    target: (input) => agentTarget(input.id),
  }).mutation(({ ctx, input }) => updated(ctx, input)),

  setCredentialInjection: actsOnAgent({
    needs: "credentialInjection:manage",
    input: agentSetCredentialInjectionInputSchema,
    target: (input) => agentTarget(input.id),
  }).mutation(({ ctx, input }) => updated(ctx, input)),

  setWhisper: actsOnAgent({
    needs: "channels:manage",
    input: agentSetWhisperInputSchema,
    target: (input) => agentTarget(input.id),
  }).mutation(({ ctx, input }) => updated(ctx, input)),

  setWebSearchControl: actsOnAgent({
    needs: "egressRules:manage",
    input: agentSetWebSearchControlInputSchema,
    target: (input) => agentTarget(input.id),
  }).mutation(({ ctx, input }) => updated(ctx, input)),

  delete: actsOnAgent({
    needs: "agent:delete",
    input: agentDeleteInputSchema,
    target: (input) => agentTarget(input.id),
  }).mutation(({ ctx, input }) => ctx.agents.delete(input.id)),

  restart: actsOnAgent({
    needs: "lifecycle:manage",
    input: agentRestartInputSchema,
    target: (input) => agentTarget(input.id),
  }).mutation(async ({ ctx, input }) => {
    const ok = await ctx.agents.restart(input.id);
    if (!ok) throw new TRPCError({ code: "NOT_FOUND" });
  }),

  wake: actsOnAgent({
    needs: "lifecycle:manage",
    input: agentWakeInputSchema,
    target: (input) => agentTarget(input.id),
  }).mutation(async ({ ctx, input }) => {
    const res = await ctx.agents.wake(input.id);
    if (res.ok) return toAgentView(res.value);
    if (res.error.type === "AgentNotFound")
      throw new TRPCError({ code: "NOT_FOUND" });
    throw new TRPCError({
      code: "CONFLICT",
      message: "This agent is disabled; enable it to wake it",
    });
  }),

  retryWorkspace: actsOnAgent({
    needs: "lifecycle:manage",
    input: agentRetryWorkspaceInputSchema,
    target: (input) => agentTarget(input.id),
  }).mutation(async ({ ctx, input }) => {
    const agent = await ctx.agents.retryWorkspace(input.id, input.kind);
    if (!agent) throw new TRPCError({ code: "NOT_FOUND" });
    return toAgentView(agent);
  }),

  setDisabled: actsOnAgent({
    needs: "lifecycle:manage",
    input: agentSetDisabledInputSchema,
    target: (input) => agentTarget(input.id),
  }).mutation(async ({ ctx, input }) => {
    const res = await ctx.agents.setDisabled(input.id, input.disabled);
    if (res.ok) return toAgentView(res.value);
    throw new TRPCError({ code: "NOT_FOUND" });
  }),

  sleep: actsOnAgent({
    needs: "lifecycle:manage",
    input: agentSleepInputSchema,
    target: (input) => agentTarget(input.id),
  }).mutation(async ({ ctx, input }) => {
    const agent = await ctx.agents.sleep(input.id);
    if (!agent) throw new TRPCError({ code: "NOT_FOUND" });
    return toAgentView(agent);
  }),

  upgrade: actsOnAgent({
    needs: "lifecycle:manage",
    input: agentUpgradeInputSchema,
    target: (input) => agentTarget(input.id),
  }).mutation(async ({ ctx, input }) => {
    const res = await ctx.agents.upgrade(input.id, input.expectedToImage);
    if (res.ok) return toAgentView(res.value);
    switch (res.error.type) {
      case "AgentNotFound":
        throw new TRPCError({ code: "NOT_FOUND" });
      case "TemplateNotFound":
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "No template to update from",
        });
      case "TemplateMoved":
        throw new TRPCError({
          code: "CONFLICT",
          message:
            "The template changed since you reviewed the update — check the new version and retry",
        });
    }
  }),

  connectSlack: actsOnAgent({
    needs: "channels:manage",
    input: agentConnectSlackInputSchema,
    target: (input) => agentTarget(input.id),
  }).mutation(async ({ ctx, input }) => {
    if (!ctx.channels.available.slack)
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Slack app token not configured",
      });
    const res = await ctx.agents.connectSlack(
      input.id,
      input.slackChannelId,
      {
        ambient: input.ambient,
        history: input.history,
        postOnly: input.postOnly,
      },
      input.customEmoji,
    );
    if (res.ok) return toAgentView(res.value);
    switch (res.error.type) {
      case "AgentNotFound":
        throw new TRPCError({ code: "NOT_FOUND" });
      case "ChannelAlreadyBound":
        throw new TRPCError({
          code: "CONFLICT",
          message: "This agent is already connected to that Slack channel",
        });
      case "WorkspaceUnresolved":
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "No connected Slack workspace can see that conversation — check the id, and invite the bot to the channel first if it is private",
        });
      case "WorkspaceUnreachable":
        throw new TRPCError({
          code: "SERVICE_UNAVAILABLE",
          message:
            "Slack could not be asked which workspace that conversation belongs to. The conversation id may well be right — try again, and if it persists check that the app still holds the channels:read and groups:read scopes",
        });
      case "NoSlackWorkspace":
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "No Slack workspace is connected yet — an operator connects one under Settings → Slack workspaces",
        });
      case "SlackAccountUnlinked":
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "Link your Slack account first: run the app's login command in Slack, then try again. Or run its bind command in the channel itself",
        });
      case "NotChannelMember":
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "You can connect only a channel you and the bot are both in. Join the channel, or invite the bot to it, then try again",
        });
      case "MembershipUnchecked":
        throw new TRPCError({
          code: "SERVICE_UNAVAILABLE",
          message:
            "Slack could not be asked whether you are in that channel. Try again",
        });
    }
  }),

  disconnectSlack: actsOnAgent({
    needs: "channels:manage",
    input: agentDisconnectSlackInputSchema,
    target: (input) => agentTarget(input.id),
  }).mutation(async ({ ctx, input }) => {
    const agent = await ctx.agents.disconnectSlack(
      input.id,
      input.slackChannelId,
    );
    if (!agent) throw new TRPCError({ code: "NOT_FOUND" });
    return toAgentView(agent);
  }),

  peekSlackBindFlow: onAccount({ needs: "channelLinks:manage" })
    .input(agentPeekBindFlowInputSchema)
    .query(({ ctx, input }) => ctx.agents.peekSlackBindFlow(input.flowId)),

  peekTelegramBindFlow: onAccount({ needs: "channelLinks:manage" })
    .input(agentPeekBindFlowInputSchema)
    .query(({ ctx, input }) => ctx.agents.peekTelegramBindFlow(input.flowId)),

  bindSlackChannel: actsOnAgent({
    needs: "channels:manage",
    input: agentBindSlackChannelInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).mutation(async ({ ctx, input }) => {
    if (!ctx.channels.available.slack)
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Slack app token not configured",
      });
    const res = await ctx.agents.bindSlackChannel(input.agentId, input.flowId, {
      postOnly: input.postOnly,
    });
    if (res.ok) return res.value;
    switch (res.error.type) {
      case "FlowInvalid":
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Bind link is invalid or expired — run the bind command again in Slack",
        });
      case "AgentNotFound":
        throw new TRPCError({ code: "NOT_FOUND" });
      case "ChannelAlreadyBound":
        throw new TRPCError({
          code: "CONFLICT",
          message: "That agent is already connected to this channel",
        });
      case "WorkspaceUnresolved":
        throw new TRPCError({
          code: "UNPROCESSABLE_CONTENT",
          message:
            "Could not work out which Slack workspace this conversation belongs to",
        });
      case "WorkspaceUnreachable":
        throw new TRPCError({
          code: "SERVICE_UNAVAILABLE",
          message:
            "Slack could not be asked which workspace this conversation belongs to",
        });
      case "NoSlackWorkspace":
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "No Slack workspace is connected yet — an operator connects one under Settings → Slack workspaces",
        });
    }
  }),

  listTelegramChats: actsOnAgent({
    needs: "telegramChats:read",
    input: agentListTelegramChatsInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).query(async ({ ctx, input }) => {
    if (!ctx.channels.available.telegram)
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Telegram bot not configured",
      });
    const res = await ctx.agents.listTelegramChats(input.agentId);
    if (res.ok) return res.value;
    switch (res.error.type) {
      case "AgentNotFound":
        throw new TRPCError({ code: "NOT_FOUND" });
      case "TelegramUnavailable":
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Telegram bot is not running",
        });
    }
  }),

  unbindTelegramChat: actsOnAgent({
    needs: "channels:manage",
    input: agentUnbindTelegramChatInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).mutation(async ({ ctx, input }) => {
    if (!ctx.channels.available.telegram)
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Telegram bot not configured",
      });
    const res = await ctx.agents.unbindTelegramChat(
      input.agentId,
      input.conversationId,
    );
    if (res.ok) return res.value;
    switch (res.error.type) {
      case "AgentNotFound":
      case "ChatNotFound":
        throw new TRPCError({ code: "NOT_FOUND" });
    }
  }),

  bindTelegramChat: actsOnAgent({
    needs: "channels:manage",
    input: agentBindTelegramChatInputSchema,
    target: (input) => agentTarget(input.agentId),
  }).mutation(async ({ ctx, input }) => {
    if (!ctx.channels.available.telegram)
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Telegram bot not configured",
      });
    const res = await ctx.agents.bindTelegramChat(input.agentId, input.flowId);
    if (res.ok) return res.value;
    switch (res.error.type) {
      case "FlowInvalid":
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "Bind link is invalid or expired — run the bind command again in Telegram",
        });
      case "AgentNotFound":
        throw new TRPCError({ code: "NOT_FOUND" });
      case "ChatAlreadyBound":
        throw new TRPCError({
          code: "CONFLICT",
          message: "This chat is already connected to another agent",
        });
    }
  }),
});
