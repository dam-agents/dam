import { TRPCError } from "@trpc/server";
import { t } from "../../trpc.js";
import { match } from "ts-pattern";
import {
  agentPermission,
  agentTarget,
  checkAgentBinding,
  manageAgentsProcedure,
  manageReachedAgentsProcedure,
  readBoundAgentProcedure,
  signedInProcedure,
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
  agentUpgradeInputSchema,
  agentWakeInputSchema,
  agentRetryWorkspaceInputSchema,
} from "./schemas.js";
import type { ApiContext } from "../../context.js";
import type { AgentCreateInput, AgentUpdateInput } from "./types.js";
import type { AgentConnections } from "../connections/types.js";
import { providerTypeForTemplateId } from "../connections/providers.js";
import { orderByAlias } from "../harness-config/default-provider.js";
import { AGENT_PERMISSIONS } from "./permissions.js";
import { listedAgents, toAgentView, toListedAgentView } from "./view.js";

async function updated(ctx: ApiContext, patch: AgentUpdateInput) {
  const agent = await ctx.agents.update(patch);
  if (!agent) throw new TRPCError({ code: "NOT_FOUND" });
  return toAgentView(agent);
}

const SUB_AGENT_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

/* UNIT_BOUNDARY_DESCRIPTION: a create made with an Agent's own key, which makes a sub-agent of that Agent. The sub-agent belongs to its creator for as long as it lives: its connections are ones the creator holds, each with no more than the creator's scope, it runs on the provider the create names or else on its creator's, never on a default of the owner's that the creator does not hold, it takes no Secret of the owner's, its network access follows the creator's rules, its gateway stamps its model calls with the creator's id so they count for the creator's spend, and the Agent Sweep deletes it once it has slept a week, or the shorter time the create asks for. */
async function subAgentOf(
  ctx: ApiContext,
  input: AgentCreateInput,
): Promise<AgentCreateInput> {
  const creator = ctx.user.actingAgent;
  if (creator === undefined)
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Only an agent's own key creates a sub-agent.",
    });
  if (input.secretRef)
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "A sub-agent takes no secretRef: it would read a Secret of the owner that its creator does not hold.",
    });
  const grants = (await ctx.connections.getAgentConnections(creator))
    .connections;
  const held = new Set(grants.map((grant) => grant.connectionId));
  const asked = [
    ...(input.connectionIds ?? []),
    ...(input.providerConnectionId ? [input.providerConnectionId] : []),
  ];
  const notHeld = asked.filter((id) => !held.has(id));
  if (notHeld.length > 0)
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `A sub-agent gets only connections its creator holds; ${creator} does not hold ${notHeld.join(", ")}.`,
    });
  const provider =
    input.providerConnectionId ?? creatorsProvider(grants, input.harness);
  return {
    ...input,
    ...(provider === undefined ? {} : { providerConnectionId: provider }),
    inheritance: {
      parentAgentId: creator,
      connectionsFrom: "subset",
      egressFrom: "parent",
      createdWithKey: true,
    },
    noDefaultProvider: true,
    telemetryAttributionId: creator,
    egressPreset: "none",
    sweepable: true,
    lifetimeMs: Math.min(
      input.lifetimeMs ?? SUB_AGENT_LIFETIME_MS,
      SUB_AGENT_LIFETIME_MS,
    ),
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the provider a sub-agent runs on when its create names none: the first of its creator's providers, in the order of the harness the sub-agent starts on. A creator with no provider gives none, and the sub-agent is created without one. */
function creatorsProvider(
  grants: AgentConnections["connections"],
  harness: string | undefined,
): string | undefined {
  const providers = grants.flatMap((grant) => {
    const type = grant.connection
      ? providerTypeForTemplateId(grant.connection.templateId)
      : null;
    return type === null ? [] : [{ id: grant.connectionId, type }];
  });
  return orderByAlias(providers, harness)[0]?.id;
}

export const agentsRouter = t.router({
  list: readBoundAgentProcedure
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

  runtimeFleet: readBoundAgentProcedure.query(({ ctx }) =>
    ctx.agents.runtimeFleet(
      ctx.user.agentIds === "*" ? undefined : ctx.user.agentIds,
    ),
  ),

  get: readBoundAgentProcedure
    .input(agentGetInputSchema)
    .query(async ({ ctx, input }) => {
      checkAgentBinding(ctx, input.id);
      const [listed, targets] = await Promise.all([
        ctx.agents.getWithAccess(input.id),
        ctx.invocationsQuery.listTargets(),
      ]);
      if (!listed) throw new TRPCError({ code: "NOT_FOUND" });
      const driver = targets.find((t) => t.targetAgentId === listed.agent.id);
      return toListedAgentView(listed, driver?.driverAgentId ?? null);
    }),

  setEditors: signedInProcedure
    .input(agentSetEditorsInputSchema)
    .use(agentPermission("editors", (input) => agentTarget(input.id)))
    .mutation(async ({ ctx, input }) => {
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

  leave: signedInProcedure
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

  backgroundWork: readBoundAgentProcedure
    .input(agentBackgroundWorkInputSchema)
    .use(agentPermission("view", (input) => agentTarget(input.id)))
    .query(async ({ ctx, input }) => {
      checkAgentBinding(ctx, input.id);
      const work = await ctx.agents.backgroundWork(input.id);
      if (work === null) throw new TRPCError({ code: "NOT_FOUND" });
      return work;
    }),

  create: manageReachedAgentsProcedure
    .input(agentCreateInputSchema)
    .mutation(async ({ ctx, input }) => {
      const agent = await ctx.agents.create(
        ctx.user.agentIds === "*" ? input : await subAgentOf(ctx, input),
      );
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

  update: manageAgentsProcedure
    .input(agentUpdateInputSchema)
    .use(agentPermission("settings", (input) => agentTarget(input.id)))
    .mutation(({ ctx, input }) => updated(ctx, input)),

  setEnv: manageAgentsProcedure
    .input(agentSetEnvInputSchema)
    .use(agentPermission("envVars", (input) => agentTarget(input.id)))
    .mutation(({ ctx, input }) => updated(ctx, input)),

  setSecretRef: manageAgentsProcedure
    .input(agentSetSecretRefInputSchema)
    .use(agentPermission("secretRef", (input) => agentTarget(input.id)))
    .mutation(({ ctx, input }) => updated(ctx, input)),

  setCredentialInjection: manageAgentsProcedure
    .input(agentSetCredentialInjectionInputSchema)
    .use(
      agentPermission("credentialInjection", (input) => agentTarget(input.id)),
    )
    .mutation(({ ctx, input }) => updated(ctx, input)),

  setWhisper: manageAgentsProcedure
    .input(agentSetWhisperInputSchema)
    .use(agentPermission("channels", (input) => agentTarget(input.id)))
    .mutation(({ ctx, input }) => updated(ctx, input)),

  setWebSearchControl: manageAgentsProcedure
    .input(agentSetWebSearchControlInputSchema)
    .use(agentPermission("egressRules", (input) => agentTarget(input.id)))
    .mutation(({ ctx, input }) => updated(ctx, input)),

  delete: manageReachedAgentsProcedure
    .input(agentDeleteInputSchema)
    .use(agentPermission("delete", (input) => agentTarget(input.id)))
    .mutation(({ ctx, input }) => {
      checkAgentBinding(ctx, input.id);
      return ctx.agents.delete(input.id);
    }),

  restart: manageAgentsProcedure
    .input(agentRestartInputSchema)
    .use(agentPermission("lifecycle", (input) => agentTarget(input.id)))
    .mutation(async ({ ctx, input }) => {
      const ok = await ctx.agents.restart(input.id);
      if (!ok) throw new TRPCError({ code: "NOT_FOUND" });
    }),

  wake: manageAgentsProcedure
    .input(agentWakeInputSchema)
    .use(agentPermission("lifecycle", (input) => agentTarget(input.id)))
    .mutation(async ({ ctx, input }) => {
      const res = await ctx.agents.wake(input.id);
      if (!res.ok) throw new TRPCError({ code: "NOT_FOUND" });
      return toAgentView(res.value);
    }),

  retryWorkspace: manageAgentsProcedure
    .input(agentRetryWorkspaceInputSchema)
    .use(agentPermission("lifecycle", (input) => agentTarget(input.id)))
    .mutation(async ({ ctx, input }) => {
      const agent = await ctx.agents.retryWorkspace(input.id, input.kind);
      if (!agent) throw new TRPCError({ code: "NOT_FOUND" });
      return toAgentView(agent);
    }),

  sleep: manageAgentsProcedure
    .input(agentSleepInputSchema)
    .use(agentPermission("lifecycle", (input) => agentTarget(input.id)))
    .mutation(async ({ ctx, input }) => {
      const agent = await ctx.agents.sleep(input.id);
      if (!agent) throw new TRPCError({ code: "NOT_FOUND" });
      return toAgentView(agent);
    }),

  upgrade: manageAgentsProcedure
    .input(agentUpgradeInputSchema)
    .use(agentPermission("lifecycle", (input) => agentTarget(input.id)))
    .mutation(async ({ ctx, input }) => {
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

  connectSlack: manageAgentsProcedure
    .input(agentConnectSlackInputSchema)
    .use(agentPermission("channels", (input) => agentTarget(input.id)))
    .mutation(async ({ ctx, input }) => {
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

  disconnectSlack: manageAgentsProcedure
    .input(agentDisconnectSlackInputSchema)
    .use(agentPermission("channels", (input) => agentTarget(input.id)))
    .mutation(async ({ ctx, input }) => {
      const agent = await ctx.agents.disconnectSlack(
        input.id,
        input.slackChannelId,
      );
      if (!agent) throw new TRPCError({ code: "NOT_FOUND" });
      return toAgentView(agent);
    }),

  peekSlackBindFlow: manageAgentsProcedure
    .input(agentPeekBindFlowInputSchema)
    .query(({ ctx, input }) => ctx.agents.peekSlackBindFlow(input.flowId)),

  peekTelegramBindFlow: manageAgentsProcedure
    .input(agentPeekBindFlowInputSchema)
    .query(({ ctx, input }) => ctx.agents.peekTelegramBindFlow(input.flowId)),

  bindSlackChannel: manageAgentsProcedure
    .input(agentBindSlackChannelInputSchema)
    .use(agentPermission("channels", (input) => agentTarget(input.agentId)))
    .mutation(async ({ ctx, input }) => {
      if (!ctx.channels.available.slack)
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Slack app token not configured",
        });
      const res = await ctx.agents.bindSlackChannel(
        input.agentId,
        input.flowId,
        { postOnly: input.postOnly },
      );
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

  listTelegramChats: manageAgentsProcedure
    .input(agentListTelegramChatsInputSchema)
    .use(agentPermission("view", (input) => agentTarget(input.agentId)))
    .query(async ({ ctx, input }) => {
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

  unbindTelegramChat: manageAgentsProcedure
    .input(agentUnbindTelegramChatInputSchema)
    .use(agentPermission("channels", (input) => agentTarget(input.agentId)))
    .mutation(async ({ ctx, input }) => {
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

  bindTelegramChat: manageAgentsProcedure
    .input(agentBindTelegramChatInputSchema)
    .use(agentPermission("channels", (input) => agentTarget(input.agentId)))
    .mutation(async ({ ctx, input }) => {
      if (!ctx.channels.available.telegram)
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Telegram bot not configured",
        });
      const res = await ctx.agents.bindTelegramChat(
        input.agentId,
        input.flowId,
      );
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
