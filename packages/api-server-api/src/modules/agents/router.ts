import { TRPCError } from "@trpc/server";
import { t } from "../../trpc.js";
import { match } from "ts-pattern";
import {
  onAgents,
  onAgent,
  agentRef,
  onHolderOf,
  onAccount,
} from "../../access-procedures.js";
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
  agentRemovedEditorsInputSchema,
  agentSetEditorsInputSchema,
  agentRestartInputSchema,
  agentPeekBindFlowInputSchema,
  agentUpdateInputSchema,
  agentSetCredentialInjectionInputSchema,
  agentSetEnvInputSchema,
  agentSetWhisperInputSchema,
  agentSetWebSearchControlInputSchema,
  agentLinkTicketInputSchema,
  agentSleepInputSchema,
  agentSetDisabledInputSchema,
  agentUpgradeInputSchema,
  agentWakeInputSchema,
  browserStreamTicketInputSchema,
  subAgentCreateInputSchema,
  agentRetryWorkspaceInputSchema,
} from "./schemas.js";
import type { ApiContext } from "../../context.js";
import type { AgentUpdateInput } from "./types.js";
import { listedAgents, toAgentView, toListedAgentView } from "./view.js";
import { ACTS_AS_OWNER_NOT_SHARED } from "./sharing.js";

async function updated(ctx: ApiContext, patch: AgentUpdateInput) {
  const agent = await ctx.agents.update(patch);
  if (!agent) throw new TRPCError({ code: "NOT_FOUND" });
  return toAgentView(agent);
}

