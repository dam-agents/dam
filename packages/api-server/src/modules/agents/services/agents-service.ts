import { avatarCharacter, isAvatarCharacter } from "api-server-api/avatar/svg";
import type { RefuseUndecidable } from "../../../core/escalation.js";
import {
  DEFAULT_TEMPLATE_ID,
  RETIRED_TEMPLATE_HARNESS,
} from "../../templates/index.js";
import {
  harnessFamilySchema,
  isProtectedAgentEnvName,
  platformOwnScope,
  type Agent,
  type AgentDefaultProvider,
  type AgentStart,
  type AgentsService,
  type AgentWithAccess,
  type AgentCreateInput,
  type EgressPreset,
  type AgentUpdateInput,
  type EnvVar,
  type ChannelConfig,
  type SlackConversationLabel,
  type SlackLoopGuardDrops,
  type ContributionKind,
  type DriverFailure,
  type WorkspaceFailure,
  type OnboardingStep,
  type WorkspaceMutationKind,
  type BindTelegramChatResult,
  type BindSlackChannelResult,
  type ConnectSlackError,
  type ConnectSlackResult,
  type SlackBindingModes,
  type UnbindTelegramChatResult,
  type SessionPair,
  type AgentBackgroundWork,
  type RuntimeFleetAgent,
  type TemplateUpdate,
  type UpgradeAgentError,
  type SessionChoiceSlots,
  type GrantScope,
  type AgentAccess,
  type Authenticated,
  ALL_PERMISSIONS,
  authorize,
  ChannelType,
  signedInEmailOf,
  isSlackDirectMessageId,
  rolesOn,
} from "api-server-api";
import { TRPCError } from "@trpc/server";
import { match } from "ts-pattern";
import type { AgentsRepository } from "../infrastructure/agents-repository.js";
import type { AgentEnvRepository } from "../infrastructure/agent-env-repository.js";
import type { AgentServiceStatusClient } from "../infrastructure/agent-service-status-client.js";
import type { AgentEditorsRepository } from "../infrastructure/agent-editors-repository.js";
import type { AgentParentsRepository } from "../infrastructure/agent-parents-repository.js";
import { namesOwner } from "../domain/agent-access.js";
import {
  agentResource,
  holderOf,
  type ParentFacts,
} from "../domain/agent-resource.js";
import { parentFactsReader, type ActingAsOwner } from "./parent-facts.js";
import {
  providerForSubAgent,
  type HeldProvider,
} from "../domain/sub-agent-provider.js";
import { minutesToDuration } from "../../../duration.js";
import { getLogger } from "../../../core/logger.js";
import {
  assembleAgent,
  type InfraAgent,
} from "../infrastructure/agent-mappers.js";
import {
  assembleSpecFromTemplate,
  assembleSpecFromImage,
  resolveEffectiveHibernationTimeoutMin,
  type DefaultResourceLimits,
} from "../domain/spec-assembly.js";
import {
  ANN_AGENT_KIND,
  ANN_RESTRICTED,
  ANN_STARTER_KIT,
  ANN_STARTER_KIT_DEFAULT_MODEL,
  ANN_STARTER_KIT_SEED,
} from "../infrastructure/labels.js";
import {
  seedTelemetryIdentity,
  renamedTelemetryIdentity,
} from "../domain/telemetry-env.js";
import {
  isTelegramDirectConversation,
  telegramChatOf,
} from "../domain/telegram-conversation.js";
import { templateImageUpdate } from "../domain/template-update.js";
import { generateK8sName } from "../infrastructure/configmap-mappers.js";
import type { AgentRegistrySecretPort } from "../infrastructure/agent-registry-secret-port.js";
import type { AgentSecretRefPort } from "../infrastructure/agent-secret-ref-port.js";
import { isSlackChannelUniqueViolation } from "../infrastructure/channel-bindings-repository.js";
import {
  type RuntimeMutator,
  agentInstructionsEvent,
  workspaceSeedEvent,
} from "../../runtime-delivery/index.js";
import {
  AGENT_INSTRUCTIONS_TEMPLATE,
  seedsAgentInstructions,
} from "../domain/agent-instructions.js";
import type { ReadTemplateSpec } from "../../templates/index.js";
import { ok, err, type Result } from "../../../core/result.js";
import type { DbTx } from "db";
import type { UnitOfWork } from "../../../core/unit-of-work.js";
import { emit, EventType } from "../../../events.js";
import { securityLog } from "../../../core/security-log.js";

export interface ContributionsStatus {
  settled: boolean;
  failures: DriverFailure[];
  preparingWorkspace: boolean;
  workspaceFailures: WorkspaceFailure[];
  unsupportedKinds: ContributionKind[];
}

export interface ContributionsProgress {
  version: number;
  settled: boolean;
  applied: boolean;
  failures: DriverFailure[];
}

export interface ContributionsProgressPort {
  status(agentId: string): Promise<ContributionsStatus>;
  statusMany(agentIds: string[]): Promise<Map<string, ContributionsStatus>>;
  progress(agentId: string): Promise<ContributionsProgress>;
  retryWorkspaceMutation(
    agentId: string,
    kind: WorkspaceMutationKind,
  ): Promise<boolean>;
}

export type RuntimeProgressPort = Pick<ContributionsProgressPort, "progress">;

export interface OnboardingChecklistReader {
  readMany(agentIds: readonly string[]): Promise<Map<string, OnboardingStep[]>>;
}

export interface PresetSeeder {
  seed(agentId: string, preset: EgressPreset, decidedBy: string): Promise<void>;
}

export interface TelegramBindingPort {
  peekFlow(flowId: string): Promise<{
    conversationId: string;
    telegramUserId: string;
    keycloakSub: string;
    chatTitle?: string;
  } | null>;
  consumeFlow(flowId: string): Promise<void>;
  findAgentByConversation(
    conversationId: string,
  ): Promise<{ agentId: string; authorizedBy: string } | null>;
  bind(
    conversationId: string,
    agentId: string,
    authorizedBy: string,
  ): Promise<"bound" | "conflict">;
  postMessage(
    agentId: string,
    conversationId: string,
    text: string,
  ): Promise<{ ok: true } | { error: string }>;
  listConversations(
    agentId: string,
  ): Promise<({ id: string; title: string } & Partial<SessionChoiceSlots>)[]>;
  unbind(conversationId: string): Promise<void>;
}

export function executeTelegramBind(deps: {
  owner: string | undefined;
  getAgent: (agentId: string) => Promise<{ id: string; name: string } | null>;
  binding: TelegramBindingPort;
  /* UNIT_BOUNDARY_DESCRIPTION: a Restricted Agent is bound to no Telegram chat:
   * nothing there carries its owner's approval of what it posts. */
  isRestricted: (agentId: string) => Promise<boolean>;
}) {
  return async (
    agentId: string,
    flowId: string,
  ): Promise<BindTelegramChatResult> => {
    const flow = await deps.binding.peekFlow(flowId);
    if (!flow) return err({ type: "FlowInvalid" as const });

    if (!deps.owner || flow.keycloakSub !== deps.owner) {
      securityLog("warn", "authz.owner_mismatch", {
        category: "authz",
        actor: deps.owner ?? null,
        actorKind: "user",
        decision: "deny",
        reason: "telegram-bind-sub-mismatch",
        detail: { conversationId: flow.conversationId },
      });
      return err({ type: "FlowInvalid" as const });
    }

    const agent = await deps.getAgent(agentId);
    if (!agent) return err({ type: "AgentNotFound" as const });
    if (await deps.isRestricted(agentId).catch(() => true))
      return err({ type: "RestrictedAgentReach" as const });

    const chat = telegramChatOf(flow.conversationId);
    const existing = await deps.binding.findAgentByConversation(chat);
    if (existing && existing.agentId !== agentId) {
      return err({ type: "ChatAlreadyBound" as const });
    }
    if (!existing) {
      const outcome = await deps.binding.bind(chat, agentId, flow.keycloakSub);
      if (outcome === "conflict") {
        const raced = await deps.binding.findAgentByConversation(chat);
        if (!raced || raced.agentId !== agentId)
          return err({ type: "ChatAlreadyBound" as const });
      }
    }

    await deps.binding.consumeFlow(flowId);

    securityLog("info", "channel.chat_bound", {
      category: "authz-list",
      actor: deps.owner,
      actorKind: "user",
      surface: "telegram",
      agentId,
      result: "success",
      detail: {
        conversationId: chat,
        telegramUserId: flow.telegramUserId,
      },
    });

    emit({
      type: EventType.TelegramChatBound,
      ownerSub: flow.keycloakSub,
      agentId,
    });

    const post = await deps.binding.postMessage(
      agentId,
      chat,
      `This chat is now connected to ${agent.name}. Run the unbind command to disconnect.`,
    );
    if ("error" in post) {
      securityLog("warn", "channel.chat_bound.notify_failed", {
        category: "channel",
        actor: deps.owner,
        actorKind: "user",
        surface: "telegram",
        agentId,
        result: "failure",
        reason: post.error,
        detail: { conversationId: chat },
      });
    }

    return ok({ chatTitle: flow.chatTitle ?? null });
  };
}

const NO_BACKGROUND_WORK: AgentBackgroundWork = {
  sessions: [],
  keptProcesses: 0,
  openLinks: 0,
};

export function executeBackgroundWorkRead(deps: {
  getAgent: (id: string) => Promise<Pick<InfraAgent, "hibernated"> | null>;
  agentServiceStatus: AgentServiceStatusClient;
}) {
  return async (id: string): Promise<AgentBackgroundWork | null> => {
    const infra = await deps.getAgent(id);
    if (!infra) return null;
    if (infra.hibernated) return NO_BACKGROUND_WORK;
    try {
      return await deps.agentServiceStatus.backgroundWork(id);
    } catch {
      return NO_BACKGROUND_WORK;
    }
  };
}

export function executeTelegramUnbind(deps: {
  owner: string | undefined;
  getAgent: (agentId: string) => Promise<{ id: string; name: string } | null>;
  binding: TelegramBindingPort;
}) {
  return async (
    agentId: string,
    conversationId: string,
  ): Promise<UnbindTelegramChatResult> => {
    const agent = await deps.getAgent(agentId);
    if (!agent) return err({ type: "AgentNotFound" as const });

    const existing = await deps.binding.findAgentByConversation(conversationId);
    if (!existing || existing.agentId !== agentId)
      return err({ type: "ChatNotFound" as const });

    const post = await deps.binding.postMessage(
      agentId,
      conversationId,
      `This chat was disconnected from ${agent.name} by its owner. Run the bind command to connect it again.`,
    );
    if ("error" in post) {
      securityLog("warn", "channel.chat_unbound.notify_failed", {
        category: "channel",
        actor: deps.owner ?? null,
        actorKind: "user",
        surface: "telegram",
        agentId,
        result: "failure",
        reason: post.error,
        detail: { conversationId },
      });
    }

    await deps.binding.unbind(conversationId);
    securityLog("info", "channel.chat_unbound", {
      category: "authz-list",
      actor: deps.owner ?? null,
      actorKind: "user",
      surface: "telegram",
      agentId,
      result: "success",
      detail: { conversationId, viaUi: true },
    });
    if (deps.owner)
      emit({
        type: EventType.TelegramChatUnbound,
        ownerSub: deps.owner,
        agentId,
      });
    return ok(null);
  };
}

interface SlackConversationRef {
  channelId: string;
  teamId: string;
}

function slackConversationRef(channel: {
  slackChannelId: string;
  teamId?: string;
}): SlackConversationRef {
  return { channelId: channel.slackChannelId, teamId: channel.teamId ?? "" };
}

function slackConversationKey(ref: SlackConversationRef): string {
  return `${ref.teamId}/${ref.channelId}`;
}

const SLACK_LABEL_BUDGET_MS = 2_000;

function withinBudget<T>(
  work: Promise<T>,
  budgetMs: number,
): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), budgetMs);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

export type SlackConnectResult =
  | Extract<ConnectSlackResult, { ok: true }>
  | {
      ok: false;
      error: Exclude<
        ConnectSlackError,
        {
          type:
            "SlackAccountUnlinked" | "NotChannelMember" | "MembershipUnchecked";
        }
      >;
    };

type SlackChannelMembership =
  | { kind: "member"; slackUserId: string }
  | { kind: "not-member" }
  | { kind: "unlinked" };

export interface SlackBindingPort {
  peekFlow(flowId: string): Promise<{
    slackChannelId: string;
    teamId: string;
    slackUserId: string;
    keycloakSub: string;
    channelTitle?: string;
    onboard?: boolean;
    /* UNIT_BOUNDARY_DESCRIPTION: when this authorization was minted, so a bind can
     * tell the press it undoes from a newer one. */
    createdAt: number;
  } | null>;
  consumeFlow(flowId: string): Promise<void>;
  isAssistant(agentId: string): Promise<boolean>;
  ownsSlackAccount(
    keycloakSub: string,
    teamId: string,
    slackUserId: string,
  ): Promise<boolean>;
  welcome(agentId: string, teamId: string, dmChannelId: string): Promise<void>;
  postMessage(
    agentId: string,
    slackChannelId: string,
    text: string,
  ): Promise<{ ok: true } | { error: string }>;
  brand: { name: string; short: string };
}

type ConversationDefault =
  { isDefault: true } | { isDefault: false; defaultName: string | null };

type ConversationDefaultReader = (
  agentId: string,
  slackChannelId: string,
) => Promise<ConversationDefault>;

function slackConnectNotice(notice: {
  agentName: string;
  slackChannelId: string;
  connectedBy: string;
  conversationDefault: ConversationDefault;
  brand: { name: string; short: string };
  postOnly?: boolean;
}): string {
  const { agentName, brand, conversationDefault } = notice;
  const name = `**${agentName}**`;
  if (notice.postOnly)
    return `${name}, owned by <@${notice.connectedBy}>, can now post here. It only posts: it does not read this conversation, and messages here do not reach it.`;
  if (notice.slackChannelId.startsWith("D"))
    return conversationDefault.isDefault
      ? `This DM is now connected to ${name}. Message it here, no mention needed.`
      : `This DM is now connected to ${name}. Start your message with ${agentName} to reach it. Every agent connected to this DM can read what the others write here.`;
  const connected = `This channel is now connected to ${name}, owned by <@${notice.connectedBy}>. Everyone here can use it.`;
  if (conversationDefault.isDefault)
    return [connected, `Send \`@${brand.name}\` to talk to it.`].join("\n\n");
  const unnamed = conversationDefault.defaultName
    ? ` \`@${brand.name}\` with no name goes to ${conversationDefault.defaultName}, the default agent here.`
    : "";
  return [
    connected,
    `Send \`@${brand.name} ${agentName}\` to talk to it.${unnamed}`,
  ].join("\n\n");
}

/* UNIT_BOUNDARY_DESCRIPTION: what a conversation is told when a connected
 * Agent turns post-only or back. The people there were told one thing when it
 * was connected, and the change makes that untrue: they can no longer talk to
 * it, or they now can. When the Agent held the conversation's default, the
 * notice also says who answers a plain mention now. */
