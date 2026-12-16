import type { RuntimeFeatures } from "agent-runtime-api";
import type { z } from "zod";
import { ChannelType } from "../shared.js";
import type { Permission } from "../access/permissions.js";
import type { SessionChoiceSlots } from "../harness-config/types.js";
import type { AgentSpecCR } from "../../crd-types.gen.js";
import type {
  KitUpdatePending,
  OnboardingStep,
  SeedStamp,
} from "../starter-kits/types.js";
import type {
  agentCreateInputSchema,
  subAgentCreateInputSchema,
  agentKindSchema,
  agentPatchSchema,
} from "./schemas.js";

export { ChannelType };

export const PROTECTED_AGENT_ENV_NAMES: readonly string[] = ["PORT"];

export function isProtectedAgentEnvName(name: string): boolean {
  return PROTECTED_AGENT_ENV_NAMES.includes(name);
}

export const TELEMETRY_IDENTITY_ENV = "OTEL_RESOURCE_ATTRIBUTES";
const TELEMETRY_NAME_ATTR = "platform.agent.name=";

// UNIT_BOUNDARY_DESCRIPTION: the platform's own telemetry row, told apart from a variable the user added under the same name by the agent-name attribute the platform writes into it.
export function isTelemetryIdentityEnv(env: {
  name: string;
  value: string;
}): boolean {
  return (
    env.name === TELEMETRY_IDENTITY_ENV &&
    env.value.includes(TELEMETRY_NAME_ATTR)
  );
}

// UNIT_BOUNDARY_DESCRIPTION: the termination codes clients word for themselves. A view's code stays a string, since the controller can add one, but a client compares against these names, so a typo or a removed code fails to compile.
export const TerminationCode = {
  OutOfMemory: "OutOfMemory",
  RunnerOutOfMemory: "RunnerOutOfMemory",
  HomeVolumeFull: "HomeVolumeFull",
  MachineStorageFull: "MachineStorageFull",
  MachineImageCacheFull: "MachineImageCacheFull",
  MachineOutOfPorts: "MachineOutOfPorts",
  MachineImageUnavailable: "MachineImageUnavailable",
  MachineImageCacheUnreachable: "MachineImageCacheUnreachable",
  MachineBootFailed: "MachineBootFailed",
  MachineRunnerUnschedulable: "MachineRunnerUnschedulable",
  MachineRunnerNodeLost: "MachineRunnerNodeLost",
  MachineAllocationUnreadable: "MachineAllocationUnreadable",
  ImagePullFailure: "ImagePullFailure",
  InvalidImageName: "InvalidImageName",
  ContainerTerminated: "ContainerTerminated",
} as const;

// UNIT_BOUNDARY_DESCRIPTION: termination codes that mean the agent was refused a start rather than crashed, so every client says it "can't start" for the same codes.
const START_REFUSAL_CODES: ReadonlySet<string> = new Set([
  TerminationCode.MachineStorageFull,
  TerminationCode.MachineImageCacheFull,
  TerminationCode.MachineOutOfPorts,
  TerminationCode.HomeVolumeFull,
  TerminationCode.MachineImageUnavailable,
  TerminationCode.MachineImageCacheUnreachable,
  TerminationCode.MachineBootFailed,
  TerminationCode.MachineRunnerUnschedulable,
  TerminationCode.MachineRunnerNodeLost,
  TerminationCode.MachineAllocationUnreadable,
  TerminationCode.ImagePullFailure,
  TerminationCode.InvalidImageName,
]);

// UNIT_BOUNDARY_DESCRIPTION: the body the api-server answers a call through an agent with when it could not wake the agent, in place of the agent's own answer. `message` is the sentence the web app shows for the same failure.
export const AGENT_UNREACHABLE = "agent unreachable";
export interface AgentUnreachableBody {
  error: typeof AGENT_UNREACHABLE;
  reason?: string;
  message?: string;
}

export function isStartRefusal(code: string | undefined): boolean {
  return code !== undefined && START_REFUSAL_CODES.has(code);
}

export interface Channel {
  type: ChannelType;
}