export const agentsRouter = t.router({
  list: onAgents({ permission: "agents:read" })
    .input(agentListInputSchema)
    .query(async ({ ctx, input }) => {
      const listed = await ctx.agents.listWithAccess(input?.scope ?? "mine");
      const shown = new Set(
        listedAgents(
          listed.map((l) => l.agent),
          ctx.access.agents,
        ).map((agent) => agent.id),
      );
      return listed
        .filter((l) => shown.has(l.agent.id))
        .map((l) => toListedAgentView(l));
    }),

  runtimeFleet: onAgents({ permission: "agents:read" }).query(({ ctx }) =>
    ctx.agents.runtimeFleet(
      ctx.access.agents === "*" ? undefined : ctx.access.agents,
    ),
  ),

  get: onAgent({
    permission: "agents:read",
    input: agentGetInputSchema,
    agent: (input) => agentRef(input.id),
  }).query(async ({ ctx, input }) => {
    const listed = await ctx.agents.getWithAccess(input.id);
    if (!listed) throw new TRPCError({ code: "NOT_FOUND" });
    return toListedAgentView(listed);
  }),

  setEditors: onAgent({
    permission: "editors:manage",
    input: agentSetEditorsInputSchema,
    agent: (input) => agentRef(input.id),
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
      .with({ type: "ActsAsOwner" }, () => {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: ACTS_AS_OWNER_NOT_SHARED,
        });
      })
      .exhaustive();
  }),

  removedEditors: onAgent({
    permission: "editors:manage",
    input: agentRemovedEditorsInputSchema,
    agent: (input) => agentRef(input.id),
  }).query(async ({ ctx, input }) => {
    const removed = await ctx.agents.removedEditors(input.id);
    if (removed === null) throw new TRPCError({ code: "NOT_FOUND" });
    return removed;
  }),

  leave: onAgent({
    permission: "editorship:manage",
    input: agentLeaveInputSchema,
    agent: (input) => agentRef(input.id),
  }).mutation(async ({ ctx, input }) => {
    const res = await ctx.agents.leave(input.id);
    if (res.ok) return res.value;
    return match(res.error)
      .with({ type: "AgentNotFound" }, { type: "NotAnEditor" }, () => {
        throw new TRPCError({ code: "NOT_FOUND" });
      })
      .exhaustive();
  }),

  backgroundWork: onAgent({
    permission: "backgroundWork:read",
    input: agentBackgroundWorkInputSchema,
    agent: (input) => agentRef(input.id),
  }).query(async ({ ctx, input }) => {
    const work = await ctx.agents.backgroundWork(input.id);
    if (work === null) throw new TRPCError({ code: "NOT_FOUND" });
    return work;
  }),

  create: onAccount({ permission: "agents:manage" })
    .input(agentCreateInputSchema)
    .mutation(async ({ ctx, input }) => {
      const agent = await ctx.agents.create(input);
      return {
        ...toListedAgentView({
          agent,
          access: await ctx.agents.accessToNewAgent(agent.id),
          parentId: null,
        }),
        ...(agent.defaultProvider && {
          defaultProvider: agent.defaultProvider,
        }),
        ...(agent.startsOn && { startsOn: agent.startsOn }),
      };
    }),

  // UNIT_BOUNDARY_DESCRIPTION: making a sub-agent is managing the Agents its parent holds, so it is decided on the parent the call names: the parent itself, its owner, or an editor of it.
  createSubAgent: onAgent({
    permission: "agents:manage",
    input: subAgentCreateInputSchema,
    agent: (input) => agentRef(input.parentId),
  }).mutation(async ({ ctx, input }) => {
    const res = await ctx.agents.createSubAgent(input);
    if (res.ok) {
      const listed = await ctx.agents.getWithAccess(res.value.id);
      if (!listed) throw new TRPCError({ code: "NOT_FOUND" });
      return toListedAgentView(listed);
    }
    return match(res.error)
      .with({ type: "ParentNotFound" }, () => {
        throw new TRPCError({ code: "NOT_FOUND" });
      })
      .with({ type: "ParentHoldsNone", why: "subAgent" }, () => {
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "A sub-agent has no sub-agents: sub-agents are one level deep.",
        });
      })
      .with({ type: "ParentHoldsNone", why: "environment" }, () => {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "An App has no sub-agents.",
        });
      })
      .with({ type: "NoProvider" }, ({ harness }) => {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: `None of the model providers the parent holds runs ${harness ?? "the sub-agent's harness"} with the model named. A sub-agent starts with a provider its parent holds: name a harness and a model one of them runs, or ask the owner to attach another provider to the parent.`,
        });
      })
      .with({ type: "TooMany" }, ({ limit }) => {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: `This agent already holds ${String(limit)} sub-agents, the most this install allows. Delete one before making another.`,
        });
      })
      .exhaustive();
  }),

  // UNIT_BOUNDARY_DESCRIPTION: renaming an Agent is decided on what holds it, its parent or its account, never on the Agent itself.
  update: onHolderOf({
    permission: "agents:manage",
    input: agentUpdateInputSchema,
    agent: (input) => input.id,
  }).mutation(({ ctx, input }) => updated(ctx, input)),

  setEnv: onAgent({
    permission: "envVars:manage",
    input: agentSetEnvInputSchema,
    agent: (input) => agentRef(input.id),
  }).mutation(({ ctx, input }) => updated(ctx, input)),

  setCredentialInjection: onAgent({
    permission: "credentialInjection:manage",
    input: agentSetCredentialInjectionInputSchema,
    agent: (input) => agentRef(input.id),
  }).mutation(({ ctx, input }) => updated(ctx, input)),

  setWhisper: onAgent({
    permission: "channels:manage",
    input: agentSetWhisperInputSchema,
    agent: (input) => agentRef(input.id),
  }).mutation(({ ctx, input }) => updated(ctx, input)),

  setWebSearchControl: onAgent({
    permission: "egressRules:manage",
    input: agentSetWebSearchControlInputSchema,
    agent: (input) => agentRef(input.id),
    opens: {
      permission: "egressAllowances:manage",
      when: (input) => !input.webSearchControl,
    },
  }).mutation(({ ctx, input }) => updated(ctx, input)),

  // UNIT_BOUNDARY_DESCRIPTION: deleting an Agent is decided on what holds it, its parent or its account, so no Agent deletes itself.
  delete: onHolderOf({
    permission: "agents:manage",
    input: agentDeleteInputSchema,
    agent: (input) => input.id,
  }).mutation(({ ctx, input }) => ctx.agents.delete(input.id)),

  restart: onAgent({
    permission: "lifecycle:manage",
    input: agentRestartInputSchema,
    agent: (input) => agentRef(input.id),
  }).mutation(async ({ ctx, input }) => {
    const ok = await ctx.agents.restart(input.id);
    if (!ok) throw new TRPCError({ code: "NOT_FOUND" });
  }),

  wake: onAgent({
    permission: "lifecycle:manage",
    input: agentWakeInputSchema,
    agent: (input) => agentRef(input.id),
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

  browserStreamTicket: onAgent({
    permission: "sessions:manage",
    input: browserStreamTicketInputSchema,
    agent: (input) => agentRef(input.id),
  }).mutation(async ({ ctx, input }) => ({
    ticket: await ctx.browserStream.ticket(input.id, input.viewerOrigin),
  })),

  retryWorkspace: onAgent({
    permission: "lifecycle:manage",
    input: agentRetryWorkspaceInputSchema,
    agent: (input) => agentRef(input.id),
  }).mutation(async ({ ctx, input }) => {
    const agent = await ctx.agents.retryWorkspace(input.id, input.kind);
    if (!agent) throw new TRPCError({ code: "NOT_FOUND" });
    return toAgentView(agent);
  }),

  setDisabled: onAgent({
    permission: "availability:manage",
    input: agentSetDisabledInputSchema,
    agent: (input) => agentRef(input.id),
  }).mutation(async ({ ctx, input }) => {
    const res = await ctx.agents.setDisabled(input.id, input.disabled);
    if (res.ok) return toAgentView(res.value);
    throw new TRPCError({ code: "NOT_FOUND" });
  }),

  // UNIT_BOUNDARY_DESCRIPTION: the one way a link between machines opens: an Agent asks, with its own key, for a ticket into the machine of an Agent it may control. The decision is `terminal:manage` on the target. The dialing machine and the key in the ticket are the Agent and the key authentication proved for this call, never an input, so no caller can ask for a ticket another machine could use. A person's credential gets none: a person has no machine to dial from.
  linkTicket: onAgent({
    permission: "terminal:manage",
    input: agentLinkTicketInputSchema,
    agent: (input) => agentRef(input.id),
  }).mutation(async ({ ctx, input }) => {
    const { principal, credential } = ctx.caller;
    if (principal.kind !== "agent" || credential.kind !== "agentKey")
      throw new TRPCError({
        code: "FORBIDDEN",
        message:
          "Only an agent opens a link into another agent's machine, with its own key.",
      });
    const res = await ctx.machineLinks.ticket({
      dialer: principal.id,
      target: input.id,
      key: credential.id,
    });
    if (res.ok) return res.value;
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message:
        "This agent's machines have no runner that opens links yet. Try again once the agent has started.",
    });
  }),

  sleep: onAgent({
    permission: "lifecycle:manage",
    input: agentSleepInputSchema,
    agent: (input) => agentRef(input.id),
  }).mutation(async ({ ctx, input }) => {
    const agent = await ctx.agents.sleep(input.id);
    if (!agent) throw new TRPCError({ code: "NOT_FOUND" });
    return toAgentView(agent);
  }),

  upgrade: onAgent({
    permission: "lifecycle:manage",
    input: agentUpgradeInputSchema,
    agent: (input) => agentRef(input.id),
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

  connectSlack: onAgent({
    permission: "channels:manage",
    input: agentConnectSlackInputSchema,
    agent: (input) => agentRef(input.id),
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
      case "RestrictedAgentReach":
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "A restricted agent talks only with you, in your own Slack DM with the app, so it is connected to no other conversation. To have it post here, ask it in that DM: you approve each post",
        });
      case "RestrictedAgentForeignDirectMessage":
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "A restricted agent talks only with you, in your own Slack DM with the app, and this DM could not be confirmed as yours. Run the bind command in your own DM with the app and open the link while signed in as yourself",
        });
    }
  }),

  disconnectSlack: onAgent({
    permission: "channels:manage",
    input: agentDisconnectSlackInputSchema,
    agent: (input) => agentRef(input.id),
  }).mutation(async ({ ctx, input }) => {
    const agent = await ctx.agents.disconnectSlack(
      input.id,
      input.slackChannelId,
    );
    if (!agent) throw new TRPCError({ code: "NOT_FOUND" });
    return toAgentView(agent);
  }),

  peekSlackBindFlow: onAccount({ permission: "channelLinks:manage" })
    .input(agentPeekBindFlowInputSchema)
    .query(({ ctx, input }) => ctx.agents.peekSlackBindFlow(input.flowId)),

  peekTelegramBindFlow: onAccount({ permission: "channelLinks:manage" })
    .input(agentPeekBindFlowInputSchema)
    .query(({ ctx, input }) => ctx.agents.peekTelegramBindFlow(input.flowId)),

  bindSlackChannel: onAgent({
    permission: "channels:manage",
    input: agentBindSlackChannelInputSchema,
    agent: (input) => agentRef(input.agentId),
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
      case "RestrictedAgentReach":
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "A restricted agent talks only with you, in your own Slack DM with the app, so it is connected to no other conversation. To have it post here, ask it in that DM: you approve each post",
        });
      case "RestrictedAgentForeignDirectMessage":
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "A restricted agent talks only with you, in your own Slack DM with the app, and this DM could not be confirmed as yours. Run the bind command in your own DM with the app and open the link while signed in as yourself",
        });
    }
  }),

  listTelegramChats: onAgent({
    permission: "telegramChats:read",
    input: agentListTelegramChatsInputSchema,
    agent: (input) => agentRef(input.agentId),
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

  unbindTelegramChat: onAgent({
    permission: "channels:manage",
    input: agentUnbindTelegramChatInputSchema,
    agent: (input) => agentRef(input.agentId),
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

  bindTelegramChat: onAgent({
    permission: "channels:manage",
    input: agentBindTelegramChatInputSchema,
    agent: (input) => agentRef(input.agentId),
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
      case "RestrictedAgentReach":
        throw new TRPCError({
          code: "FORBIDDEN",
          message: "A restricted agent cannot be connected to Telegram",
        });
    }
  }),
});