function slackModeChangeNotice(notice: {
  agentName: string;
  postOnly: boolean;
  gaveUpDefault: boolean;
  conversationDefault: ConversationDefault;
  brand: { name: string; short: string };
}): string {
  const { agentName, brand, conversationDefault } = notice;
  const name = `**${agentName}**`;
  if (!notice.postOnly)
    return [
      `${name} can now be talked to here. Everyone here can use it.`,
      conversationDefault.isDefault
        ? `Send \`@${brand.name}\` to talk to it.`
        : `Send \`@${brand.name} ${agentName}\` to talk to it.`,
    ].join("\n\n");
  const onlyPosts = `${name} now only posts here. It does not read this conversation, and messages here do not reach it.`;
  if (!notice.gaveUpDefault) return onlyPosts;
  const takenBy = conversationDefault.isDefault
    ? null
    : conversationDefault.defaultName;
  return [
    onlyPosts,
    takenBy
      ? `It was the default agent here. \`@${brand.name}\` with no name now goes to ${takenBy}.`
      : `It was the default agent here, so \`@${brand.name}\` with no name now reaches no one until an agent's owner runs \`/${brand.short} default <agent>\`.`,
  ].join("\n\n");
}

async function announceSlackModeChange(
  binding: SlackBindingPort,
  actor: string | null,
  change: {
    agentId: string;
    agentName: string;
    slackChannelId: string;
    postOnly: boolean;
    gaveUpDefault: boolean;
    conversationDefault: ConversationDefault;
  },
): Promise<void> {
  let failure: string;
  try {
    const post = await binding.postMessage(
      change.agentId,
      change.slackChannelId,
      slackModeChangeNotice({ ...change, brand: binding.brand }),
    );
    if (!("error" in post)) return;
    failure = post.error;
  } catch (e) {
    failure = e instanceof Error ? e.message : String(e);
  }
  securityLog("warn", "channel.mode_change.notify_failed", {
    category: "channel",
    actor,
    actorKind: "user",
    surface: "slack",
    agentId: change.agentId,
    result: "failure",
    reason: failure,
    detail: { slackChannelId: change.slackChannelId },
  });
}

async function announceSlackConnect(
  binding: SlackBindingPort,
  actor: string | null,
  notice: {
    agentId: string;
    agentName: string;
    slackChannelId: string;
    connectedBy: string;
    postOnly?: boolean;
  },
  readDefault: ConversationDefaultReader,
): Promise<void> {
  let failure: string;
  try {
    const conversationDefault = await readDefault(
      notice.agentId,
      notice.slackChannelId,
    );
    const post = await binding.postMessage(
      notice.agentId,
      notice.slackChannelId,
      slackConnectNotice({
        ...notice,
        conversationDefault,
        brand: binding.brand,
      }),
    );
    if (!("error" in post)) return;
    failure = post.error;
  } catch (e) {
    failure = e instanceof Error ? e.message : String(e);
  }
  securityLog("warn", "channel.chat_bound.notify_failed", {
    category: "channel",
    actor,
    actorKind: "user",
    surface: "slack",
    agentId: notice.agentId,
    result: "failure",
    reason: failure,
    detail: { slackChannelId: notice.slackChannelId },
  });
}

export function executeSlackBind(deps: {
  owner: string | undefined;
  getAgent: (agentId: string) => Promise<{ id: string; name: string } | null>;
  findChannelBindings: (
    slackChannelId: string,
  ) => Promise<{ agentId: string }[]>;
  readDefault: ConversationDefaultReader;
  connectShared: (
    agentId: string,
    slackChannelId: string,
    teamId: string,
    postOnly: boolean,
    dm?: { slackUserId: string; mintedAt: number },
    ownerDirectMessage?: boolean,
  ) => Promise<SlackConnectResult>;
  binding: SlackBindingPort;
}) {
  return async (
    agentId: string,
    flowId: string,
    modes?: Pick<SlackBindingModes, "postOnly">,
  ): Promise<BindSlackChannelResult> => {
    const postOnly = modes?.postOnly === true;
    const flow = await deps.binding.peekFlow(flowId);
    if (!flow) return err({ type: "FlowInvalid" as const });

    if (!deps.owner || flow.keycloakSub !== deps.owner) {
      securityLog("warn", "authz.owner_mismatch", {
        category: "authz",
        actor: deps.owner ?? null,
        actorKind: "user",
        decision: "deny",
        reason: "slack-bind-sub-mismatch",
        detail: { slackChannelId: flow.slackChannelId },
      });
      return err({ type: "FlowInvalid" as const });
    }

    const agent = await deps.getAgent(agentId);
    if (!agent) return err({ type: "AgentNotFound" as const });

    const existing = await deps.findChannelBindings(flow.slackChannelId);
    if (existing.some((b) => b.agentId === agentId))
      return err({ type: "ChannelAlreadyBound" as const });

    const connected = await deps.connectShared(
      agentId,
      flow.slackChannelId,
      flow.teamId,
      postOnly,
      /* UNIT_BOUNDARY_DESCRIPTION: the only bind that can undo a press — a "Get
       * started" completed into the person's own DM — names them and the moment
       * that flow was minted, so the bind's own transaction clears the mark the
       * press left without touching a newer one. */
      flow.onboard === true && isSlackDirectMessageId(flow.slackChannelId)
        ? { slackUserId: flow.slackUserId, mintedAt: flow.createdAt }
        : undefined,
      /* UNIT_BOUNDARY_DESCRIPTION: a link minted in a DM by one of the owner's
       * own linked Slack accounts, and opened by the owner, proves the DM is
       * the owner's own: a slash command in a DM with the app comes only from
       * the person in it. */
      isSlackDirectMessageId(flow.slackChannelId) &&
        (await deps.binding
          .ownsSlackAccount(deps.owner, flow.teamId, flow.slackUserId)
          .catch(() => false)),
    );
    if (!connected.ok) {
      switch (connected.error.type) {
        case "WorkspaceUnresolved":
          return err({ type: "WorkspaceUnresolved" as const });
        case "WorkspaceUnreachable":
          return err({ type: "WorkspaceUnreachable" as const });
        case "NoSlackWorkspace":
          return err({ type: "NoSlackWorkspace" as const });
        case "AgentNotFound":
          return err({ type: "AgentNotFound" as const });
        case "ChannelAlreadyBound":
          return err({ type: "ChannelAlreadyBound" as const });
        case "RestrictedAgentReach":
          return err({ type: "RestrictedAgentReach" as const });
        case "RestrictedAgentForeignDirectMessage":
          return err({ type: "RestrictedAgentForeignDirectMessage" as const });
        default:
          return connected.error satisfies never;
      }
    }

    await deps.binding.consumeFlow(flowId);

    securityLog("info", "channel.chat_bound", {
      category: "authz-list",
      actor: deps.owner,
      actorKind: "user",
      surface: "slack",
      agentId,
      result: "success",
      detail: {
        slackChannelId: flow.slackChannelId,
        slackUserId: flow.slackUserId,
        postOnly,
      },
    });

    /* UNIT_BOUNDARY_DESCRIPTION: a DM's "Get started" that connected the
     * person's assistant ends in its greeting rather than the connect notice;
     * another Agent picked on the same link gets the ordinary notice. The
     * greeting is best effort: the binding stands either way. */
    if (
      flow.onboard &&
      isSlackDirectMessageId(flow.slackChannelId) &&
      (await deps.binding.isAssistant(agentId))
    )
      await deps.binding
        .welcome(agentId, flow.teamId, flow.slackChannelId)
        .catch((e: unknown) =>
          securityLog("warn", "channel.chat_bound.notify_failed", {
            category: "channel",
            actor: deps.owner ?? null,
            actorKind: "user",
            surface: "slack",
            agentId,
            result: "failure",
            reason: e instanceof Error ? e.message : String(e),
            detail: { slackChannelId: flow.slackChannelId },
          }),
        );
    else
      await announceSlackConnect(
        deps.binding,
        deps.owner ?? null,
        {
          agentId,
          agentName: agent.name,
          slackChannelId: flow.slackChannelId,
          connectedBy: flow.slackUserId,
          postOnly,
        },
        deps.readDefault,
      );

    return ok({
      slackChannelId: flow.slackChannelId,
      channelTitle: flow.channelTitle ?? null,
    });
  };
}

export function executeTemplateUpgrade(deps: {
  actor: string | undefined;
  actorKind?: "user" | "system";
  getAgent: (id: string) => Promise<InfraAgent | null>;
  readTemplateSpec: ReadTemplateSpec;
  patchSpec: (
    id: string,
    patch: { image: string; harness?: string },
  ) => Promise<InfraAgent | null>;
}) {
  return async (
    id: string,
    expectedToImage?: string,
  ): Promise<
    { ok: true; value: InfraAgent } | { ok: false; error: UpgradeAgentError }
  > => {
    const infra = await deps.getAgent(id);
    if (!infra) return err({ type: "AgentNotFound" as const });
    if (!infra.templateId) return err({ type: "TemplateNotFound" as const });
    const tmpl = await deps.readTemplateSpec(infra.templateId);
    if (!tmpl) return err({ type: "TemplateNotFound" as const });

    if (expectedToImage !== undefined && expectedToImage !== tmpl.spec.image)
      return err({ type: "TemplateMoved" as const });

    const update = templateImageUpdate(infra.spec.image, tmpl.spec.image);
    if (!update) return ok(infra);

    const harness =
      infra.spec.harness ??
      (Object.hasOwn(RETIRED_TEMPLATE_HARNESS, infra.templateId)
        ? RETIRED_TEMPLATE_HARNESS[infra.templateId]
        : tmpl.spec.harness);
    const patched = await deps.patchSpec(id, {
      image: update.toImage,
      ...(harness ? { harness } : {}),
    });
    if (!patched) return err({ type: "AgentNotFound" as const });
    securityLog("info", "agent.upgrade", {
      category: "resource",
      actor: deps.actor ?? null,
      actorKind: deps.actorKind ?? "user",
      agentId: id,
      result: "success",
      detail: {
        templateId: infra.templateId,
        fromImage: update.fromImage,
        toImage: update.toImage,
      },
    });
    return ok(patched);
  };
}

export type AgentCleanupHook = (agentId: string) => Promise<void>;

function dropProtectedEnvs(env: EnvVar[]): EnvVar[] {
  return env.filter((e) => !isProtectedAgentEnvName(e.name));
}

function withUserEnv(infra: InfraAgent, env: EnvVar[]): InfraAgent {
  return { ...infra, spec: { ...infra.spec, env } };
}

// UNIT_BOUNDARY_DESCRIPTION: refuses a new agent when its owner's shared storage is too full to hold one machine, in the runner's own figures. Unreadable or absent is null, which refuses nothing.
export interface StorageGatePort {
  assertCanCreateVm(): Promise<void>;
}