export type SlackConversationLabel =
  | { kind: "channel"; name: string }
  | { kind: "direct-message"; with: string | null }
  | { kind: "group-direct-message"; members: string[] }
  | { kind: "gone" };

export interface SlackLoopGuardDrop {
  at: string;
  thread: boolean;
  sender: "agent" | "app";
  name: string;
}

// UNIT_BOUNDARY_DESCRIPTION: the bot and app posts the loop guard dropped in one Slack conversation in the day since its last drop; `recent` holds the newest few, newest first. `limit` bot posts per `windowMs` start turns, and the first one over pauses them for `cooldownMs`.
export interface SlackLoopGuardDrops {
  limit: number;
  windowMs: number;
  cooldownMs: number;
  dropped: number;
  lastDroppedAt: string;
  recent: SlackLoopGuardDrop[];
}

/* UNIT_BOUNDARY_DESCRIPTION: `postOnly` is a binding the Agent only posts
 * through: it may post and edit its posts there, and nobody in the conversation
 * can reach it. Such a binding reads nothing, so it is never ambient, never
 * reads channel history and never holds the conversation's default. */
export interface SlackBindingModes {
  ambient?: boolean | undefined;
  history?: boolean | undefined;
  postOnly?: boolean | undefined;
}

export interface SlackChannel extends Channel {
  type: ChannelType.Slack;
  slackChannelId: string;
  teamId?: string;
  label?: SlackConversationLabel;
  ambient?: boolean;
  history?: boolean;
  postOnly?: boolean;
  default?: boolean;
  customEmoji?: string[] | null;
  loopGuard?: SlackLoopGuardDrops;
}

/* UNIT_BOUNDARY_DESCRIPTION: a channel runs on a profile of its own (D91), kept
 * on its row; null is a channel that predates profiles and still falls back to
 * the agent's chat default. `createdAt` orders the rows, so a new channel's
 * bind dialog starts on the profile the newest one runs on. */
export type ChannelConfig = SlackChannel &
  Partial<SessionChoiceSlots> & {
    createdAt?: string;
  };

export type AgentState =
  | "starting"
  | "preparing_workspace"
  | "running"
  | "hibernating"
  | "hibernated"
  | "over_budget"
  | "error";

export type AgentSpec = AgentSpecCR & { name: string };

export interface TemplateUpdate {
  fromImage: string;
  toImage: string;
  startFailed?: boolean;
}

export type WorkspaceMutationKind = "workspace-seed" | "workspace-command";

export interface WorkspaceFailure {
  kind: WorkspaceMutationKind;
  error: string;
  settled: boolean;
  attempts: number;
  maxAttempts: number;
}

export interface AgentReclaim {
  at: string;
  for: "memory" | "compute";
}

export interface AgentStartFailure {
  reason: string;
  message: string;
}

export interface Agent {
  id: string;
  name: string;
  createdAt?: string;
  templateId?: string;
  templateUpdate?: TemplateUpdate;
  spec: AgentSpec;
  state: AgentState;
  effectiveHibernationTimeoutMin: number;
  error?: string;
  stopRequested: boolean;
  disabled: boolean;
  disabledAt?: string;
  /** UNIT_BOUNDARY_DESCRIPTION: who disabled the Agent: "owner" when its owner did, otherwise the Agent Editor's email; absent when it is enabled, or was disabled before the platform recorded it. */
  disabledBy?: string;
  overBudget: boolean;
  overBudgetMessage?: string;
  startWaitMessage?: string;
  reclaimed?: AgentReclaim;
  podTerminationReason?: string;
  podTerminationCode?: string;
  notReadyMessage?: string;
  startFailure?: AgentStartFailure;
  podRestarts: number;
  podRestartReason?: string;
  gatewayFailure?: string;
  contributionFailures: { kind: string; message: string }[];
  unsupportedContributionKinds: string[];
  workspaceFailures: WorkspaceFailure[];
  channels: ChannelConfig[];
  kind?: AgentKind;
  restricted: boolean;
  kbTemplateId?: string;
  kbShareRoots?: string[];
  starterKit?: string;
  starterKitOnboarded?: string;
  starterKitSeed?: SeedStamp;
  starterKitDefaultModel?: string;
  kitUpdatePending?: KitUpdatePending;
  kitUpdateSkipped?: string;
  onboardingSteps?: OnboardingStep[];
  features: RuntimeFeatures;
  defaultProvider?: AgentDefaultProvider;
  startsOn?: AgentStart;
}

/** UNIT_BOUNDARY_DESCRIPTION: the provider a create that named none was granted, and why. `source` names what chose it: the owner's default profile when the agent starts on it, or the base default when the owner chose none (`profile` then holds what it starts on, with no name for the base default), else the starter kit's providers list, else the providers its Template lists for a harness the catalog does not know, else the first the harness runs on in its provider order; `profile` is null for all but the first two. Only the create's own answer carries it. */
export interface AgentDefaultProvider {
  connectionId: string;
  source: "profile" | "default" | "kit" | "template" | "harness";
  profile: { name: string | null; model: string; harness: string } | null;
}

/** UNIT_BOUNDARY_DESCRIPTION: what a new Agent starts on, as its create decided it: the harness its sessions start on, the model of its chat default (null while its first start picks it), and every model-provider Connection it was granted with what chose each — `named` for one the create named, else the `source` of its default provider — and the harnesses each runs. Only the create's own answer carries it, and only for a Template create. */
export interface AgentStart {
  harness: string | null;
  model: string | null;
  providers: {
    connectionId: string;
    source: "named" | AgentDefaultProvider["source"];
    harnesses: string[];
  }[];
}

export type AgentKind = z.infer<typeof agentKindSchema>;
export type AgentCreateInput = z.infer<typeof agentCreateInputSchema> & {
  kind?: AgentKind;
  starterKit?: string;
  starterKitSeed?: SeedStamp;
  starterKitDefaultModel?: string;
  starterKitProviders?: readonly string[];
  id?: string;
  noDefaultProvider?: boolean;
  environmentOf?: string;
  /* UNIT_BOUNDARY_DESCRIPTION: an idle window of the Agent's own, in minutes, 0 never sleeping. Only an Environment and a sub-agent carry one; a regular Agent sleeps on the install's idle timeout, so the create's schema does not carry it. */
  hibernationTimeoutMin?: number;
  linkFrom?: string;
  /* UNIT_BOUNDARY_DESCRIPTION: the parent of a sub-agent being made, an Environment included. The create copies from it what the owner restricted on it, such as web search control, and the scope it holds each Connection with. Only the service that makes sub-agents sets it; no schema carries it. */
  parentAgentId?: string;
  /* UNIT_BOUNDARY_DESCRIPTION: the home instructions this Agent starts with, in place of the template every other Agent gets — the assistant's standing behaviour, which tells it what the platform greeted its owner with. Only the provisioning that names it writes it, and only once. */
  instructions?: string;
  /* UNIT_BOUNDARY_DESCRIPTION: the platform Connection this create names is held with its owner's access, not as the Agent itself. Only the platform's own provisioning of the assistant sets it; the create's schema does not carry it, so no API caller can. */
  platformAsOwner?: boolean;
};

export type AgentUpdateInput = z.infer<typeof agentPatchSchema>;

export interface BackgroundWorkItemView {
  id: string;
  description?: string;
  command?: string;
}

export interface SessionBackgroundWork {
  sessionId: string;
  items: BackgroundWorkItemView[];
}

export interface AgentBackgroundWork {
  sessions: SessionBackgroundWork[];
  keptProcesses: number;
  // UNIT_BOUNDARY_DESCRIPTION: Environment Links open on this machine, which hold it awake as kept work does.
  openLinks: number;
}

export type UpgradeAgentError =
  | { type: "AgentNotFound" }
  | { type: "TemplateNotFound" }
  | { type: "TemplateMoved" };

export type UpgradeAgentResult =
  { ok: true; value: Agent } | { ok: false; error: UpgradeAgentError };

export type WakeAgentError =
  { type: "AgentNotFound" } | { type: "AgentDisabled" };

export type SetAgentDisabledError = { type: "AgentNotFound" };

export type SetAgentDisabledResult =
  { ok: true; value: Agent } | { ok: false; error: SetAgentDisabledError };