export function createAgentsService(deps: {
  repo: AgentsRepository;
  /* UNIT_BOUNDARY_DESCRIPTION: the one check of a write only the owner makes; it refuses an Agent, and a person's API key on a sub-agent. */
  refuseUndecidable: RefuseUndecidable;
  agentEnvRepo: AgentEnvRepository;
  agentIdleTimeoutMinutes: number;
  owner: string | undefined;
  actor: string | undefined;
  readTemplateSpec: ReadTemplateSpec;
  lastHelloAt?: (agentId: string) => Promise<Date | null>;
  presetSeeder?: PresetSeeder;
  cleanupHooks: readonly AgentCleanupHook[];
  registrySecretPort: AgentRegistrySecretPort;
  secretRefs: AgentSecretRefPort;
  runtimeMutator: RuntimeMutator;
  contributionsProgress: ContributionsProgressPort;
  onboardingChecklists: OnboardingChecklistReader;
  agentServiceStatus: AgentServiceStatusClient;
  agentDefaultLimits: DefaultResourceLimits;
  defaultHarness?: string;
  /* UNIT_BOUNDARY_DESCRIPTION: the harnesses offered to a Restricted Agent. Absent, a restricted create keeps the harness it would get. */
  restrictedHarnesses?: ReadonlySet<string>;
  telemetry?: boolean;
  storageGate?: StorageGatePort;
  /** UNIT_BOUNDARY_DESCRIPTION: what a new Agent starts on: the owner's default profile (its name), else the base default (no name); its harness, the Connection a new Agent on that harness is granted in place of the harness's provider order, and the binding of the Agent's chat default to it, which answers why it did not bind; null while there is none to offer. `restricted` asks for a Restricted Agent's, which runs In-house Models alone, on the harness its create settled, or null while it settled none; its model is null while the provider it is granted could not be read, and its Connection too when the owner holds none for it. */
  newAgentDefault?: (restricted?: { harness: string | null }) => Promise<{
    name: string | null;
    model: string | null;
    harness: string;
    connectionId: string | null;
    bind: (agentId: string) => Promise<string | null>;
  } | null>;
  grantProvisioner?: {
    resolveSpecGrants(sel: {
      connectionIds: string[];
      providerConnectionId?: string;
    }): Promise<{ grantedConnectionIds: string[] }>;
    defaultProviders(
      connectionIds: string[],
      template: {
        harness?: string;
        providers?: readonly string[];
        preferred?: readonly string[];
      },
    ): Promise<{
      ids: string[];
      source: Exclude<AgentDefaultProvider["source"], "profile">;
    }>;
    /* UNIT_BOUNDARY_DESCRIPTION: writes a new Agent's first grants, with their checks and their credentials, before the Agent is written under the id the create made; answers the Connections granted and their derived credentials for the Agent's first spec. */
    grantBeforeCreate(
      agentId: string,
      sel: {
        connectionIds: string[];
        scopes?: ReadonlyMap<string, GrantScope>;
        asOwner?: ReadonlySet<string>;
        restricted?: boolean;
      },
    ): Promise<{
      grantedConnectionIds: string[];
      derivedCredentials: { connectionId: string; key: string }[];
    }>;
    /* UNIT_BOUNDARY_DESCRIPTION: takes back what grantBeforeCreate wrote, for a create that did not write its Agent. */
    ungrantBeforeCreate(agentId: string): Promise<void>;
    /* UNIT_BOUNDARY_DESCRIPTION: sets the new Agent's Connections again once it exists: the grants are written already, so this projects them onto the Agent, its egress rules and its runtime. */
    applyAfterCreate(
      agentId: string,
      sel: {
        connectionIds: string[];
        scopes?: ReadonlyMap<string, GrantScope>;
        asOwner?: ReadonlySet<string>;
      },
    ): Promise<void>;
    /* UNIT_BOUNDARY_DESCRIPTION: the scopes a child of the launching Agent carries on its grants of these Connections: the launcher's own scopes, and the child's own scope on the DAM Connection whichever way the launcher holds it, so a launcher that acts as its owner never passes that on. */
    inherited(
      parentAgentId: string,
      connectionIds: readonly string[],
    ): Promise<Map<string, GrantScope>>;
    /* UNIT_BOUNDARY_DESCRIPTION: the owner's platform Connection, made if the owner has none yet, which every new Agent holds as itself; null on an install without one, or when it could not be made. */
    platformConnection(): Promise<string | null>;
    /* UNIT_BOUNDARY_DESCRIPTION: which of these Connections are GitHub sign-ins or installations: an Agent's grant of one always names a token made for that grant, never the account's own credential. */
    accounts(connectionIds: readonly string[]): Promise<string[]>;
    /* UNIT_BOUNDARY_DESCRIPTION: the harnesses of the catalog each of the given model-provider Connections runs, in catalog order; a Connection that is no provider is absent. */
    providerHarnesses(
      connectionIds: readonly string[],
    ): Promise<Map<string, string[]>>;
    /* UNIT_BOUNDARY_DESCRIPTION: what an Agent holds: every Connection granted to it, and the model providers among them. A new sub-agent starts with one of these providers and nothing its parent does not hold. */
    heldBy(agentId: string): Promise<{
      connectionIds: string[];
      providers: HeldProvider[];
    }>;
  };
  /* UNIT_BOUNDARY_DESCRIPTION: gives a new Agent its Environments rule and key before it is written, so its gateway is built with the key's Secret; the Agent's created event issues them again, which changes nothing once they exist. Absent on an install without Environments. */
  agentAccess?: { issue(agentId: string, ownerSub: string): Promise<void> };
  /* UNIT_BOUNDARY_DESCRIPTION: copies one Agent's own tool approval onto another of the same owner, for a new sub-agent, which starts on its parent's. */
  copyToolApproval?: (fromAgentId: string, toAgentId: string) => Promise<void>;
  /* UNIT_BOUNDARY_DESCRIPTION: the chat default a create sets before the new Agent's first hello: the model it picks on a provider for a harness (null while that provider has not listed one), the check of a pair the create names against the Connections it grants, and the save. */
  startPair?: {
    pick(
      harness: string,
      connectionId: string,
      restricted?: boolean,
    ): Promise<string | null>;
    check(
      pair: {
        harness: string;
        model: string;
        settings?: Record<string, string>;
      },
      grantedConnectionIds: readonly string[],
      restricted?: boolean,
    ): Promise<SessionPair>;
    save(agentId: string, pair: SessionPair): Promise<void>;
  };
  listChannelsByOwner: () => Promise<Map<string, ChannelConfig[]>>;
  listChannelsByAgent: (
    agentId: string,
    owner: string,
  ) => Promise<ChannelConfig[]>;
  deleteChannelByType: (agentId: string, type: ChannelType) => Promise<void>;
  deleteSlackChannelByAgent: (
    agentId: string,
    slackChannelId: string,
  ) => Promise<boolean>;
  forgetSlackThreads: (
    agentId: string,
    slackChannelId: string,
    teamId: string,
  ) => Promise<number>;
  forgetAllSlackThreads: (agentId: string) => Promise<void>;
  unitOfWork: UnitOfWork;
  /* UNIT_BOUNDARY_DESCRIPTION: the write a completed Get started bind makes on
   * the Disconnect state, inside its own transaction: it deletes the mark a press
   * left before the flow was minted. It is a no-op with no mark, so it changes
   * nothing for a person who never pressed the button. */
  clearDmOptOut: (
    tx: DbTx,
    input: { teamId: string; slackUserId: string; mintedAt: number },
  ) => Promise<void>;
  channelsTxRepo: {
    upsertChannel: (
      tx: DbTx,
      agentId: string,
      channel: ChannelConfig,
    ) => Promise<void>;
    listByAgent: (tx: DbTx, agentId: string) => Promise<ChannelConfig[]>;
    claimDefaultIfVacant: (
      tx: DbTx,
      agentId: string,
      slackChannelId: string,
    ) => Promise<boolean>;
    handDefaultToFirstReachable?: (
      tx: DbTx,
      slackChannelId: string,
    ) => Promise<string | null>;
  };
  resolveSlackWorkspace: (
    slackChannelId: string,
  ) => Promise<
    | { kind: "resolved"; teamId: string }
    | { kind: "unknown" }
    | { kind: "unreachable" }
    | { kind: "none" }
  >;
  slackChannelMembership?: (
    keycloakSub: string,
    slackChannelId: string,
    teamId: string,
  ) => Promise<SlackChannelMembership>;
  /* UNIT_BOUNDARY_DESCRIPTION: whether the Agent is a Restricted Agent, by its
   * own mark or its parent's. Such an Agent is bound only to its owner's own
   * Slack DM, never on Telegram, and it takes no whispers. */
  isRestricted: (agentId: string) => Promise<boolean>;
  findSlackBindings: (slackChannelId: string) => Promise<
    {
      agentId: string;
      owner: string;
      teamId: string;
      ambient: boolean;
      history: boolean;
      isDefault: boolean;
      postOnly: boolean;
    }[]
  >;
  telegramBinding?: TelegramBindingPort;
  slackBinding?: SlackBindingPort;
  resolveSlackConversationLabels?: (
    refs: SlackConversationRef[],
  ) => Promise<
    (SlackConversationRef & { label: SlackConversationLabel | null })[]
  >;
  readSlackLoopGuardDrops?: (
    slackChannelIds: string[],
  ) => Promise<Map<string, SlackLoopGuardDrops>>;
  editors: AgentEditorsRepository;
  actingAsOwner: ActingAsOwner;
  /* UNIT_BOUNDARY_DESCRIPTION: an Agent's grant lock, `agent:connections:<agentId>`: every write of the Agent's grants holds it, so a change of its Editor List under it is checked against the grants as they stand. */
  grantLock: <T>(agentId: string, fn: () => Promise<T>) => Promise<T>;
  /* UNIT_BOUNDARY_DESCRIPTION: the stored parent of every sub-agent, and the most sub-agents one Agent may hold on this install. */
  parents: AgentParentsRepository;
  subAgentsMax: number;
  /* UNIT_BOUNDARY_DESCRIPTION: who the access of each Agent is shown for: the request's caller, or null for the platform's own work, which shows nobody's. */
  viewer: Authenticated | null;
  resolveUserEmail: (sub: string) => Promise<string | null>;
}): AgentsService {
  const editorEmail =
    deps.viewer === null ? null : signedInEmailOf(deps.viewer);
  // UNIT_BOUNDARY_DESCRIPTION: every key of the Secret a secretRef names becomes the agent's environment, and the name alone reaches any Secret in the agent namespace, so a secretRef is accepted only for a Secret its agent's owner holds. An empty one clears the field and needs no check. The refusal reads the same whether the Secret is missing or belongs to someone else, so it cannot be used to learn which Secrets exist.
  async function assertOwnSecretRef(
    secretRef: string | undefined,
    owner: string | undefined,
    agentId?: string,
  ): Promise<void> {
    if (!secretRef) return;
    if (owner && (await deps.secretRefs.isOwnedBy(secretRef, owner))) return;
    securityLog("warn", "agent.secret_ref.refused", {
      category: "resource",
      actor: deps.actor ?? null,
      actorKind: "user",
      result: "failure",
      ...(agentId ? { agentId } : {}),
      target: secretRef,
      reason: "secret not owned by the agent's owner",
    });
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `secretRef "${secretRef}" does not name a Secret you own`,
    });
  }

  async function assertNameFree(
    name: string,
    owner: string | undefined,
    agentId?: string,
  ): Promise<void> {
    const taken = (await deps.repo.list(owner)).some(
      (a) => a.name === name && a.id !== agentId,
    );
    if (taken)
      throw new TRPCError({
        code: "CONFLICT",
        message: `you already have an agent named "${name}"`,
      });
  }

  /* UNIT_BOUNDARY_DESCRIPTION: a Restricted Agent runs only a harness offered to it. A create that names another is refused; one that names none and would start on another starts on the install's default harness, or is refused when that is not offered either. */
  function restrictedHarness(
    spec: Record<string, unknown>,
    named: string | undefined,
  ): void {
    const offered = deps.restrictedHarnesses;
    const harness = spec.harness;
    if (!offered || typeof harness !== "string" || offered.has(harness)) return;
    const fallback = deps.defaultHarness;
    if (
      named === undefined &&
      fallback !== undefined &&
      offered.has(fallback)
    ) {
      spec.harness = fallback;
      return;
    }
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: `A restricted agent runs internal models only, and the ${harness} harness is not offered to it.`,
    });
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the harness the default Template boots a create on that names none: one the provider it names runs, the default for new agents' harness first, then the install's, then the provider's first in catalog order; without a named provider, the default's harness, else the install's. */
  async function defaultTemplateHarness(
    providerConnectionId: string | undefined,
    profileHarness: string | undefined,
  ): Promise<string | undefined> {
    const fallback = profileHarness ?? deps.defaultHarness;
    if (providerConnectionId === undefined || !deps.grantProvisioner)
      return fallback;
    const runs =
      (
        await deps.grantProvisioner
          .providerHarnesses([providerConnectionId])
          .catch(() => new Map<string, string[]>())
      ).get(providerConnectionId) ?? [];
    return (
      [profileHarness, deps.defaultHarness, ...runs].find(
        (h): h is string => h !== undefined && runs.includes(h),
      ) ?? fallback
    );
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the chat default a create sets itself, checked before anything is written: the model it names, else, for a Template create that names its provider, that provider's preferred model for the harness. Null leaves the default to the default for new agents or to the first hello's conversion. */
  async function chatDefaultAtCreate(
    input: AgentCreateInput,
    harness: string | null,
    namedProvider: string | undefined,
    grantedConnectionIds: readonly string[],
    fromTemplate: boolean,
    restricted: boolean,
  ): Promise<SessionPair | null> {
    const asked = input.model !== undefined || input.settings !== undefined;
    if (asked && !deps.startPair)
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message:
          "this server cannot set the model a new agent starts on; create it, then set the model with an update",
      });
    if (asked && harness === null)
      throw new TRPCError({
        code: "BAD_REQUEST",
        message:
          "a create that names its model or settings names its harness or a Template too",
      });
    if (!deps.startPair || harness === null) return null;
    const picked =
      input.model === undefined &&
      namedProvider !== undefined &&
      fromTemplate &&
      !input.noDefaultProvider
        ? await deps.startPair
            .pick(harness, namedProvider, restricted)
            .catch((err: unknown) => {
              getLogger().warn(
                { err },
                "agent create: the named provider's models could not be read; the first hello converts the default instead",
              );
              return null;
            })
        : null;
    const model = input.model ?? picked;
    if (model === null) {
      if (input.settings !== undefined)
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "name the model the settings go with",
        });
      return null;
    }
    if (input.model === undefined && input.settings === undefined)
      return { harness, provider: namedProvider ?? null, model };
    return deps.startPair.check(
      {
        harness,
        model,
        ...(input.settings !== undefined && { settings: input.settings }),
      },
      grantedConnectionIds,
      restricted,
    );
  }

  /* UNIT_BOUNDARY_DESCRIPTION: what a create answers its Agent starts on: its harness, its chat default's model, and each model provider it was granted with what chose it and the harnesses it runs, so a caller sees a provider that cannot run the harness without asking again. */
  async function startsOnOf(
    harness: string | null,
    model: string | null,
    grantedConnectionIds: readonly string[],
    named: ReadonlySet<string>,
    defaultProvider: AgentDefaultProvider | undefined,
  ): Promise<AgentStart> {
    const runs = await deps
      .grantProvisioner!.providerHarnesses(grantedConnectionIds)
      .catch(() => new Map<string, string[]>());
    return {
      harness,
      model,
      providers: grantedConnectionIds.flatMap((connectionId) => {
        const harnesses = runs.get(connectionId);
        if (!harnesses) return [];
        const source: AgentStart["providers"][number]["source"] = named.has(
          connectionId,
        )
          ? "named"
          : defaultProvider?.connectionId === connectionId
            ? defaultProvider.source
            : "harness";
        return [{ connectionId, source, harnesses }];
      }),
    };
  }

  async function safeStatus(id: string): Promise<ContributionsStatus> {
    try {
      return await deps.contributionsProgress.status(id);
    } catch {
      return {
        settled: true,
        failures: [],
        preparingWorkspace: false,
        workspaceFailures: [],
        unsupportedKinds: [],
      };
    }
  }

  async function slackConversationLabels(
    channelLists: ChannelConfig[][],
  ): Promise<Map<string, SlackConversationLabel | null>> {
    const labels = new Map<string, SlackConversationLabel | null>();
    if (!deps.resolveSlackConversationLabels) return labels;
    const refs = new Map<string, SlackConversationRef>();
    for (const channel of channelLists.flat()) {
      if (channel.type !== ChannelType.Slack) continue;
      const ref = slackConversationRef(channel);
      refs.set(slackConversationKey(ref), ref);
    }
    if (refs.size === 0) return labels;
    const resolved = await withinBudget(
      deps.resolveSlackConversationLabels([...refs.values()]),
      SLACK_LABEL_BUDGET_MS,
    );
    for (const entry of resolved ?? []) {
      labels.set(slackConversationKey(entry), entry.label);
    }
    return labels;
  }

  type SlackChannelNotes = {
    labels: Map<string, SlackConversationLabel | null>;
    loopGuard: Map<string, SlackLoopGuardDrops>;
  };

  async function slackLoopGuardDrops(
    channelLists: ChannelConfig[][],
  ): Promise<Map<string, SlackLoopGuardDrops>> {
    const ids = [
      ...new Set(
        channelLists
          .flat()
          .flatMap((c) =>
            c.type === ChannelType.Slack ? c.slackChannelId : [],
          ),
      ),
    ];
    if (!deps.readSlackLoopGuardDrops || ids.length === 0) return new Map();
    return deps.readSlackLoopGuardDrops(ids).catch((err: unknown) => {
      getLogger().warn(
        { error: err instanceof Error ? err.message : String(err) },
        "agent.channels.loop_guard_unread",
      );
      return new Map();
    });
  }

  async function slackChannelNotes(
    channelLists: ChannelConfig[][],
  ): Promise<SlackChannelNotes> {
    const [labels, loopGuard] = await Promise.all([
      slackConversationLabels(channelLists),
      slackLoopGuardDrops(channelLists),
    ]);
    return { labels, loopGuard };
  }

  async function labelledChannelsOf(
    agentId: string,
    owner: string,
  ): Promise<ChannelConfig[]> {
    const channels = await deps.listChannelsByAgent(agentId, owner);
    return withSlackChannelNotes(channels, await slackChannelNotes([channels]));
  }

  function withSlackChannelNotes(
    channels: ChannelConfig[],
    notes: SlackChannelNotes,
  ): ChannelConfig[] {
    return channels.map((channel) => {
      if (channel.type !== ChannelType.Slack) return channel;
      const label = notes.labels.get(
        slackConversationKey(slackConversationRef(channel)),
      );
      const loopGuard = notes.loopGuard.get(channel.slackChannelId);
      return {
        ...channel,
        ...(label ? { label } : {}),
        ...(loopGuard ? { loopGuard } : {}),
      };
    });
  }

  async function templateUpdateFor(
    infra: InfraAgent,
  ): Promise<TemplateUpdate | undefined> {
    if (!infra.templateId) return undefined;
    const tmpl = await deps.readTemplateSpec(infra.templateId);
    if (!tmpl) return undefined;
    return templateImageUpdate(
      infra.spec.image,
      tmpl.spec.image,
      infra.imageUpdateRefused,
    );
  }

  async function project(
    infra: InfraAgent,
  ): Promise<ReturnType<typeof assembleAgent>> {
    const [channels, status, userEnv, templateUpdate, checklists] =
      await Promise.all([
        labelledChannelsOf(infra.id, infra.owner ?? deps.owner ?? ""),
        safeStatus(infra.id),
        deps.agentEnvRepo.list(infra.id),
        templateUpdateFor(infra),
        deps.onboardingChecklists.readMany([infra.id]),
      ]);
    return assembleAgent(
      withUserEnv(infra, userEnv),
      channels,
      status.failures,
      deps.agentIdleTimeoutMinutes,
      status.preparingWorkspace,
      templateUpdate,
      status.unsupportedKinds,
      status.workspaceFailures,
      checklists.get(infra.id),
    );
  }

  async function ownsOrDeny(id: string, surface: string): Promise<boolean> {
    if (!deps.owner || (await deps.repo.isOwnedBy(id, deps.owner))) return true;
    securityLog("warn", "authz.owner_mismatch", {
      category: "authz",
      actor: deps.actor ?? null,
      actorKind: "user",
      agentId: id,
      decision: "deny",
      reason: "not-owner",
      detail: { surface },
    });
    return false;
  }

  /* UNIT_BOUNDARY_DESCRIPTION: who a disable names: "owner" when the Agent's owner acts, otherwise the Agent Editor's email. An email that cannot be read leaves the disable unnamed rather than refusing it. */
  async function disabledByOf(
    owner: string | undefined,
  ): Promise<string | null> {
    const actor = deps.actor ?? deps.owner;
    if (!actor || actor === owner) return "owner";
    return deps.resolveUserEmail(actor).catch(() => null);
  }

  async function namedAgent(
    id: string,
  ): Promise<{ id: string; name: string } | null> {
    const infra = await deps.repo.get(id, deps.owner);
    return infra ? { id: infra.id, name: infra.name } : null;
  }

  const readConversationDefault: ConversationDefaultReader = async (
    agentId,
    slackChannelId,
  ) => {
    try {
      const holder = (await deps.findSlackBindings(slackChannelId)).find(
        (b) => b.isDefault,
      );
      if (holder?.agentId === agentId) return { isDefault: true };
      const named = holder ? await deps.repo.get(holder.agentId) : null;
      return { isDefault: false, defaultName: named?.name ?? null };
    } catch (err) {
      getLogger().warn(
        { err, agentId, slackChannelId },
        "agents: could not read the conversation's default agent; the connect notice names the agent's own mention, which reaches it either way",
      );
      return { isDefault: false, defaultName: null };
    }
  };

  /* UNIT_BOUNDARY_DESCRIPTION: what kind of Slack conversation an id names, as Slack says now: a channel, a DM, a group DM, or gone; null when Slack could not be asked in time. */
  const slackConversationLabel = async (
    slackChannelId: string,
    teamId: string | undefined,
  ): Promise<SlackConversationLabel | null> => {
    const channel: ChannelConfig = {
      type: ChannelType.Slack,
      slackChannelId,
      ...(teamId ? { teamId } : {}),
    };
    const labels = await slackConversationLabels([[channel]]);
    return (
      labels.get(slackConversationKey(slackConversationRef(channel))) ?? null
    );
  };

  const unresolvedWorkspace = (workspace: {
    kind: "unknown" | "unreachable" | "none";
  }) =>
    match(workspace.kind)
      .with("unreachable", () => ({ type: "WorkspaceUnreachable" as const }))
      .with("none", () => ({ type: "NoSlackWorkspace" as const }))
      .with("unknown", () => ({ type: "WorkspaceUnresolved" as const }))
      .exhaustive();

  const connectorInConversation = async (
    slackChannelId: string,
    teamId: string,
  ): Promise<Result<string, ConnectSlackError>> => {
    if (!deps.actor || !deps.slackChannelMembership)
      return err({ type: "SlackAccountUnlinked" });
    let membership: SlackChannelMembership;
    try {
      membership = await deps.slackChannelMembership(
        deps.actor,
        slackChannelId,
        teamId,
      );
    } catch (e) {
      getLogger().warn(
        { err: e, slackChannelId },
        "agents: could not ask Slack whether the person is in the channel",
      );
      return err({ type: "MembershipUnchecked" });
    }
    return match(membership)
      .with({ kind: "member" }, ({ slackUserId }) => ok(slackUserId))
      .with({ kind: "unlinked" }, () =>
        err({ type: "SlackAccountUnlinked" as const }),
      )
      .with({ kind: "not-member" }, () =>
        err({ type: "NotChannelMember" as const }),
      )
      .exhaustive();
  };

  /* UNIT_BOUNDARY_DESCRIPTION: a sub-agent keeps web search control while its parent has it on, so nobody turns it off there first: the parent's would hold anyway, and the sub-agent's gateway would stop sending what the check reads. */
  async function refuseWhileParentSearchesUnderControl(agentId: string) {
    const parentId = await deps.parents.parentOf(agentId);
    if (parentId === null) return;
    const parent = await deps.repo.get(parentId);
    if (parent?.spec.webSearchControl !== true) return;
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "Web search control stays on for a sub-agent while it is on for its parent. Turn it off for the parent first.",
    });
  }

  /* UNIT_BOUNDARY_DESCRIPTION: whether the Agent is a Restricted Agent, by its
   * own mark or its parent's. A mark that cannot be read counts as restricted,
   * so a lookup failure never opens a conversation to it. */
  const restrictedAgent = async (agent: {
    id: string;
    restricted?: boolean | undefined;
  }): Promise<boolean> =>
    agent.restricted === true ||
    (await deps.isRestricted(agent.id).catch(() => true));

  /* UNIT_BOUNDARY_DESCRIPTION: whether a Slack conversation is a 1:1 DM between
   * the bot and one of the owner's own linked Slack accounts: the one place a
   * Restricted Agent is bound so that someone talks to it. Anything that
   * cannot be checked is not that DM. */
  const ownersOwnDirectMessage = async (
    owner: string | undefined,
    slackChannelId: string,
    teamId: string | undefined,
  ): Promise<boolean> => {
    if (
      !owner ||
      teamId === undefined ||
      !isSlackDirectMessageId(slackChannelId) ||
      !deps.slackChannelMembership
    )
      return false;
    try {
      const membership = await deps.slackChannelMembership(
        owner,
        slackChannelId,
        teamId,
      );
      return membership.kind === "member";
    } catch (e) {
      getLogger().warn(
        { err: e, slackChannelId },
        "agents: could not ask Slack whose DM this is; a restricted agent is not bound there",
      );
      return false;
    }
  };

  const connectSlackImpl = async (
    id: string,
    slackChannelId: string,
    modes: SlackBindingModes,
    knownWorkspace?: string,
    customEmoji?: string[] | null,
    /* UNIT_BOUNDARY_DESCRIPTION: the press a completed Get started undoes, given
     * only by that bind: the mark it names is deleted in this same transaction,
     * once the binding stands, so the two can never disagree. */
    dmOptOut?: { slackUserId: string; mintedAt: number },
    /* UNIT_BOUNDARY_DESCRIPTION: the caller already proved the conversation is
     * the owner's own DM with the app, as a bind link from that DM does: the
     * owner's linked Slack account ran the command there and the owner signed
     * in. Slack is then not asked again, which also needs no scope that lists
     * DMs. */
    provenOwnerDirectMessage = false,
  ): Promise<SlackConnectResult> => {
    const infra = await deps.repo.get(id, deps.owner);
    if (!infra) return err({ type: "AgentNotFound" });

    const existing = (await deps.findSlackBindings(slackChannelId)).find(
      (b) => b.agentId === id,
    );

    const settledWorkspace = knownWorkspace ?? existing?.teamId;
    const workspace =
      settledWorkspace === undefined
        ? await deps.resolveSlackWorkspace(slackChannelId)
        : ({ kind: "resolved", teamId: settledWorkspace } as const);
    if (workspace.kind !== "resolved")
      return err(unresolvedWorkspace(workspace));

    const requestedPostOnly = modes.postOnly ?? existing?.postOnly ?? false;
    const requestedAmbient =
      !requestedPostOnly && (modes.ambient ?? existing?.ambient ?? false);
    const requestedHistory =
      !requestedPostOnly && (modes.history ?? existing?.history ?? false);
    const becomesReachable =
      !requestedPostOnly && (!existing || existing.postOnly);
    /* UNIT_BOUNDARY_DESCRIPTION: a Restricted Agent is connected only to its owner's own DM with the app, in any mode: that is where its owner talks to it. It joins no channel or group DM, not even post-only, since every post of it outside that DM waits for its owner's approval anyway, and a binding would only put it where others reach it. */
    if (
      (await restrictedAgent(infra)) &&
      !(
        isSlackDirectMessageId(slackChannelId) &&
        (provenOwnerDirectMessage ||
          (await ownersOwnDirectMessage(
            infra.owner,
            slackChannelId,
            workspace.teamId,
          )))
      )
    )
      return err({
        type: isSlackDirectMessageId(slackChannelId)
          ? ("RestrictedAgentForeignDirectMessage" as const)
          : ("RestrictedAgentReach" as const),
      });

    const txResult = await deps.unitOfWork(async (tx) => {
      try {
        await deps.channelsTxRepo.upsertChannel(tx, id, {
          type: ChannelType.Slack,
          slackChannelId,
          ...(workspace.teamId ? { teamId: workspace.teamId } : {}),
          ...(requestedAmbient ? { ambient: true } : {}),
          ...(requestedHistory ? { history: true } : {}),
          ...(requestedPostOnly ? { postOnly: true } : {}),
          ...(customEmoji !== undefined ? { customEmoji } : {}),
        });
        /* UNIT_BOUNDARY_DESCRIPTION: only the owner's own assistant answers the DM
         * the press closed, so only its bind undoes that press; a picker choice of
         * another Agent binds as it always did and clears nothing. A lookup that
         * fails is not an assistant, which is what main's greeting does with the
         * same answer. */
        if (
          dmOptOut !== undefined &&
          workspace.teamId !== undefined &&
          (await deps.slackBinding?.isAssistant(id).catch(() => false)) === true
        )
          await deps.clearDmOptOut(tx, {
            teamId: workspace.teamId,
            ...dmOptOut,
          });
      } catch (e) {
        if (isSlackChannelUniqueViolation(e)) {
          return err({ type: "ChannelAlreadyBound" as const });
        }
        throw e;
      }
      const claimedDefault = becomesReachable
        ? await deps.channelsTxRepo.claimDefaultIfVacant(tx, id, slackChannelId)
        : false;
      const defaultTakenBy =
        requestedPostOnly && existing?.isDefault
          ? ((await deps.channelsTxRepo.handDefaultToFirstReachable?.(
              tx,
              slackChannelId,
            )) ?? null)
          : null;
      const channels = await deps.channelsTxRepo.listByAgent(tx, id);
      return ok({ channels, claimedDefault, defaultTakenBy });
    });

    if (!txResult.ok) return txResult;

    if (txResult.value.defaultTakenBy) {
      securityLog("info", "channel.default_changed", {
        category: "authz-list",
        actor: deps.actor ?? null,
        actorKind: "user",
        surface: "slack",
        agentId: txResult.value.defaultTakenBy,
        result: "success",
        detail: { slackChannelId, basis: "holder-turned-post-only" },
      });
    }

    if (txResult.value.claimedDefault) {
      securityLog("info", "channel.default_changed", {
        category: "authz-list",
        actor: deps.actor ?? null,
        actorKind: "user",
        surface: "slack",
        agentId: id,
        result: "success",
        detail: { slackChannelId, basis: "first-connect" },
      });
    }

    emit({
      type: EventType.SlackConnected,
      agentId: id,
      slackChannelId,
      ownerSub: infra.owner ?? deps.owner ?? null,
    });

    const wasAmbient = existing?.ambient === true;
    if (wasAmbient !== requestedAmbient) {
      securityLog("info", "channel.ambient_toggled", {
        category: "authz-list",
        actor: deps.actor ?? null,
        actorKind: "user",
        surface: "slack",
        agentId: id,
        result: "success",
        detail: { slackChannelId, ambient: requestedAmbient },
      });
    }

    const hadHistory = existing?.history === true;
    if (hadHistory !== requestedHistory) {
      securityLog("info", "channel.history_toggled", {
        category: "authz-list",
        actor: deps.actor ?? null,
        actorKind: "user",
        surface: "slack",
        agentId: id,
        result: "success",
        detail: { slackChannelId, history: requestedHistory },
      });
    }

    const wasPostOnly = existing?.postOnly === true;
    if (wasPostOnly !== requestedPostOnly) {
      securityLog("info", "channel.post_only_toggled", {
        category: "authz-list",
        actor: deps.actor ?? null,
        actorKind: "user",
        surface: "slack",
        agentId: id,
        result: "success",
        detail: { slackChannelId, postOnly: requestedPostOnly },
      });
    }
    if (existing && wasPostOnly !== requestedPostOnly && deps.slackBinding)
      void announceSlackModeChange(deps.slackBinding, deps.actor ?? null, {
        agentId: id,
        agentName: infra.name,
        slackChannelId,
        postOnly: requestedPostOnly,
        gaveUpDefault: requestedPostOnly && existing.isDefault,
        conversationDefault: await readConversationDefault(id, slackChannelId),
      });

    const boundChannels = txResult.value.channels;
    const [status, channelLabels, templateUpdate] = await Promise.all([
      safeStatus(id),
      slackChannelNotes([boundChannels]),
      templateUpdateFor(infra),
    ]);
    return ok(
      assembleAgent(
        infra,
        withSlackChannelNotes(boundChannels, channelLabels),
        status.failures,
        deps.agentIdleTimeoutMinutes,
        status.preparingWorkspace,
        templateUpdate,
        status.unsupportedKinds,
        status.workspaceFailures,
        (await deps.onboardingChecklists.readMany([id])).get(id),
      ),
    );
  };

  async function listOwned(): Promise<Agent[]> {
    const [infraAgents, channelMap] = await Promise.all([
      deps.repo.list(deps.owner),
      deps.listChannelsByOwner(),
    ]);

    const infraIds = new Set(infraAgents.map((a) => a.id));

    const [failuresMap, envMap, channelLabels, checklistMap] =
      await Promise.all([
        deps.contributionsProgress
          .statusMany([...infraIds])
          .catch(() => new Map<string, ContributionsStatus>()),
        deps.agentEnvRepo.listMany([...infraIds]),
        slackChannelNotes(infraAgents.map((a) => channelMap.get(a.id) ?? [])),
        deps.onboardingChecklists.readMany([...infraIds]),
      ]);

    const templateIds = [
      ...new Set(infraAgents.flatMap((a) => a.templateId ?? [])),
    ];
    const templateImages = new Map<string, string>();
    await Promise.all(
      templateIds.map(async (tid) => {
        const tmpl = await deps.readTemplateSpec(tid);
        if (tmpl) templateImages.set(tid, tmpl.spec.image);
      }),
    );

    return infraAgents.map((infra) => {
      const status = failuresMap.get(infra.id);
      const templateImage = infra.templateId
        ? templateImages.get(infra.templateId)
        : undefined;
      return assembleAgent(
        withUserEnv(infra, envMap.get(infra.id) ?? []),
        withSlackChannelNotes(channelMap.get(infra.id) ?? [], channelLabels),
        status?.failures ?? [],
        deps.agentIdleTimeoutMinutes,
        status?.preparingWorkspace ?? false,
        templateImage
          ? templateImageUpdate(
              infra.spec.image,
              templateImage,
              infra.imageUpdateRefused,
            )
          : undefined,
        status?.unsupportedKinds ?? [],
        status?.workspaceFailures ?? [],
        checklistMap.get(infra.id),
      );
    });
  }

  /* UNIT_BOUNDARY_DESCRIPTION: what the viewer is shown of their access to one Agent: the role they hold on it and every permission the one access decision allows them for a call that names it. Only a viewer allowed to read the Agent is shown it; an editor also reads who owns it and who else edits it, and an Agent reading itself reads no one's email, since whoever makes it act can use its key. */
  async function accessOf(
    infra: {
      id: string;
      owner?: string | undefined;
      restricted?: boolean | undefined;
    },
    sharing: { editors: string[]; actsAsOwner: boolean },
    parent: ParentFacts | null,
  ): Promise<AgentAccess | null> {
    const { editors } = sharing;
    const resource = agentResource(infra, sharing, parent);
    if (deps.viewer === null || resource === null) return null;
    const viewer = deps.viewer;
    if (!authorize(viewer, "agents:read", resource).allowed) return null;
    /* UNIT_BOUNDARY_DESCRIPTION: `agents:manage` about an Agent is decided on what holds it, so that is where the viewer's answer for it is read; every other permission is read on the Agent. The list then says what the server answers for a call that names this Agent. */
    const holder = holderOf(resource, parent);
    const permissions = ALL_PERMISSIONS.filter(
      (p) =>
        authorize(viewer, p, p === "agents:manage" ? holder : resource).allowed,
    );
    const roles = rolesOn(viewer.principal, resource);
    if (roles.includes("owner")) return { role: "owner", editors, permissions };
    if (roles.includes("editor"))
      return {
        role: "editor",
        ownerEmail: await deps
          .resolveUserEmail(resource.account.owner)
          .catch(() => null),
        editors,
        permissions,
      };
    return {
      role: roles.includes("agent") ? "agent" : "parentAgent",
      permissions,
    };
  }

  const parentFactsOf = parentFactsReader(deps);

  /* UNIT_BOUNDARY_DESCRIPTION: the parent a viewer is shown for an Agent: the one that counts for the access decision, in the Agent's own account, else none. */
  function shownParent(
    infra: { id: string; owner?: string | undefined },
    parent: ParentFacts | null,
  ): string | null {
    return (
      agentResource(infra, { editors: [], actsAsOwner: false }, parent)
        ?.parent ?? null
    );
  }

  /* UNIT_BOUNDARY_DESCRIPTION: who an Agent is shared with, as stored now: its Editor List, and whether it acts as its owner, which the access decision reads together. */
  async function sharingOf(
    id: string,
  ): Promise<{ editors: string[]; actsAsOwner: boolean }> {
    const [editors, acting] = await Promise.all([
      deps.editors.list(id),
      deps.actingAsOwner([id]),
    ]);
    return { editors, actsAsOwner: acting.has(id) };
  }

  async function withAccess(
    infra: InfraAgent,
  ): Promise<AgentWithAccess | null> {
    const parent = await parentFactsOf(infra);
    const access = await accessOf(infra, await sharingOf(infra.id), parent);
    return access === null
      ? null
      : {
          agent: await project(infra),
          access,
          parentId: shownParent(infra, parent),
        };
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the Agents of other accounts whose Editor List holds the viewer's verified email, and their sub-agents, each shown only when the access decision lets the viewer read it. */
  async function listShared(): Promise<AgentWithAccess[]> {
    if (editorEmail === null) return [];
    const edited = await deps.editors.agentIdsFor(editorEmail);
    const below = (
      await Promise.all(edited.map(deps.parents.subAgentsOf))
    ).flat();
    const shared = await Promise.all(
      [...new Set([...edited, ...below])].map(async (id) => {
        const infra = await deps.repo.get(id);
        if (!infra || infra.owner === deps.owner) return [];
        const listed = await withAccess(infra);
        return listed === null ? [] : [listed];
      }),
    );
    return shared.flat();
  }

  /* UNIT_BOUNDARY_DESCRIPTION: deleting an Agent deletes its sub-agents first, each through this same delete, so everything of theirs goes too. Only a sub-agent in the parent's own account is deleted: a row that names a parent in another account deletes nothing. A sub-agent that fails to go keeps its parent, so the delete can be asked again. */
  async function deleteSubAgentsOf(id: string): Promise<void> {
    const subAgents = await deps.parents.subAgentsOf(id);
    if (subAgents.length === 0) return;
    const parent = await deps.repo.get(id, deps.owner);
    if (!parent?.owner) return;
    for (const subAgentId of subAgents)
      if (await deps.repo.get(subAgentId, parent.owner))
        await service.delete(subAgentId);
  }

  const service: AgentsService = {
    list: listOwned,

    async listWithAccess(scope) {
      const owned = await listOwned();
      const ids = owned.map((a) => a.id);
      const [editors, parents, acting] = await Promise.all([
        deps.editors.listMany(ids),
        deps.parents.parentsOf(ids),
        deps.actingAsOwner(ids),
      ]);
      /* UNIT_BOUNDARY_DESCRIPTION: a sub-agent and its parent are in one account, so the parent of a listed Agent is in this same list, or it does not count. */
      const listed = new Set(ids);
      const mine = (
        await Promise.all(
          owned.map(async (agent) => {
            const infra = {
              id: agent.id,
              owner: deps.owner,
              restricted: agent.restricted,
            };
            const parentId = parents.get(agent.id);
            const parent =
              parentId !== undefined && listed.has(parentId)
                ? {
                    id: parentId,
                    owner: deps.owner,
                    editors: editors.get(parentId) ?? [],
                    actsAsOwner: acting.has(parentId),
                  }
                : null;
            const access = await accessOf(
              infra,
              {
                editors: editors.get(agent.id) ?? [],
                actsAsOwner: acting.has(agent.id),
              },
              parent,
            );
            return access === null
              ? []
              : [{ agent, access, parentId: shownParent(infra, parent) }];
          }),
        )
      ).flat();
      return match(scope)
        .with("mine", () => mine)
        .with("all", async () => [...mine, ...(await listShared())])
        .exhaustive();
    },

    async getWithAccess(id) {
      const infra = await deps.repo.get(id);
      if (!infra) return null;
      return withAccess(infra);
    },

    async accessToNewAgent(id) {
      const made = await deps.repo.get(id);
      const access = await accessOf(
        { id, owner: deps.owner, restricted: made?.restricted },
        { editors: [], actsAsOwner: false },
        null,
      );
      if (access === null)
        throw new Error(`the maker of agent ${id} may not read it`);
      return access;
    },

    async setEditors(id, emails) {
      if (!deps.owner || !(await ownsOrDeny(id, "set-editors")))
        return { ok: false, error: { type: "AgentNotFound" } };
      const ownerEmail = await deps.resolveUserEmail(deps.owner);
      if (namesOwner(emails, [ownerEmail, editorEmail]))
        return { ok: false, error: { type: "OwnEmail" } };
      /* UNIT_BOUNDARY_DESCRIPTION: an Agent that acts as its owner on this install keeps an empty Editor List: a list that names anyone is refused, read and written under the Agent's grant lock, where every grant that makes it act as its owner is checked against its editors. Taking every editor off is always allowed. */
      const change = await deps.grantLock(id, async () =>
        emails.length > 0 && (await deps.actingAsOwner([id])).has(id)
          ? null
          : deps.editors.replace(id, emails),
      );
      if (change === null) {
        securityLog("warn", "agent.editors_refused", {
          category: "authz-list",
          actor: deps.actor ?? null,
          actorKind: "user",
          agentId: id,
          decision: "deny",
          result: "failure",
          reason: "agent-acts-as-owner",
        });
        return { ok: false, error: { type: "ActsAsOwner" } };
      }
      securityLog("info", "agent.editors_set", {
        category: "authz-list",
        actor: deps.actor ?? null,
        actorKind: "user",
        agentId: id,
        result: "success",
        detail: {
          added: change.added,
          removed: change.removed,
          count: change.editors.length,
        },
      });
      const changed = [...change.added, ...change.removed];
      if (changed.length > 0)
        emit({
          type: EventType.AgentEditorsChanged,
          agentId: id,
          ownerSub: deps.owner,
          emails: changed,
        });
      return { ok: true, value: change.editors };
    },

    async removedEditors(id) {
      if (!deps.owner || !(await ownsOrDeny(id, "removed-editors")))
        return null;
      return deps.editors.listRemoved(id);
    },

    async leave(id) {
      if (editorEmail === null)
        return { ok: false, error: { type: "NotAnEditor" } };
      const infra = await deps.repo.get(id);
      if (!infra) return { ok: false, error: { type: "AgentNotFound" } };
      if (!(await deps.editors.remove(id, editorEmail)))
        return { ok: false, error: { type: "NotAnEditor" } };
      securityLog("info", "agent.editor_leave", {
        category: "authz-list",
        actor: deps.actor ?? null,
        actorKind: "user",
        agentId: id,
        result: "success",
      });
      emit({
        type: EventType.AgentEditorsChanged,
        agentId: id,
        ...(infra.owner ? { ownerSub: infra.owner } : {}),
        emails: [editorEmail],
      });
      return { ok: true, value: { name: infra.name } };
    },

    /**
     * UNIT_BOUNDARY_DESCRIPTION: read from the Agent resources' image pins,
     * since a hibernated agent has said no hello since it slept. The count
     * the old runtime path waits on; a key bound to some agents counts only
     * those.
     */
    async runtimeFleet(agentIds) {
      const infraAgents = (await deps.repo.list(deps.owner)).filter(
        (a) => !agentIds || agentIds.includes(a.id),
      );
      const templateIds = [
        ...new Set(infraAgents.flatMap((a) => a.templateId ?? [])),
      ];
      const templateImages = new Map<string, string>();
      await Promise.all(
        templateIds.map(async (tid) => {
          const tmpl = await deps.readTemplateSpec(tid);
          if (tmpl) templateImages.set(tid, tmpl.spec.image);
        }),
      );
      const outdated: RuntimeFleetAgent[] = [];
      let onCurrent = 0;
      for (const infra of infraAgents) {
        const templateImage = infra.templateId
          ? templateImages.get(infra.templateId)
          : undefined;
        const update = templateImage
          ? templateImageUpdate(infra.spec.image, templateImage)
          : undefined;
        if (!update) {
          onCurrent += 1;
          continue;
        }
        const hello = await deps.lastHelloAt?.(infra.id);
        outdated.push({
          agentId: infra.id,
          name: infra.name,
          image: update.fromImage,
          templateImage: update.toImage,
          lastHello: hello ? hello.toISOString() : null,
        });
      }
      return { onCurrent, outdated };
    },

    async get(id) {
      const infra = await deps.repo.get(id, deps.owner);
      if (!infra) return null;
      return project(infra);
    },

    isOwned(id) {
      return deps.repo.isOwnedBy(id, deps.owner ?? "");
    },

    backgroundWork: executeBackgroundWorkRead({
      getAgent: (id) => deps.repo.get(id, deps.owner),
      agentServiceStatus: deps.agentServiceStatus,
    }),

    async create(input: AgentCreateInput) {
      if (input.vm === false)
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            "this install runs every agent as a machine on a VM runner, so a container agent cannot be created; the field that asked for one is refused rather than ignored",
        });
      let spec: Record<string, unknown>;
      let templateId: string | undefined;
      let templateProviders: readonly string[] | undefined;
      const readNewDefault = (restricted?: { harness: string | null }) =>
        deps.newAgentDefault!(restricted).catch((err: unknown) => {
          getLogger().warn(
            { err },
            "agent create: the default for new agents could not be read; the create goes on without it",
          );
          return null;
        });
      const startsInHouse = input.restricted === true;
      /* UNIT_BOUNDARY_DESCRIPTION: a kit that names its model or its providers and an Environment decide their own default, so the default for new agents stays out of them. A create marked restricted starts on the default a Restricted Agent can run, read further down once its harness is known. */
      let newDefault =
        deps.newAgentDefault &&
        !startsInHouse &&
        input.starterKitDefaultModel === undefined &&
        input.starterKitProviders === undefined &&
        input.environmentOf === undefined
          ? await readNewDefault()
          : null;
      const requestedTemplate =
        input.templateId ??
        (input.image === undefined ? DEFAULT_TEMPLATE_ID : undefined);
      if (requestedTemplate) {
        const tmpl = await deps.readTemplateSpec(requestedTemplate);
        if (!tmpl) {
          throw new TRPCError(
            input.templateId === undefined
              ? {
                  code: "BAD_REQUEST",
                  message:
                    "this install has no default template; name a templateId or an image",
                }
              : {
                  code: "NOT_FOUND",
                  message: `template "${requestedTemplate}" not found`,
                },
          );
        }
        spec = assembleSpecFromTemplate(
          input.name,
          tmpl.spec,
          {
            description: input.description,
            storage: input.storage,
          },
          deps.agentDefaultLimits,
        );
        if (input.harness !== undefined) spec.harness = input.harness;
        if (Object.hasOwn(RETIRED_TEMPLATE_HARNESS, requestedTemplate))
          spec.harness ??= RETIRED_TEMPLATE_HARNESS[requestedTemplate];
        if (startsInHouse && deps.newAgentDefault) {
          if (spec.harness !== undefined)
            restrictedHarness(spec, input.harness);
          newDefault = await readNewDefault({
            harness: typeof spec.harness === "string" ? spec.harness : null,
          });
        }
        if (requestedTemplate === DEFAULT_TEMPLATE_ID)
          spec.harness ??= await defaultTemplateHarness(
            input.noDefaultProvider ? undefined : input.providerConnectionId,
            newDefault?.harness,
          );
        templateId = requestedTemplate;
        templateProviders = tmpl.spec.providers;
      } else {
        spec = assembleSpecFromImage(
          input.name,
          {
            image: input.image,
            description: input.description,
            storage: input.storage,
          },
          deps.agentDefaultLimits,
        );
      }
      await deps.storageGate?.assertCanCreateVm();
      const templateEnv = seedTelemetryIdentity(
        (spec.env as EnvVar[] | undefined) ?? [],
        input.name,
        deps.telemetry === true,
      );
      delete spec.env;
      if (input.secretRef !== undefined) spec.secretRef = input.secretRef;
      if (input.avatar !== undefined) spec.avatar = input.avatar;
      if (input.hibernationTimeoutMin !== undefined)
        spec.hibernationTimeout = minutesToDuration(
          input.hibernationTimeoutMin,
        );
      if (input.environmentOf !== undefined) {
        spec.environmentOf = input.environmentOf;
        delete spec.harness;
      }
      if (input.linkFrom !== undefined) spec.linkFrom = input.linkFrom;
      if (input.requireConnectionAddress !== false)
        spec.requireConnectionAddress = true;
      /* UNIT_BOUNDARY_DESCRIPTION: sub-agents are one level deep, so nothing a sub-agent launches gets a machine: an Environment it would create is refused here, the one place every launch passes, as the table of parents refuses a second level of its own. */
      const launchedBy = input.linkFrom;
      if (
        launchedBy !== undefined &&
        (await deps.parents.parentOf(launchedBy)) !== null
      )
        throw new TRPCError({
          code: "FORBIDDEN",
          message:
            "A sub-agent has no sub-agents and makes no App: sub-agents are one level deep.",
        });
      /* UNIT_BOUNDARY_DESCRIPTION: a child launched by an agent with web search control has its own gateway, so it carries the control too; without it, a sub-agent or an Environment would search where its launcher may not. The parent of a sub-agent counts as its launcher for this and for the scopes of its grants below, so what the owner restricted on the parent holds on the sub-agent. */
      const launcher = input.parentAgentId;
      const launcherAgent =
        launcher !== undefined ? await deps.repo.get(launcher) : null;
      if (launcherAgent?.spec.webSearchControl === true)
        spec.webSearchControl = true;
      /* UNIT_BOUNDARY_DESCRIPTION: a sub-agent or an App of a Restricted Agent is restricted too, so every limit that reads the mark holds on it and it is never a way around one. The mark is inherited from the parent, not chosen: no caller can make the child unrestricted, and no feature of the caller decides it. */
      /* UNIT_BOUNDARY_DESCRIPTION: only a top-level create chooses the mark. A parent holds the `parentAgent` role on its child and drives its work, so a Restricted Agent under a parent that is not one would be read by an Agent with an open network. */
      if (
        input.restricted === true &&
        launcherAgent !== null &&
        launcherAgent.restricted !== true
      )
        throw new TRPCError({
          code: "BAD_REQUEST",
          message:
            "A sub-agent or an App is restricted only when its parent is: an agent that is not restricted would read what it holds. Make the restricted agent on its own.",
        });
      const restricted =
        input.restricted === true || launcherAgent?.restricted === true;
      /* UNIT_BOUNDARY_DESCRIPTION: a Restricted Agent's gateway sends the body of every model call to the egress check, which refuses a call on a model that is not in-house; web search control is the switch that makes the gateway send them. A create marked restricted takes its provider and model from the default a Restricted Agent can run, never from the harness's provider order, which holds outside providers, and a model the create names is not used. A restricted child keeps the provider and model its parent gives it. */
      if (restricted) spec.webSearchControl = true;
      if (restricted) restrictedHarness(spec, input.harness);

      const providerConnectionId = input.providerConnectionId;
      /* UNIT_BOUNDARY_DESCRIPTION: a create that names its provider, or the model it starts on, chose for itself, so the default for new agents decides only where it names that same provider and the create names no model; a sub-agent's inherited provider is the platform's choice, not its caller's, and keeps the rule it had. */
      const defaultConnection = newDefault?.connectionId ?? null;
      const startsOnDefault =
        newDefault !== null &&
        newDefault !== undefined &&
        defaultConnection !== null &&
        newDefault.harness === spec.harness &&
        (providerConnectionId === undefined ||
          input.noDefaultProvider === true ||
          providerConnectionId === defaultConnection) &&
        (startsInHouse || input.model === undefined) &&
        input.settings === undefined
          ? { ...newDefault, connectionId: defaultConnection }
          : null;
      const ordered =
        providerConnectionId === undefined &&
        templateId !== undefined &&
        !input.noDefaultProvider &&
        !startsInHouse
          ? ((await deps.grantProvisioner?.defaultProviders(
              input.connectionIds ?? [],
              {
                ...(typeof spec.harness === "string" && {
                  harness: spec.harness,
                }),
                ...(templateProviders && { providers: templateProviders }),
                ...(input.starterKitProviders && {
                  preferred: input.starterKitProviders,
                }),
              },
            )) ?? null)
          : null;
      const namesProvider =
        startsInHouse &&
        ((
          await deps.grantProvisioner?.providerHarnesses(
            input.connectionIds ?? [],
          )
        )?.size ?? 0) > 0;
      const orderedProviders = !startsInHouse
        ? (ordered?.ids ?? [])
        : startsOnDefault &&
            providerConnectionId === undefined &&
            !input.noDefaultProvider &&
            !namesProvider
          ? [startsOnDefault.connectionId]
          : [];
      /* UNIT_BOUNDARY_DESCRIPTION: one provider either way (#5578): the default's in place of the first in harness order, so the chat default exists before the first hello and the onboarding turn has a model. */
      const defaultProviders =
        orderedProviders.length > 0 && startsOnDefault
          ? [startsOnDefault.connectionId]
          : orderedProviders;
      const grantSel = {
        connectionIds: Array.from(
          new Set([
            ...(input.connectionIds ?? []),
            ...(providerConnectionId ? [providerConnectionId] : []),
            ...defaultProviders,
          ]),
        ),
        providerConnectionId,
      };
      if (input.providerConnectionId && !deps.grantProvisioner) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "provider validation is unavailable",
        });
      }
      /* UNIT_BOUNDARY_DESCRIPTION: a new Agent's first grants are written before the Agent, with every check of a grant set and the credential of each one that names its own: one with a scope, whether its launcher holds the Connection with it or the create names it, and every grant of a GitHub sign-in or installation. The Agent's first record then holds every grant and its credential, in its spec and in the grant rows the Postgres store reads, so the gateway is built once and never mounts a Connection's own, wider credential. A launcher's scope wins over one the create names, so a child never gets more than its launcher. */
      const scopes = new Map<string, GrantScope>();
      const asOwner = new Set<string>(
        input.platformAsOwner && launcher === undefined
          ? grantSel.connectionIds
          : [],
      );
      if (deps.grantProvisioner && grantSel.connectionIds.length > 0) {
        const granted = new Set(grantSel.connectionIds);
        for (const [id, scope] of Object.entries(input.connectionScopes ?? {}))
          if (granted.has(id)) scopes.set(id, scope);
        if (launcher !== undefined) {
          const inherited = await deps.grantProvisioner.inherited(
            launcher,
            grantSel.connectionIds,
          );
          for (const [id, scope] of inherited) scopes.set(id, scope);
        }
      }
      /* UNIT_BOUNDARY_DESCRIPTION: every Agent with a harness holds its owner's platform Connection as itself: a key of its own, which holds what an Agent may do on itself and its sub-agents. A create that names the Connection gets the same, unless the platform's provisioning of the assistant's Agent says otherwise; a create with a launcher never does, so owner access never passes to a child. A sub-agent holds it only when its parent does: its create names it then, and gets none by default. An Environment has no harness to call the platform with. The key can only be issued once the Agent exists, so this grant too is written after the create. */
      const platform =
        deps.grantProvisioner && input.environmentOf === undefined
          ? await deps.grantProvisioner.platformConnection()
          : null;
      let platformDefaulted = false;
      if (
        platform !== null &&
        !asOwner.has(platform) &&
        !scopes.has(platform)
      ) {
        if (grantSel.connectionIds.includes(platform)) {
          scopes.set(platform, platformOwnScope());
        } else if (input.parentAgentId === undefined) {
          grantSel.connectionIds.push(platform);
          scopes.set(platform, platformOwnScope());
          platformDefaulted = true;
        }
      }
      let resolvedGrants: string[] = [];
      if (deps.grantProvisioner && grantSel.connectionIds.length > 0) {
        resolvedGrants = (
          await deps.grantProvisioner.resolveSpecGrants(grantSel)
        ).grantedConnectionIds;
      }
      const startHarness =
        typeof spec.harness === "string" ? spec.harness : null;
      const startPair = await chatDefaultAtCreate(
        startsInHouse ? { ...input, model: undefined } : input,
        startHarness,
        startsOnDefault === null ? providerConnectionId : undefined,
        grantSel.connectionIds,
        templateId !== undefined,
        restricted,
      );

      if (deps.owner === undefined) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "creating an agent requires an owner",
        });
      }
      const owner = deps.owner;
      await assertOwnSecretRef(input.secretRef, owner);
      /* UNIT_BOUNDARY_DESCRIPTION: the id a caller names is its own — a platform resume of an Agent an earlier attempt already wrote — so that Agent's own name is not evidence the name is taken. */
      await assertNameFree(input.name, owner, input.id);
      const agentId = input.id ?? generateK8sName("agent");

      let grantedFirst = false;
      if (deps.grantProvisioner && resolvedGrants.length > 0) {
        const grant = (connectionIds: string[]) =>
          deps.grantProvisioner!.grantBeforeCreate(agentId, {
            connectionIds,
            ...(scopes.size > 0 ? { scopes } : {}),
            ...(asOwner.size > 0 ? { asOwner } : {}),
            ...(restricted ? { restricted: true } : {}),
          });
        let first: Awaited<ReturnType<typeof grant>> | null;
        try {
          first = await grant(grantSel.connectionIds);
        } catch (err) {
          /* UNIT_BOUNDARY_DESCRIPTION: the platform Connection an Agent gets without asking must not cost the create: when the set fails with it, the Agent is made with the Connections the create named alone, and a failure of those is the create's own. */
          if (!platformDefaulted) throw err;
          getLogger().warn(
            { err, agentId },
            "agents: a new agent did not get the platform connection as itself",
          );
          grantSel.connectionIds = grantSel.connectionIds.filter(
            (id) => id !== platform,
          );
          platformDefaulted = false;
          first =
            grantSel.connectionIds.length > 0
              ? await grant(grantSel.connectionIds)
              : null;
        }
        grantedFirst = true;
        if (first && first.grantedConnectionIds.length > 0)
          spec.grantedConnectionIds = first.grantedConnectionIds;
        if (first && first.derivedCredentials.length > 0)
          spec.derivedCredentials = first.derivedCredentials;
      }
      const releaseIssued = async () => {
        if (grantedFirst)
          await deps.grantProvisioner
            ?.ungrantBeforeCreate(agentId)
            .catch((err: unknown) =>
              getLogger().warn(
                { err, agentId },
                "agents: the grants of an agent that was never written were not taken back",
              ),
            );
      };

      if (input.registryCredential) {
        try {
          await deps.registrySecretPort.create(
            agentId,
            owner,
            input.registryCredential,
          );
        } catch (err) {
          await releaseIssued();
          throw err;
        }
        spec.imagePullSecretRef = deps.registrySecretPort.secretName(agentId);
      }
      if (input.environmentOf === undefined)
        await deps.agentAccess
          ?.issue(agentId, owner)
          .catch((err: unknown) =>
            getLogger().warn(
              { err, agentId },
              "agents: a new agent's Environments access was not issued before it was written; it is issued once it exists",
            ),
          );

      const createAnnotations: Record<string, string> = {};
      if (input.kind) createAnnotations[ANN_AGENT_KIND] = input.kind;
      if (restricted) createAnnotations[ANN_RESTRICTED] = "true";
      if (input.starterKit)
        createAnnotations[ANN_STARTER_KIT] = input.starterKit;
      if (input.starterKitDefaultModel)
        createAnnotations[ANN_STARTER_KIT_DEFAULT_MODEL] =
          input.starterKitDefaultModel;
      if (input.starterKitSeed)
        createAnnotations[ANN_STARTER_KIT_SEED] = JSON.stringify(
          input.starterKitSeed,
        );

      let infra: InfraAgent;
      try {
        infra = await deps.repo.create(
          spec,
          owner,
          agentId,
          templateId,
          Object.keys(createAnnotations).length ? createAnnotations : undefined,
        );
      } catch (e) {
        /* UNIT_BOUNDARY_DESCRIPTION: a create the platform resumes — the same id asked for again after an earlier attempt wrote the row and then failed on its bookkeeping — finishes that Agent from here rather than failing on the row it already has. Only a caller that names the id reaches this, and no API caller can: the id is the platform's own. The steps below are written to run again. */
        const resumed = input.id
          ? await deps.repo.get(agentId, owner).catch(() => null)
          : null;
        if (resumed === null) {
          await releaseIssued();
          if (input.registryCredential) {
            try {
              await deps.registrySecretPort.delete(agentId);
            } catch (cleanupErr) {
              securityLog("error", "agent.create.pull_secret_orphaned", {
                category: "resource",
                actor: deps.actor ?? null,
                actorKind: "user",
                result: "failure",
                reason:
                  cleanupErr instanceof Error ? cleanupErr.message : "unknown",
              });
            }
          }
          throw e;
        }
        infra = resumed;
      }

      const userEnv = dropProtectedEnvs([...templateEnv, ...(input.env ?? [])]);
      if (userEnv.length > 0)
        await deps.agentEnvRepo.replace(infra.id, userEnv);

      if (deps.presetSeeder) {
        await deps.presetSeeder.seed(
          infra.id,
          restricted ? "none" : (input.egressPreset ?? "trusted"),
          owner,
        );
      }
      const createdAt = new Date();
      await deps.runtimeMutator.bump(infra.id, [
        ...(input.gitRepo
          ? [
              workspaceSeedEvent(
                "workspace-seed",
                infra.id,
                input.gitRepo,
                createdAt,
              ),
            ]
          : []),
        ...(seedsAgentInstructions(input)
          ? [
              agentInstructionsEvent(
                infra.id,
                input.instructions ?? AGENT_INSTRUCTIONS_TEMPLATE,
                createdAt,
              ),
            ]
          : []),
      ]);

      if (deps.grantProvisioner && grantSel.connectionIds.length > 0) {
        const apply = (connectionIds: string[]) =>
          deps.grantProvisioner!.applyAfterCreate(infra.id, {
            ...grantSel,
            connectionIds,
            ...(scopes.size > 0 ? { scopes } : {}),
            ...(asOwner.size > 0 ? { asOwner } : {}),
          });
        try {
          await apply(grantSel.connectionIds);
        } catch (err) {
          /* UNIT_BOUNDARY_DESCRIPTION: the platform Connection an Agent gets without asking must not cost the create: when the set fails with it, the Connections the create named are applied without it, and a failure of those is the create's own. */
          if (!platformDefaulted) throw err;
          getLogger().warn(
            { err, agentId: infra.id },
            "agents: a new agent did not get the platform connection as itself",
          );
          const named = grantSel.connectionIds.filter((id) => id !== platform);
          if (named.length > 0) await apply(named);
        }
      }

      let startModel: string | null = startsOnDefault?.model ?? null;
      if (startPair) {
        startModel = await deps
          .startPair!.save(infra.id, startPair)
          .then(() => startPair.model)
          .catch((err: unknown) => {
            getLogger().warn(
              {
                agentId: infra.id,
                reason: err instanceof Error ? err.message : String(err),
              },
              "agent create: the chat default the create named was not saved; its first hello converts the default instead",
            );
            return null;
          });
      }

      if (startsOnDefault) {
        const missed = await startsOnDefault
          .bind(infra.id)
          .catch((err: unknown) =>
            err instanceof Error ? err.message : String(err),
          );
        if (missed) startModel = null;
        if (missed)
          getLogger().warn(
            { agentId: infra.id, reason: missed },
            "agent create: the new agent does not start on the default for new agents; its first hello converts the default instead",
          );
      }

      const agent = assembleAgent(
        withUserEnv(infra, userEnv),
        [],
        [],
        deps.agentIdleTimeoutMinutes,
        false,
        undefined,
        [],
        [],
      );
      if (defaultProviders[0] !== undefined)
        agent.defaultProvider = {
          connectionId: defaultProviders[0],
          source: startsOnDefault
            ? startsOnDefault.name === null
              ? "default"
              : "profile"
            : (ordered?.source ?? "harness"),
          profile:
            startsOnDefault && startsOnDefault.model !== null
              ? {
                  name: startsOnDefault.name,
                  model: startsOnDefault.model,
                  harness: startsOnDefault.harness,
                }
              : null,
        };
      if (
        deps.grantProvisioner &&
        templateId !== undefined &&
        !input.noDefaultProvider &&
        spec.environmentOf === undefined
      )
        agent.startsOn = await startsOnOf(
          startHarness,
          startModel,
          grantSel.connectionIds,
          new Set([
            ...(input.connectionIds ?? []),
            ...(providerConnectionId ? [providerConnectionId] : []),
          ]),
          agent.defaultProvider,
        );
      securityLog("info", "agent.create", {
        category: "resource",
        actor: deps.actor ?? null,
        actorKind: "user",
        agentId: agent.id,
        result: "success",
        detail: {
          ...(templateId ? { templateId } : {}),
          egressPreset: input.egressPreset ?? "trusted",
          secretRefSet: input.secretRef !== undefined,
          registryCredentialSet: input.registryCredential !== undefined,
          envKeys: (input.env ?? []).map((e) => e.name),
        },
      });
      emit({
        type: EventType.AgentCreated,
        agentId: agent.id,
        ownerSub: owner,
        character: avatarCharacter(agent.spec.avatar, owner, agent.name),
      });
      return agent;
    },

    async createSubAgent(input) {
      const owner = deps.owner;
      const provisioner = deps.grantProvisioner;
      const copyToolApproval = deps.copyToolApproval;
      if (
        owner === undefined ||
        provisioner === undefined ||
        copyToolApproval === undefined
      )
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message:
            "making a sub-agent requires an owner, its connections and its parent's tool approval",
        });
      /* UNIT_BOUNDARY_DESCRIPTION: the parent is read as an Agent of this request's account and no other, so a sub-agent and its parent are always in one account. */
      const parent = await deps.repo.get(input.parentId, owner);
      if (!parent) return err({ type: "ParentNotFound" });
      if (parent.spec.environmentOf !== undefined)
        return err({ type: "ParentHoldsNone", why: "environment" });
      /* UNIT_BOUNDARY_DESCRIPTION: one level: a sub-agent holds none, nor does any Agent another Agent launched, whose machine link comes from that Agent. The table refuses a second level by itself; this check only answers sooner and in plain words. */
      if (
        parent.spec.linkFrom !== undefined ||
        (await deps.parents.parentOf(parent.id)) !== null
      )
        return err({ type: "ParentHoldsNone", why: "subAgent" });
      await assertNameFree(input.name, owner);

      /* UNIT_BOUNDARY_DESCRIPTION: a sub-agent runs on its parent's template, and on the harness its maker names, else its parent's. */
      const harness =
        input.harness ??
        harnessFamilySchema.safeParse(parent.spec.harness).data;
      /* UNIT_BOUNDARY_DESCRIPTION: its one model provider is one its parent holds. A parent that holds none makes sub-agents that hold none; a harness or a model that none of the parent's providers runs is refused, never met from the owner's other providers. */
      const held = await provisioner.heldBy(parent.id);
      const provider = providerForSubAgent(
        held.providers,
        harness,
        input.model,
      );
      if (provider === null && held.providers.length > 0)
        return err({ type: "NoProvider", harness });
      const platform = await provisioner.platformConnection();

      /* UNIT_BOUNDARY_DESCRIPTION: the parent is recorded before the sub-agent exists, with the limit counted in the same write, so no sub-agent is ever an Agent without its parent, not for a moment. */
      const id = generateK8sName("agent");
      const recorded = await deps.parents.record(
        id,
        parent.id,
        deps.subAgentsMax,
      );
      if (recorded === "nested")
        return err({ type: "ParentHoldsNone", why: "subAgent" });
      if (recorded === "tooMany")
        return err({ type: "TooMany", limit: deps.subAgentsMax });
      /* UNIT_BOUNDARY_DESCRIPTION: the parent may have been deleted since it was read, and its rows forgotten before this one was written. A row that names a parent that is gone is forgotten again, and nothing is made. */
      if (!(await deps.repo.get(parent.id, owner))) {
        await deps.parents.forget(id);
        return err({ type: "ParentNotFound" });
      }

      /* UNIT_BOUNDARY_DESCRIPTION: everything a new sub-agent starts with is written here and nowhere else: what its maker chose (name, description, avatar, harness, model), its parent's template, one provider and the platform's Connection, each only because its parent holds it, no default provider of the owner's, and no network rule. Nothing of the owner's create input reaches this. */
      let agent: Agent;
      try {
        agent = await service.create({
          id,
          name: input.name,
          ...(input.description !== undefined && {
            description: input.description,
          }),
          ...(input.avatar !== undefined && { avatar: input.avatar }),
          ...(parent.templateId !== undefined && {
            templateId: parent.templateId,
          }),
          ...(harness !== undefined && { harness }),
          ...(input.model !== undefined && { model: input.model }),
          ...(provider !== null && { providerConnectionId: provider }),
          connectionIds: [
            ...(provider !== null ? [provider] : []),
            ...(platform !== null && held.connectionIds.includes(platform)
              ? [platform]
              : []),
          ],
          noDefaultProvider: true,
          egressPreset: "none",
          parentAgentId: parent.id,
        });
      } catch (e) {
        /* UNIT_BOUNDARY_DESCRIPTION: a create that left no Agent leaves no parent record either. One that failed after the Agent was written keeps its record: the Agent stays a sub-agent its parent or its owner deletes, never an Agent of the account. */
        const left = await deps.repo.getLive(id, owner).catch(() => undefined);
        if (left === null) await deps.parents.forget(id);
        throw e;
      }
      /* UNIT_BOUNDARY_DESCRIPTION: the record must still name the parent, and the parent must still be there, now that the Agent exists. A parent deleted from here on deletes this sub-agent with it. If either went meanwhile, the new Agent would be an Agent of the account that an Agent made, so it is deleted and the create fails. */
      if (
        (await deps.parents.parentOf(id)) !== parent.id ||
        !(await deps.repo.get(parent.id, owner))
      ) {
        await service.delete(id);
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "the sub-agent lost its parent while it was made",
        });
      }
      /* UNIT_BOUNDARY_DESCRIPTION: the sub-agent's model asks before the tools its parent's asks before. Without that copy the new Agent would ask less than its parent, so a copy that fails deletes it and fails the create. */
      try {
        await copyToolApproval(parent.id, id);
      } catch (e) {
        await service.delete(id);
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message:
            "the parent's tool approval could not be copied to the sub-agent",
          cause: e,
        });
      }
      securityLog("info", "agent.sub_agent.create", {
        category: "resource",
        actor: deps.actor ?? null,
        actorKind: "user",
        agentId: id,
        result: "success",
        detail: { parentAgentId: parent.id },
      });
      return ok(agent);
    },

    async createEnvironment(input) {
      const owner = deps.owner;
      const provisioner = deps.grantProvisioner;
      if (owner === undefined || provisioner === undefined)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "making an App requires an owner and its connections",
        });
      /* UNIT_BOUNDARY_DESCRIPTION: an Environment is a sub-agent: its parent is read as an Agent of this request's account, and an Environment, a sub-agent or an Agent another Agent launched holds none. */
      const parent = await deps.repo.get(input.parentId, owner);
      if (!parent) return err({ type: "ParentNotFound" });
      if (parent.spec.environmentOf !== undefined)
        return err({ type: "ParentHoldsNone", why: "environment" });
      if (
        parent.spec.linkFrom !== undefined ||
        (await deps.parents.parentOf(parent.id)) !== null
      )
        return err({ type: "ParentHoldsNone", why: "subAgent" });
      await assertNameFree(input.name, owner);
      /* UNIT_BOUNDARY_DESCRIPTION: a Connection the parent does not hold is refused before anything is made; the grant check refuses it again where the grant is written. */
      const held = new Set((await provisioner.heldBy(parent.id)).connectionIds);
      const missing = input.connectionIds.find((id) => !held.has(id));
      if (missing !== undefined)
        return err({ type: "NotHeld", connectionId: missing });

      /* UNIT_BOUNDARY_DESCRIPTION: the parent is recorded before the Environment exists, with the one limit of sub-agents counted in the same write, so its grants are written within the parent's holdings and no Environment is ever an Agent without its parent. */
      const id = generateK8sName("agent");
      const recorded = await deps.parents.record(
        id,
        parent.id,
        deps.subAgentsMax,
      );
      if (recorded === "nested")
        return err({ type: "ParentHoldsNone", why: "subAgent" });
      if (recorded === "tooMany")
        return err({ type: "TooMany", limit: deps.subAgentsMax });
      if (!(await deps.repo.get(parent.id, owner))) {
        await deps.parents.forget(id);
        return err({ type: "ParentNotFound" });
      }

      /* UNIT_BOUNDARY_DESCRIPTION: everything a new Environment starts with is written here: its name and description, its machine with no harness, which only its parent may open a link into, its idle window and storage, the Connections named, and no default provider, no platform Connection and no network rule. */
      let agent: Agent;
      try {
        agent = await service.create({
          id,
          name: input.name,
          description: input.description,
          environmentOf: parent.id,
          linkFrom: parent.id,
          requireConnectionAddress: true,
          hibernationTimeoutMin: input.hibernationTimeoutMin,
          ...(input.storage !== undefined && { storage: input.storage }),
          ...(input.connectionIds.length > 0 && {
            connectionIds: [...input.connectionIds],
          }),
          noDefaultProvider: true,
          egressPreset: "none",
          parentAgentId: parent.id,
        });
      } catch (e) {
        const left = await deps.repo.getLive(id, owner).catch(() => undefined);
        if (left === null) await deps.parents.forget(id);
        throw e;
      }
      if (
        (await deps.parents.parentOf(id)) !== parent.id ||
        !(await deps.repo.get(parent.id, owner))
      ) {
        await service.delete(id);
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "the App lost its parent while it was made",
        });
      }
      securityLog("info", "agent.environment.create", {
        category: "resource",
        actor: deps.actor ?? null,
        actorKind: "user",
        agentId: id,
        result: "success",
        detail: { parentAgentId: parent.id },
      });
      return ok(agent);
    },

    async update(input: AgentUpdateInput) {
      let renamed = false;
      let keptAvatar: string | undefined;
      if (input.secretRef || input.name !== undefined) {
        const current = await deps.repo.get(input.id, deps.owner);
        if (!current) return null;
        await assertOwnSecretRef(input.secretRef, current.owner, input.id);
        if (input.name !== undefined && input.name !== current.name) {
          renamed = true;
          await assertNameFree(input.name, current.owner, input.id);
          if (
            input.avatar === undefined &&
            !isAvatarCharacter(current.spec.avatar)
          )
            keptAvatar = avatarCharacter(
              undefined,
              current.owner ?? "",
              current.name,
            );
        }
      }
      if (input.webSearchControl !== undefined)
        await deps.refuseUndecidable(input.id, "Web search control");
      if (input.webSearchControl === false)
        await refuseWhileParentSearchesUnderControl(input.id);
      const patch: Record<string, unknown> = {};
      if (input.name !== undefined) patch.name = input.name;
      if (input.description !== undefined)
        patch.description = input.description;
      const avatar = input.avatar === undefined ? keptAvatar : input.avatar;
      if (avatar !== undefined) patch.avatar = avatar;
      if (input.secretRef !== undefined) patch.secretRef = input.secretRef;
      if (input.hibernationTimeoutMin !== undefined)
        patch.hibernationTimeout =
          input.hibernationTimeoutMin === null
            ? null
            : minutesToDuration(input.hibernationTimeoutMin);
      if (input.requireConnectionAddress !== undefined)
        patch.requireConnectionAddress = input.requireConnectionAddress || null;
      if (input.whisper === true) {
        const current = await deps.repo.get(input.id, deps.owner);
        if (!current) return null;
        if (await restrictedAgent(current))
          throw new TRPCError({
            code: "FORBIDDEN",
            message:
              "A restricted agent takes no whispers: a whisper lets anyone in a conversation drive it",
          });
      }
      if (input.whisper !== undefined)
        patch.whispersOff = input.whisper ? null : true;
      if (input.webSearchControl !== undefined)
        patch.webSearchControl = input.webSearchControl || null;
      const infra =
        Object.keys(patch).length > 0
          ? await deps.repo.updateSpec(input.id, deps.owner, patch)
          : await deps.repo.get(input.id, deps.owner);
      if (!infra) return null;

      let runtimeStateChanged = input.webSearchControl !== undefined;
      let env = input.env;
      if (env !== undefined) {
        env = dropProtectedEnvs(env);
        if (input.name !== undefined)
          env = renamedTelemetryIdentity(env, input.name) ?? env;
        await deps.agentEnvRepo.replace(input.id, env);
        runtimeStateChanged = true;
      } else if (input.name !== undefined) {
        const refreshed = renamedTelemetryIdentity(
          await deps.agentEnvRepo.list(input.id),
          input.name,
        );
        if (refreshed) await deps.agentEnvRepo.replace(input.id, refreshed);
        runtimeStateChanged ||= refreshed !== null || renamed;
      }
      if (runtimeStateChanged) {
        await deps.runtimeMutator.bump(input.id, []);
        await deps.runtimeMutator.enqueueAfterCommit(input.id);
      }
      /* UNIT_BOUNDARY_DESCRIPTION: a sub-agent's gateway sends what the egress check reads only when its own setting is on, so turning the control on for a parent turns it on for each sub-agent too. Turning it off leaves them on, where only the owner turns each off. A sub-agent this misses is not let through: the check holds it to its parent's setting and refuses a model call its gateway did not send whole, and the error is the owner's to see. */
      if (input.webSearchControl === true)
        for (const subAgent of await deps.parents.subAgentsOf(input.id)) {
          const held = await deps.repo.updateSpec(subAgent, deps.owner, {
            webSearchControl: true,
          });
          if (!held) continue;
          await deps.runtimeMutator.bump(subAgent, []);
          await deps.runtimeMutator.enqueueAfterCommit(subAgent);
        }

      if (
        input.env !== undefined ||
        input.secretRef !== undefined ||
        input.requireConnectionAddress !== undefined ||
        input.whisper !== undefined ||
        input.webSearchControl !== undefined
      ) {
        securityLog("info", "agent.update", {
          category: "resource",
          actor: deps.actor ?? null,
          actorKind: "user",
          agentId: input.id,
          result: "success",
          detail: {
            secretRefChanged: input.secretRef !== undefined,
            ...(input.whisper !== undefined ? { whisper: input.whisper } : {}),
            ...(input.webSearchControl !== undefined
              ? { webSearchControl: input.webSearchControl }
              : {}),
            ...(input.requireConnectionAddress !== undefined
              ? { requireConnectionAddress: input.requireConnectionAddress }
              : {}),
            ...(env !== undefined ? { envKeys: env.map((e) => e.name) } : {}),
          },
        });
      }

      emit({
        type: EventType.AgentUpdated,
        agentId: input.id,
        ...(deps.owner ? { ownerSub: deps.owner } : {}),
      });
      return project(infra);
    },

    async delete(id) {
      await deleteSubAgentsOf(id);
      const deleted = await deps.repo.delete(id, deps.owner);
      if (!deleted) return;
      for (const hook of deps.cleanupHooks) {
        try {
          await hook(id);
        } catch (err) {
          securityLog("warn", "agent.delete.cleanup_failed", {
            category: "resource",
            actor: deps.actor ?? null,
            actorKind: "user",
            agentId: id,
            result: "failure",
            reason: err instanceof Error ? err.message : "unknown",
          });
        }
      }
      securityLog("info", "agent.delete", {
        category: "resource",
        actor: deps.actor ?? null,
        actorKind: "user",
        agentId: id,
        result: "success",
      });
      emit({
        type: EventType.AgentDeleted,
        agentId: id,
        ...(deps.owner ? { ownerSub: deps.owner } : {}),
      });
    },

    async restart(id) {
      const restarted = await deps.repo.restart(id, deps.owner);
      if (restarted) {
        securityLog("info", "agent.restart", {
          category: "privileged",
          actor: deps.actor ?? null,
          actorKind: "user",
          agentId: id,
          result: "success",
        });
        emit({ type: EventType.AgentRestarted, agentId: id });
      }
      return restarted;
    },

    async wake(id) {
      if (!(await ownsOrDeny(id, "agent.wake")))
        return err({ type: "AgentNotFound" });
      const woke = await deps.repo.wake(id);
      if (!woke.ok) return err(woke.error);
      const infra = woke.value;
      securityLog("info", "agent.wake", {
        category: "privileged",
        actor: deps.actor ?? null,
        actorKind: "user",
        agentId: id,
        result: "success",
      });
      return ok(await project(infra));
    },

    async retryWorkspace(id, kind) {
      if (!(await ownsOrDeny(id, "agent.retryWorkspace"))) return null;
      const infra = await deps.repo.get(id);
      if (!infra) return null;
      if (!(await deps.contributionsProgress.retryWorkspaceMutation(id, kind)))
        return null;
      await deps.repo.wakeIfHibernated(id);
      securityLog("info", "agent.workspace_retry", {
        category: "privileged",
        actor: deps.actor ?? null,
        actorKind: "user",
        agentId: id,
        result: "success",
        detail: { kind },
      });
      return project((await deps.repo.get(id)) ?? infra);
    },

    async setDisabled(id, disabled) {
      if (!(await ownsOrDeny(id, "agent.setDisabled")))
        return err({ type: "AgentNotFound" });
      const current = await deps.repo.get(id, deps.owner);
      if (!current) return err({ type: "AgentNotFound" });
      if (current.disabled === disabled) return ok(await project(current));
      const infra = await deps.repo.setDisabled(
        id,
        disabled,
        disabled ? await disabledByOf(current.owner) : null,
      );
      if (!infra) return err({ type: "AgentNotFound" });
      securityLog("info", disabled ? "agent.disable" : "agent.enable", {
        category: "privileged",
        actor: deps.actor ?? null,
        actorKind: "user",
        agentId: id,
        result: "success",
      });
      emit({
        type: EventType.AgentUpdated,
        agentId: id,
        ...(deps.owner ? { ownerSub: deps.owner } : {}),
      });
      return ok(await project(infra));
    },

    async sleep(id) {
      if (!(await ownsOrDeny(id, "agent.sleep"))) return null;
      const current = await deps.repo.get(id, deps.owner);
      if (!current) return null;
      const effectiveTimeout = resolveEffectiveHibernationTimeoutMin(
        current.spec.hibernationTimeout,
        deps.agentIdleTimeoutMinutes,
      );
      const infra =
        effectiveTimeout === 0
          ? await deps.repo.requestStop(id)
          : await deps.repo.requestSleep(id);
      if (!infra) return null;
      securityLog("info", "agent.sleep", {
        category: "privileged",
        actor: deps.actor ?? null,
        actorKind: "user",
        agentId: id,
        result: "success",
      });
      return project(infra);
    },

    async upgrade(id, expectedToImage) {
      const result = await executeTemplateUpgrade({
        actor: deps.actor,
        getAgent: (agentId) => deps.repo.get(agentId, deps.owner),
        readTemplateSpec: deps.readTemplateSpec,
        patchSpec: (agentId, patch) =>
          deps.repo.updateSpec(agentId, deps.owner, patch),
      })(id, expectedToImage);
      if (!result.ok) return result;
      emit({
        type: EventType.AgentUpdated,
        agentId: id,
        ...(deps.owner ? { ownerSub: deps.owner } : {}),
      });
      return ok(await project(result.value));
    },

    async ensureReady(id, opts) {
      if (deps.owner && !(await deps.repo.isOwnedBy(id, deps.owner))) {
        throw new TRPCError({ code: "NOT_FOUND", message: "agent not found" });
      }
      await deps.repo.ensureReady(id, opts);
    },

    async connectSlack(id, slackChannelId, modes, customEmoji, options) {
      if (!(await deps.repo.get(id, deps.owner)))
        return err({ type: "AgentNotFound" });
      const bindings = await deps.findSlackBindings(slackChannelId);
      const existing = bindings.find((b) => b.agentId === id);
      if (existing) {
        if (modes?.history === true && !existing.history) {
          const workspace = existing.teamId
            ? ({ kind: "resolved", teamId: existing.teamId } as const)
            : await deps.resolveSlackWorkspace(slackChannelId);
          if (workspace.kind !== "resolved")
            return err(unresolvedWorkspace(workspace));
          const reader = await connectorInConversation(
            slackChannelId,
            workspace.teamId,
          );
          if (!reader.ok) {
            securityLog("warn", "channel.connect_refused", {
              category: "channel",
              actor: deps.actor ?? null,
              actorKind: "user",
              surface: "slack",
              agentId: id,
              result: "failure",
              reason: reader.error.type,
              detail: { slackChannelId, turningOn: "history" },
            });
            return err(reader.error);
          }
        }
        return connectSlackImpl(
          id,
          slackChannelId,
          modes ?? {},
          undefined,
          customEmoji,
        );
      }
      const workspace = await deps.resolveSlackWorkspace(slackChannelId);
      if (workspace.kind !== "resolved")
        return err(unresolvedWorkspace(workspace));
      const connector = await connectorInConversation(
        slackChannelId,
        workspace.teamId,
      );
      if (!connector.ok) {
        securityLog("warn", "channel.connect_refused", {
          category: "channel",
          actor: deps.actor ?? null,
          actorKind: "user",
          surface: "slack",
          agentId: id,
          result: "failure",
          reason: connector.error.type,
          detail: { slackChannelId },
        });
        return err(connector.error);
      }
      const connected = await connectSlackImpl(
        id,
        slackChannelId,
        modes ?? {},
        workspace.teamId,
        customEmoji,
      );
      if (connected.ok && !options?.quiet && deps.slackBinding)
        void announceSlackConnect(
          deps.slackBinding,
          deps.actor ?? null,
          {
            agentId: id,
            agentName: connected.value.name,
            slackChannelId,
            connectedBy: connector.value,
            postOnly: modes?.postOnly === true,
          },
          readConversationDefault,
        );
      return connected;
    },

    async announceSlackConnect(id, slackChannelId) {
      const binding = deps.slackBinding;
      if (!binding) return;
      let reason: string;
      try {
        const agent = await namedAgent(id);
        const bindings = await deps.findSlackBindings(slackChannelId);
        const own = bindings.find((b) => b.agentId === id);
        if (!agent || !own) return;
        const connector = await connectorInConversation(
          slackChannelId,
          own.teamId,
        );
        if (connector.ok) {
          void announceSlackConnect(
            binding,
            deps.actor ?? null,
            {
              agentId: id,
              agentName: agent.name,
              slackChannelId,
              connectedBy: connector.value,
              postOnly: own.postOnly,
            },
            readConversationDefault,
          );
          return;
        }
        reason = connector.error.type;
      } catch (e) {
        reason = e instanceof Error ? e.message : String(e);
      }
      securityLog("warn", "channel.chat_bound.notify_failed", {
        category: "channel",
        actor: deps.actor ?? null,
        actorKind: "user",
        surface: "slack",
        agentId: id,
        result: "failure",
        reason,
        detail: { slackChannelId },
      });
    },

    async disconnectSlack(id, slackChannelId) {
      const infra = await deps.repo.get(id, deps.owner);
      if (!infra) return null;

      if (slackChannelId === undefined) {
        await deps.deleteChannelByType(id, ChannelType.Slack);
        await deps.forgetAllSlackThreads(id).catch((err: unknown) => {
          getLogger().warn(
            { agentId: id, error: (err as Error).message },
            "agents.slack_threads.forget_all_failed",
          );
        });
        emit({
          type: EventType.SlackDisconnected,
          agentId: id,
          ownerSub: infra.owner ?? deps.owner ?? null,
        });
        return project(infra);
      }

      const bindings = (await deps.findSlackBindings(slackChannelId)).filter(
        (b) => b.agentId === id,
      );
      const released = await deps.deleteSlackChannelByAgent(id, slackChannelId);
      if (released) {
        for (const { teamId } of bindings)
          await deps
            .forgetSlackThreads(id, slackChannelId, teamId)
            .catch((err: unknown) => {
              getLogger().warn(
                { agentId: id, slackChannelId, error: (err as Error).message },
                "agents.slack_threads.forget_failed",
              );
              return 0;
            });
        emit({
          type: EventType.SlackDisconnected,
          agentId: id,
          slackChannelId,
          ownerSub: infra.owner ?? deps.owner ?? null,
        });
      }
      return project(infra);
    },

    async listTelegramChats(agentId) {
      const binding = deps.telegramBinding;
      if (!binding) return err({ type: "TelegramUnavailable" as const });
      const infra = await deps.repo.get(agentId, deps.owner);
      if (!infra) return err({ type: "AgentNotFound" as const });
      const chats = await binding.listConversations(infra.id);
      return ok({
        chats: chats.map((c) => ({
          conversationId: c.id,
          title: c.title,
          direct: isTelegramDirectConversation(c.id),
          profileId: c.profileId ?? null,
          pair: c.pair ?? null,
          platformSubagentProfileId: c.platformSubagentProfileId ?? null,
          platformSubagentSettings: c.platformSubagentSettings ?? null,
        })),
      });
    },

    async unbindTelegramChat(agentId, conversationId) {
      const binding = deps.telegramBinding;
      if (!binding) return err({ type: "ChatNotFound" as const });
      return executeTelegramUnbind({
        owner: deps.owner,
        getAgent: namedAgent,
        binding,
      })(agentId, conversationId);
    },

    async bindTelegramChat(agentId, flowId) {
      const binding = deps.telegramBinding;
      if (!binding) return err({ type: "FlowInvalid" as const });
      return executeTelegramBind({
        owner: deps.owner,
        getAgent: namedAgent,
        binding,
        isRestricted: async (id) => {
          const agent = await deps.repo.get(id, deps.owner);
          return agent !== null && (await restrictedAgent(agent));
        },
      })(agentId, flowId);
    },

    async peekSlackBindFlow(flowId) {
      const binding = deps.slackBinding;
      if (!binding) return null;
      const flow = await binding.peekFlow(flowId);
      if (!flow) return null;
      if (!deps.owner || flow.keycloakSub !== deps.owner) return null;
      if (flow.onboard)
        return {
          slackChannelId: flow.slackChannelId,
          onboard: true,
          sameAccount: await binding.ownsSlackAccount(
            deps.owner,
            flow.teamId,
            flow.slackUserId,
          ),
        };
      /* UNIT_BOUNDARY_DESCRIPTION: the person's own agents already in this conversation, post-only ones too, so the page says so on their cards rather than refusing the pick. */
      const boundAgentIds = (await deps.findSlackBindings(flow.slackChannelId))
        .filter((b) => b.owner === deps.owner)
        .map((b) => b.agentId);
      if (isSlackDirectMessageId(flow.slackChannelId))
        return {
          slackChannelId: flow.slackChannelId,
          boundAgentIds,
          ...(flow.channelTitle ? { name: flow.channelTitle } : {}),
        };
      const label = await slackConversationLabel(
        flow.slackChannelId,
        flow.teamId,
      );
      return {
        slackChannelId: flow.slackChannelId,
        boundAgentIds,
        ...(flow.channelTitle
          ? { name: flow.channelTitle }
          : label?.kind === "channel"
            ? { name: label.name }
            : {}),
      };
    },

    async peekTelegramBindFlow(flowId) {
      const binding = deps.telegramBinding;
      if (!binding) return null;
      const flow = await binding.peekFlow(flowId);
      if (!flow) return null;
      if (!deps.owner || flow.keycloakSub !== deps.owner) return null;
      return {
        chatTitle: flow.chatTitle ?? null,
        direct: isTelegramDirectConversation(flow.conversationId),
      };
    },

    async bindSlackChannel(agentId, flowId, modes) {
      const binding = deps.slackBinding;
      if (!binding) return err({ type: "FlowInvalid" as const });
      return executeSlackBind({
        owner: deps.owner,
        getAgent: namedAgent,
        findChannelBindings: deps.findSlackBindings,
        readDefault: readConversationDefault,
        connectShared: (
          id,
          slackChannelId,
          teamId,
          postOnly,
          dm,
          ownerDirectMessage,
        ) =>
          connectSlackImpl(
            id,
            slackChannelId,
            postOnly ? { postOnly: true } : {},
            teamId,
            /* UNIT_BOUNDARY_DESCRIPTION: the press the bind undoes, if any: the
             * transaction that writes the binding deletes the mark it names, so a
             * failure there fails the bind rather than reporting a success. */
            undefined,
            dm,
            ownerDirectMessage,
          ),
        binding,
      })(agentId, flowId, modes);
    },
  };
  return service;
}