export type WakeAgentResult =
  { ok: true; value: Agent } | { ok: false; error: WakeAgentError };

/* UNIT_BOUNDARY_DESCRIPTION: a link ticket: the text a machine shows its VM runner to open one link into the machine the ticket names, and when it stops being good. It opens that one link, once, from the machine of the Agent it was given to. */
export interface LinkTicket {
  ticket: string;
  expiresAt: string;
}

export type LinkTicketError = { type: "NoRunner" };

export type LinkTicketResult =
  { ok: true; value: LinkTicket } | { ok: false; error: LinkTicketError };

/* UNIT_BOUNDARY_DESCRIPTION: gives link tickets for the machines of this account. It decides nothing: its caller is the one procedure that was allowed the link, which passes the Agent and the key authentication proved. No runner means the account has no machines to link, or its runner is from before tickets. */
export interface MachineLinksService {
  ticket: (link: {
    dialer: string;
    target: string;
    key: string;
  }) => Promise<LinkTicketResult>;
}

export type ConnectSlackError =
  | { type: "AgentNotFound" }
  | { type: "ChannelAlreadyBound" }
  | { type: "WorkspaceUnresolved" }
  | { type: "WorkspaceUnreachable" }
  | { type: "NoSlackWorkspace" }
  | { type: "SlackAccountUnlinked" }
  | { type: "NotChannelMember" }
  | { type: "MembershipUnchecked" }
  /* UNIT_BOUNDARY_DESCRIPTION: a Restricted Agent is connected only to its
   * owner's own DM with the app: no channel or group DM, not even post-only. */
  | { type: "RestrictedAgentReach" }
  /* UNIT_BOUNDARY_DESCRIPTION: a DM that could not be shown to be the owner's
   * own takes no Restricted Agent. */
  | { type: "RestrictedAgentForeignDirectMessage" };

export type ConnectSlackResult =
  { ok: true; value: Agent } | { ok: false; error: ConnectSlackError };

export type BindSlackChannelError =
  | { type: "FlowInvalid" }
  | { type: "AgentNotFound" }
  | { type: "ChannelAlreadyBound" }
  | { type: "WorkspaceUnresolved" }
  | { type: "WorkspaceUnreachable" }
  | { type: "NoSlackWorkspace" }
  | { type: "RestrictedAgentReach" }
  | { type: "RestrictedAgentForeignDirectMessage" };

export type BindSlackChannelResult =
  | { ok: true; value: { slackChannelId: string; channelTitle: string | null } }
  | { ok: false; error: BindSlackChannelError };

export type BindTelegramChatError =
  | { type: "FlowInvalid" }
  | { type: "AgentNotFound" }
  | { type: "ChatAlreadyBound" }
  /* UNIT_BOUNDARY_DESCRIPTION: a Restricted Agent is bound to no Telegram
   * chat. */
  | { type: "RestrictedAgentReach" };

export type BindTelegramChatResult =
  | { ok: true; value: { chatTitle: string | null } }
  | { ok: false; error: BindTelegramChatError };

export type ListTelegramChatsError =
  { type: "AgentNotFound" } | { type: "TelegramUnavailable" };

/** UNIT_BOUNDARY_DESCRIPTION: a bound chat and what its turns run on (D91), in the chat default's two slots; neither primary slot set is a chat bound before profiles. */
export interface TelegramChatView extends SessionChoiceSlots {
  conversationId: string;
  title: string;
  direct: boolean;
}

export type ListTelegramChatsResult =
  | { ok: true; value: { chats: TelegramChatView[] } }
  | { ok: false; error: ListTelegramChatsError };

export type UnbindTelegramChatError =
  { type: "AgentNotFound" } | { type: "ChatNotFound" };

export type UnbindTelegramChatResult =
  { ok: true; value: null } | { ok: false; error: UnbindTelegramChatError };

export interface RuntimeFleetAgent {
  agentId: string;
  name: string;
  image: string;
  templateImage: string;
  lastHello: string | null;
}

export interface RuntimeFleet {
  onCurrent: number;
  outdated: RuntimeFleetAgent[];
}

/* UNIT_BOUNDARY_DESCRIPTION: how the viewer stands to an Agent, for the web app: their role there, the Editor List or the owner's email, and every permission the access decision allows them for a call that names it, so a control is shown exactly when the server would answer it. `agents:manage` is in the list when the viewer holds it on what holds the Agent, its parent or its account, where renaming and deleting it are decided. An Agent reading itself or its sub-agent reads no one's email. */
export type AgentAccess =
  | { role: "owner"; editors: string[]; permissions: Permission[] }
  | {
      role: "editor";
      ownerEmail: string | null;
      editors: string[];
      permissions: Permission[];
    }
  | { role: "agent" | "parentAgent"; permissions: Permission[] };

export interface AgentWithAccess {
  agent: Agent;
  access: AgentAccess;
  /* UNIT_BOUNDARY_DESCRIPTION: the Agent this one is a sub-agent of, from the stored parent relationship; null for an Agent the account holds. */
  parentId: string | null;
}

export type SubAgentCreateInput = z.infer<typeof subAgentCreateInputSchema>;

/* UNIT_BOUNDARY_DESCRIPTION: why a sub-agent was not made: its parent is itself a sub-agent, or an Environment; none of the model providers the parent holds runs the sub-agent's harness and model; or the parent already holds as many as the install allows. Nothing was made in any of these cases. */
export type SubAgentCreateError =
  | { type: "ParentNotFound" }
  | { type: "ParentHoldsNone"; why: "subAgent" | "environment" }
  | { type: "NoProvider"; harness: string | undefined }
  | { type: "TooMany"; limit: number };

export type SubAgentCreateResult =
  { ok: true; value: Agent } | { ok: false; error: SubAgentCreateError };

/* UNIT_BOUNDARY_DESCRIPTION: an Environment a parent makes, as the service that makes sub-agents takes it: an Environment is a sub-agent with a machine and no harness. `connectionIds` are Connections its parent holds, each granted once, as the parent holds it, through the same check as every grant. */
export interface EnvironmentAgentCreateInput {
  parentId: string;
  name: string;
  description: string;
  hibernationTimeoutMin: number;
  storage?: AgentCreateInput["storage"];
  connectionIds: readonly string[];
}

/* UNIT_BOUNDARY_DESCRIPTION: why an Environment was not made: every reason a sub-agent is not made, and a Connection its parent does not hold. Nothing was made in any of these cases. */
export type EnvironmentAgentCreateError =
  | Exclude<SubAgentCreateError, { type: "NoProvider" }>
  | { type: "NotHeld"; connectionId: string };

export type EnvironmentAgentCreateResult =
  | { ok: true; value: Agent }
  | { ok: false; error: EnvironmentAgentCreateError };

export type AgentListScope = "mine" | "all";

/* UNIT_BOUNDARY_DESCRIPTION: why an Editor List was not saved: the Agent is not the caller's, the list names the owner, or the list names someone while the Agent acts as its owner on this install, which every editor could then do too. Nothing was saved in any of these cases. */
export type SetAgentEditorsError =
  { type: "AgentNotFound" } | { type: "OwnEmail" } | { type: "ActsAsOwner" };

/* UNIT_BOUNDARY_DESCRIPTION: an Agent Editor the release took off an Agent, and when: the Agent acted as its owner on this install, so it could not stay shared. Its owner reads these on the Agent's People page. */
export interface RemovedAgentEditor {
  email: string;
  removedAt: string;
}

export type SetAgentEditorsResult =
  { ok: true; value: string[] } | { ok: false; error: SetAgentEditorsError };

export type LeaveAgentError =
  { type: "AgentNotFound" } | { type: "NotAnEditor" };

export type LeaveAgentResult =
  { ok: true; value: { name: string } } | { ok: false; error: LeaveAgentError };

export interface AgentsService {
  list: () => Promise<Agent[]>;
  listWithAccess: (scope: AgentListScope) => Promise<AgentWithAccess[]>;
  getWithAccess: (id: string) => Promise<AgentWithAccess | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: how the caller stands to an Agent it has just made in its own account: its owner, with no editors yet. */
  accessToNewAgent: (id: string) => Promise<AgentAccess>;
  setEditors: (id: string, editors: string[]) => Promise<SetAgentEditorsResult>;
  /* UNIT_BOUNDARY_DESCRIPTION: the Agent Editors the release took off one of the caller's Agents because it acted as its owner; null for an Agent that is not the caller's. */
  removedEditors: (id: string) => Promise<RemovedAgentEditor[] | null>;
  leave: (id: string) => Promise<LeaveAgentResult>;
  runtimeFleet: (agentIds?: readonly string[]) => Promise<RuntimeFleet>;
  get: (id: string) => Promise<Agent | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: whether this Agent is one this person holds, read without building the Agent: a caller who names another owner's Agent learns only that it is not theirs. */
  isOwned: (id: string) => Promise<boolean>;
  backgroundWork: (id: string) => Promise<AgentBackgroundWork | null>;
  create: (input: AgentCreateInput) => Promise<Agent>;
  /* UNIT_BOUNDARY_DESCRIPTION: makes a sub-agent of an Agent of this account. The parent is recorded before the sub-agent exists and never changes; the new Agent runs on its parent's template, holds one model provider and the platform's Connection as itself when its parent holds them, carries its parent's restrictions, and nothing else. */
  createSubAgent: (input: SubAgentCreateInput) => Promise<SubAgentCreateResult>;
  /* UNIT_BOUNDARY_DESCRIPTION: makes an Environment of an Agent of this account, as a sub-agent of it: recorded under its parent before it exists, counted in the same limit, one level deep, and holding only the Connections named that its parent holds, granted through the grant check. */
  createEnvironment: (
    input: EnvironmentAgentCreateInput,
  ) => Promise<EnvironmentAgentCreateResult>;
  update: (input: AgentUpdateInput) => Promise<Agent | null>;
  delete: (id: string) => Promise<void>;
  restart: (id: string) => Promise<boolean>;
  wake: (id: string) => Promise<WakeAgentResult>;
  retryWorkspace: (
    id: string,
    kind: WorkspaceMutationKind,
  ) => Promise<Agent | null>;
  sleep: (id: string) => Promise<Agent | null>;
  setDisabled: (
    id: string,
    disabled: boolean,
  ) => Promise<SetAgentDisabledResult>;
  upgrade: (
    id: string,
    expectedToImage?: string,
  ) => Promise<UpgradeAgentResult>;
  ensureReady: (id: string, opts?: { onWaking?: () => void }) => Promise<void>;
  connectSlack: (
    id: string,
    slackChannelId: string,
    modes?: SlackBindingModes,
    customEmoji?: string[] | null,
    options?: { quiet?: boolean },
  ) => Promise<ConnectSlackResult>;
  announceSlackConnect: (id: string, slackChannelId: string) => Promise<void>;
  disconnectSlack: (
    id: string,
    slackChannelId?: string,
  ) => Promise<Agent | null>;
  bindSlackChannel: (
    agentId: string,
    flowId: string,
    modes?: Pick<SlackBindingModes, "postOnly">,
  ) => Promise<BindSlackChannelResult>;
  peekSlackBindFlow: (flowId: string) => Promise<{
    slackChannelId: string;
    name?: string;
    onboard?: true;
    /* UNIT_BOUNDARY_DESCRIPTION: the signed-in account is, by the DM Bridge's
     * mailbox proof, the Slack person the link was issued for. */
    sameAccount?: boolean;
    /* UNIT_BOUNDARY_DESCRIPTION: the person's own agents already connected
     * to the conversation, post-only ones included. */
    boundAgentIds?: string[];
  } | null>;
  peekTelegramBindFlow: (
    flowId: string,
  ) => Promise<{ chatTitle: string | null; direct: boolean } | null>;
  bindTelegramChat: (
    agentId: string,
    flowId: string,
  ) => Promise<BindTelegramChatResult>;
  listTelegramChats: (agentId: string) => Promise<ListTelegramChatsResult>;
  unbindTelegramChat: (
    agentId: string,
    conversationId: string,
  ) => Promise<UnbindTelegramChatResult>;
}
