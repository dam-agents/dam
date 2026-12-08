import { match } from "ts-pattern";
import { z } from "zod";
import { ChannelType, type ChannelConfig } from "api-server-api";
import type { Subscription } from "rxjs";
import {
  events$,
  ofType,
  EventType,
  type SlackConnected,
  type SlackDisconnected,
  type AgentDeleted,
} from "../../../events.js";
import type { SlackWorker } from "../infrastructure/slack.js";
import type {
  SlackConversationLookup,
  SlackConversationRef,
  SlackEmailUser,
  SlackLabelledConversation,
} from "../infrastructure/slack-gateway.js";
import type { SlackConversationStanding } from "./slack-workspace-probe.js";
import type { ChannelBlock } from "../domain/channel-blocks.js";
import type {
  SlackChannelChoices,
  SlackChannelMembership,
} from "../domain/slack-channel-choices.js";
import type { TelegramWorker } from "../infrastructure/telegram.js";
import type { BusRpc } from "../../../core/bus-rpc.js";
import type { BlobHandoff } from "../../../core/blob-handoff.js";
import {
  attachmentResultSchema,
  channelHistoryResultSchema,
  channelUserSchema,
  messageLinkResultSchema,
  messageReactionsResultSchema,
  ownedThreadsResultSchema,
  sendResultSchema,
  startedThreadSchema,
  threadResultSchema,
  type AddressedWorker,
  type AttachmentQuery,
  type AttachmentResult,
  type ChannelAttachment,
  type ChannelHistoryQuery,
  type ChannelHistoryResult,
  type ChannelReaction,
  type ChannelReply,
  type ChannelSendResult,
  type ChannelUser,
  type ChannelWorker,
  type MessageLinkQuery,
  type MessageLinkResult,
  type MessageReactionsResult,
  type OwnedThreadsResult,
  type PersonNotice,
  type PostEdit,
  type PostMessageOptions,
  type ReactionsQuery,
  type StartedThread,
  type ThreadLeave,
  type ThreadQuery,
  type ThreadResult,
  type ThreadStart,
  type WireAttachment,
} from "./worker-contract.js";

export type {
  AttachmentQuery,
  AttachmentResult,
  ChannelAttachment,
  ChannelHistoryQuery,
  ChannelHistoryResult,
  ChannelMessageReaction,
  ChannelReaction,
  ChannelReply,
  ChannelSendResult,
  ChannelUser,
  MessageLinkQuery,
  MessageLinkResult,
  MessageReactionsResult,
  OwnedThreadSummary,
  OwnedThreadsResult,
  PostEdit,
  PostMessageOptions,
  ReactionsQuery,
  StartedThread,
  ThreadLeave,
  ThreadQuery,
  ThreadResult,
  ThreadStart,
} from "./worker-contract.js";

export interface ChannelManager {
  availableChannels(): Partial<Record<ChannelType, boolean>>;
  telegramBotUsername(): string | null;
  bootstrap(channelsByInstance: Map<string, ChannelConfig[]>): Promise<void>;
  standDown(): Promise<void>;
  stopAll(): Promise<void>;
  listConversations(
    instanceName: string,
    channelType: ChannelType,
  ): Promise<{ id: string; title: string; profileId?: string | null }[]>;
  postMessage(
    instanceName: string,
    channelType: ChannelType,
    text: string,
    options?: PostMessageOptions,
  ): Promise<ChannelSendResult>;
  reply(
    instanceName: string,
    channelType: ChannelType,
    reply: ChannelReply,
  ): Promise<ChannelSendResult>;
  editPost(
    instanceName: string,
    channelType: ChannelType,
    edit: PostEdit,
  ): Promise<ChannelSendResult>;
  react(
    instanceName: string,
    channelType: ChannelType,
    reaction: ChannelReaction,
  ): Promise<{ ok: true } | { error: string }>;
  declineTurn(
    instanceName: string,
    channelType: ChannelType,
    threadTs?: string,
  ): Promise<{ ok: true } | { error: string }>;
  handOffTurn(
    instanceName: string,
    channelType: ChannelType,
    threadTs: string,
    targetName: string,
    note?: string,
  ): Promise<{ ok: true; agent: string } | { error: string }>;
  describeUsers(
    instanceName: string,
    channelType: ChannelType,
    userIds: string[],
    conversationId?: string,
  ): Promise<{ users: ChannelUser[] } | { error: string }>;
  describeMessageReactions(
    instanceName: string,
    channelType: ChannelType,
    query: ReactionsQuery,
  ): Promise<MessageReactionsResult | { error: string }>;
  getMessageLink(
    instanceName: string,
    channelType: ChannelType,
    query: MessageLinkQuery,
  ): Promise<MessageLinkResult | { error: string }>;
  resolveSlackConversationLabels(
    refs: SlackConversationRef[],
  ): Promise<SlackLabelledConversation[]>;
  slackConversationStanding(
    slackChannelId: string,
    teamId: string,
  ): Promise<SlackConversationStanding>;
  slackChannelChoices(keycloakSub: string): Promise<SlackChannelChoices>;
  slackChannelMembership(
    keycloakSub: string,
    slackChannelId: string,
    teamId: string,
  ): Promise<SlackChannelMembership>;
  slackEmailUserByEmail(
    email: string,
    teamId: string,
  ): Promise<SlackEmailUser | null>;
  slackOpenDirectMessage(
    slackUserId: string,
    teamId: string,
  ): Promise<SlackConversationLookup & { channelId?: string }>;
  slackConversationInfo(
    channelId: string,
    teamId: string,
  ): Promise<SlackConversationLookup>;
  slackGrantedScopes(teamId: string): Promise<string[] | null>;
  /** UNIT_BOUNDARY_DESCRIPTION: the assistant's proposal tool reaches the Slack
   *  worker that holds the capability's card and the pinned workspace's
   *  token, so the check and the post happen where the DM turn did. */
  slackDmPropose(input: {
    agentId: string;
    capability: string;
    name: string;
    purpose: string;
    channelId: string;
  }): Promise<{ ok: true; text: string } | { ok: false; error: string }>;
  /** UNIT_BOUNDARY_DESCRIPTION: reports on the cards of rows the database already
   *  ended. It applies nothing and redraws only where the owner's switch allows. */
  slackDmSweep(input: { expired: string[]; stranded: string[] }): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: a platform notice in one conversation, built and
   *  sent by the platform rather than rendered as an Agent's post. */
  slackNotice(input: {
    teamId: string;
    channelId: string;
    fallback: string;
    blocks: ChannelBlock[];
  }): Promise<{ ok: true } | { ok: false; reason: string }>;
  placeOwnerRequest(approvalId: string): Promise<{ placed: number }>;
  ownerRequestWaitChanged(approvalId: string): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: the assistant just connected to a person's DM
   *  by their Slack sign-in greets them there and answers what they wrote
   *  before signing in. */
  slackWelcome(
    agentId: string,
    teamId: string,
    dmChannelId: string,
  ): Promise<void>;
  settleOwnerRequest(approvalId: string): Promise<void>;
  ownerRequestSweep(): Promise<void>;
  ownerRequestAgentDeleted(agentId: string): Promise<void>;
  placeOwnerQuestion(runId: string): Promise<{ placed: number }>;
  settleOwnerQuestion(runId: string): Promise<void>;
  readThread(
    instanceName: string,
    channelType: ChannelType,
    query: ThreadQuery,
  ): Promise<ThreadResult | { error: string }>;
  readChannelHistory(
    instanceName: string,
    channelType: ChannelType,
    query: ChannelHistoryQuery,
  ): Promise<ChannelHistoryResult | { error: string }>;
  fetchAttachment(
    instanceName: string,
    channelType: ChannelType,
    query: AttachmentQuery,
  ): Promise<AttachmentResult | { error: string }>;
  startThread(
    instanceName: string,
    channelType: ChannelType,
    start: ThreadStart,
  ): Promise<StartedThread | { error: string; refused?: string }>;
  listThreads(
    instanceName: string,
    channelType: ChannelType,
    sessionId: string,
  ): Promise<OwnedThreadsResult | { error: string }>;
  leaveThread(
    instanceName: string,
    channelType: ChannelType,
    leave: ThreadLeave,
  ): Promise<{ ok: true } | { error: string }>;
  notifyPerson(
    keycloakSub: string,
    notice: PersonNotice,
  ): Promise<{ sent: number }>;
}

const TRANSPORT_RETRY_MS = 60_000;

/* UNIT_BOUNDARY_DESCRIPTION: the proposal call as it crosses the RPC, one object
 * and not five positional strings, so a caller and the worker cannot disagree
 * about the order: the leader forwards it as it arrived and a follower parses
 * the same shape. The bounds are the input's own, before any rendering. */
const slackDmProposeInput = z.object({
  agentId: z.string().min(1).max(200),
  capability: z.string().min(1).max(128),
  name: z.string().min(1).max(400),
  purpose: z.string().max(2000),
  channelId: z.string().min(1).max(64),
});
export type SlackDmProposeInput = z.infer<typeof slackDmProposeInput>;

const forInstance = z.tuple([z.string(), z.enum(ChannelType)]);
const slackConversationRefSchema = z.object({
  channelId: z.string(),
  teamId: z.string(),
});
const slackConversationLookupSchema = z.union([
  z.object({
    kind: z.literal("found"),
    isMember: z.boolean().nullable(),
    isDirectMessage: z.boolean(),
    isGroupDirectMessage: z.boolean(),
    /* UNIT_BOUNDARY_DESCRIPTION: what kind of conversation Slack said this is,
     * optional on the wire for the same reason as the flags below: a reader that
     * must be sure reads a missing kind as unknown, never as a channel. */
    channelKind: z.enum(["im", "mpim", "channel"]).nullable().optional(),
    name: z.string().nullable(),
    directMessageUser: z.string().nullable(),
    /* UNIT_BOUNDARY_DESCRIPTION: the audience and archive facts cross the RPC
     * field for field too, as optional: a follower that stripped them would
     * answer a retrieval as if the conversation were unshared, and a leader of
     * the previous release does not send them at all. A reader that must be sure
     * treats a missing field as unknown, never as safe. */
    isShared: z.boolean().nullable().optional(),
    isArchived: z.boolean().nullable().optional(),
  }),
  z.object({ kind: z.literal("not-found") }),
  z.object({ kind: z.literal("no-credential") }),
]);
/* UNIT_BOUNDARY_DESCRIPTION: the mailbox answer as it crosses the RPC, which
 *  must mirror `SlackEmailUser` field for field: a schema that drops the
 *  organization's membership list, or refuses a marker Slack left unreported,
 *  would turn a usable answer into a refusal for every replica that is not the
 *  leader. */
export const slackEmailUserSchema = z.object({
  id: z.string(),
  teamId: z.string(),
  enterpriseId: z.string().nullable(),
  enterpriseTeams: z.array(z.string()).nullable(),
  enterpriseIsGuest: z.boolean().nullable(),
  email: z.string(),
  deleted: z.boolean(),
  isBot: z.boolean(),
  isAppUser: z.boolean(),
  isRestricted: z.boolean(),
  isUltraRestricted: z.boolean(),
  isStranger: z.boolean().nullable(),
});
const slackConversationLabelSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("channel"), name: z.string() }),
  z.object({ kind: z.literal("direct-message"), with: z.string().nullable() }),
  z.object({
    kind: z.literal("group-direct-message"),
    members: z.array(z.string()),
  }),
  z.object({ kind: z.literal("gone") }),
]);
const okOrErrorSchema = z.union([
  z.object({ ok: z.literal(true) }),
  z.object({ error: z.string() }),
]);

type Worker = ChannelWorker & Partial<AddressedWorker>;

interface RpcContext {
  slackWorker?: SlackWorker;
  telegramWorker?: TelegramWorker;
  workers: Worker[];
  restoreAttachment: (
    attachment: ChannelAttachment | undefined,
  ) => Promise<ChannelAttachment | undefined | { error: string }>;
}

interface ProcedureSpec {
  args: z.ZodTypeAny;
  response: z.ZodTypeAny;
  mode?: "throw" | "result" | "void";
  facadeName?: keyof ChannelManager;
  attachment?: { at: number; required?: boolean };
  onError?: (err: unknown, ...args: unknown[]) => unknown;
  run: (ctx: RpcContext, ...args: unknown[]) => Promise<unknown>;
}

function procedure<Args extends unknown[]>(
  spec: Omit<ProcedureSpec, "run" | "onError"> & {
    run: (ctx: RpcContext, ...args: Args) => Promise<unknown>;
    onError?: (err: unknown, ...args: NoInfer<Args>) => unknown;
  },
): ProcedureSpec {
  return spec as unknown as ProcedureSpec;
}

function callAddressed(
  ctx: RpcContext,
  method: keyof AddressedWorker,
  unsupported: (channelType: ChannelType) => unknown,
  instanceName: string,
  channelType: ChannelType,
  ...args: unknown[]
): Promise<unknown> {
  const worker = ctx.workers.find((w) => w.type === channelType);
  const member = worker as
    | Record<string, ((...a: unknown[]) => Promise<unknown>) | undefined>
    | undefined;
  const call = member?.[method];
  return call
    ? call(instanceName, ...args)
    : Promise.resolve(unsupported(channelType));
}

function addressed(
  method: keyof AddressedWorker,
  response: z.ZodTypeAny,
  unsupported: (channelType: ChannelType) => unknown,
): ProcedureSpec {
  return procedure({
    args: forInstance.rest(z.unknown()),
    response,
    mode: "result",
    run: (
      ctx,
      instanceName: string,
      channelType: ChannelType,
      ...args: unknown[]
    ) =>
      callAddressed(
        ctx,
        method,
        unsupported,
        instanceName,
        channelType,
        ...args,
      ),
  });
}

function slackVoid<Args extends unknown[]>(
  args: z.ZodTypeAny,
  run: (slack: SlackWorker, ...args: Args) => Promise<void>,
): ProcedureSpec {
  return procedure({
    args,
    response: z.null(),
    mode: "void",
    run: async (ctx, ...a: Args) => {
      if (ctx.slackWorker) await run(ctx.slackWorker, ...a);
      return null;
    },
  });
}

async function withOptionalAttachment<
  T extends { attachment?: ChannelAttachment },
>(
  ctx: RpcContext,
  carrier: T | undefined,
  run: (restored: T | undefined) => Promise<ChannelSendResult>,
): Promise<ChannelSendResult> {
  const attachment = await ctx.restoreAttachment(carrier?.attachment);
  if (attachment && "error" in attachment) return attachment;
  return run(attachment ? { ...carrier!, attachment } : carrier);
}

async function withRequiredAttachment<
  T extends { attachment?: ChannelAttachment },
>(
  ctx: RpcContext,
  carrier: T,
  run: (restored: T) => Promise<ChannelSendResult>,
): Promise<ChannelSendResult> {
  const attachment = await ctx.restoreAttachment(carrier.attachment);
  if (attachment && "error" in attachment) return attachment;
  return run(attachment ? { ...carrier, attachment } : carrier);
}

const PROCEDURES = {
  listConversations: procedure({
    args: forInstance,
    response: z.array(
      z.object({
        id: z.string(),
        title: z.string(),
        profileId: z.string().nullish(),
      }),
    ),
    onError: () => [],
    run: (ctx, instanceName: string, channelType: ChannelType) =>
      ctx.workers
        .find((w) => w.type === channelType)
        ?.listConversations(instanceName) ?? Promise.resolve([]),
  }),
  postMessage: procedure({
    args: forInstance.rest(z.unknown()),
    response: sendResultSchema,
    mode: "result",
    attachment: { at: 3 },
    run: async (
      ctx,
      instanceName: string,
      channelType: ChannelType,
      text: string,
      options?: PostMessageOptions,
    ) => {
      const worker = ctx.workers.find((w) => w.type === channelType);
      if (!worker)
        return { error: `channel type ${channelType} not available` };
      return withOptionalAttachment(ctx, options, (restored) =>
        worker.postMessage(instanceName, text, restored),
      );
    },
  }),
  reply: procedure({
    args: forInstance.rest(z.unknown()),
    response: sendResultSchema,
    mode: "result",
    attachment: { at: 2, required: true },
    run: async (
      ctx,
      instanceName: string,
      channelType: ChannelType,
      replyArgs: ChannelReply,
    ) => {
      const worker = ctx.workers.find((w) => w.type === channelType);
      if (!worker?.reply)
        return { error: `reply not supported on ${channelType}` };
      return withRequiredAttachment(ctx, replyArgs, (restored) =>
        worker.reply!(instanceName, restored),
      );
    },
  }),
  editPost: procedure({
    args: forInstance.rest(z.unknown()),
    response: sendResultSchema,
    mode: "result",
    attachment: { at: 2, required: true },
    run: (
      ctx,
      instanceName: string,
      channelType: ChannelType,
      edit: PostEdit,
    ) =>
      withRequiredAttachment(
        ctx,
        edit,
        (restored) =>
          callAddressed(
            ctx,
            "editPost",
            (t) => ({ error: `editing a post is not supported on ${t}` }),
            instanceName,
            channelType,
            restored,
          ) as Promise<ChannelSendResult>,
      ),
  }),
  react: addressed("react", okOrErrorSchema, (t) => ({
    error: `reactions not supported on ${t}`,
  })),
  declineTurn: addressed("declineTurn", okOrErrorSchema, () => ({ ok: true })),
  handOffTurn: addressed(
    "handOffTurn",
    z.union([
      z.object({ ok: z.literal(true), agent: z.string() }),
      z.object({ error: z.string() }),
    ]),
    (t) => ({
      error: `handing a turn to another agent is not supported on ${t}`,
    }),
  ),
  describeUsers: addressed(
    "describeUsers",
    z.union([
      z.object({ users: z.array(channelUserSchema) }),
      z.object({ error: z.string() }),
    ]),
    (t) => ({ error: `user lookup not supported on ${t}` }),
  ),
  describeMessageReactions: addressed(
    "describeMessageReactions",
    z.union([messageReactionsResultSchema, z.object({ error: z.string() })]),
    (t) => ({ error: `message reactions not supported on ${t}` }),
  ),
  getMessageLink: addressed(
    "getMessageLink",
    z.union([messageLinkResultSchema, z.object({ error: z.string() })]),
    (t) => ({ error: `message links are not supported on ${t}` }),
  ),
  readThread: addressed(
    "readThread",
    z.union([threadResultSchema, z.object({ error: z.string() })]),
    (t) => ({ error: `thread reads are not supported on ${t}` }),
  ),
  readChannelHistory: addressed(
    "readChannelHistory",
    z.union([channelHistoryResultSchema, z.object({ error: z.string() })]),
    (t) => ({ error: `channel history reads are not supported on ${t}` }),
  ),
  fetchAttachment: addressed(
    "fetchAttachment",
    z.union([attachmentResultSchema, z.object({ error: z.string() })]),
    (t) => ({ error: `attachment fetches are not supported on ${t}` }),
  ),
  startThread: addressed(
    "startThread",
    z.union([
      startedThreadSchema,
      z.object({ error: z.string(), refused: z.string().optional() }),
    ]),
    (t) => ({ error: `${t} has no threads to start — use post` }),
  ),
  listThreads: addressed(
    "listThreads",
    z.union([ownedThreadsResultSchema, z.object({ error: z.string() })]),
    () => ({ threads: [] }),
  ),
  leaveThread: addressed("leaveThread", okOrErrorSchema, (t) => ({
    error: `${t} has no threads to leave`,
  })),
  resolveConversationLabels: procedure({
    facadeName: "resolveSlackConversationLabels",
    args: z.tuple([z.array(slackConversationRefSchema)]),
    response: z.array(
      slackConversationRefSchema.extend({
        label: slackConversationLabelSchema.nullable(),
      }),
    ),
    onError: () => [],
    run: (ctx, refs: SlackConversationRef[]) =>
      ctx.slackWorker?.resolveConversationLabels?.(refs) ?? Promise.resolve([]),
  }),
  slackConversationStanding: procedure({
    args: z.tuple([z.string(), z.string()]),
    response: z.enum(["member", "known", "unknown"]),
    run: (ctx, slackChannelId: string, teamId: string) =>
      ctx.slackWorker
        ? ctx.slackWorker.conversationStanding(slackChannelId, teamId)
        : Promise.reject(new Error("slack worker not available")),
  }),
  slackChannelChoices: procedure({
    args: z.tuple([z.string()]),
    response: z.discriminatedUnion("linked", [
      z.object({ linked: z.literal(false) }),
      z.object({
        linked: z.literal(true),
        channels: z.array(
          z.object({
            id: z.string(),
            name: z.string(),
            teamId: z.string(),
            isPrivate: z.boolean(),
          }),
        ),
      }),
    ]),
    run: (ctx, keycloakSub: string) =>
      ctx.slackWorker
        ? ctx.slackWorker.channelChoices(keycloakSub)
        : Promise.resolve({ linked: false }),
  }),
  slackChannelMembership: procedure({
    args: z.tuple([z.string(), z.string(), z.string()]),
    response: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("member"), slackUserId: z.string() }),
      z.object({ kind: z.literal("not-member") }),
      z.object({ kind: z.literal("unlinked") }),
    ]),
    run: (ctx, keycloakSub: string, slackChannelId: string, teamId: string) =>
      ctx.slackWorker
        ? ctx.slackWorker.channelMembership(keycloakSub, slackChannelId, teamId)
        : Promise.reject(new Error("slack worker not available")),
  }),
  slackEmailUserByEmail: procedure({
    args: z.tuple([z.string(), z.string()]),
    response: slackEmailUserSchema.nullable(),
    run: (ctx, email: string, teamId: string) =>
      ctx.slackWorker
        ? ctx.slackWorker.emailUserByEmail(email, teamId)
        : Promise.resolve(null),
  }),
  slackOpenDirectMessage: procedure({
    args: z.tuple([z.string(), z.string()]),
    response: z.union([
      z.object({
        kind: z.literal("found"),
        channelId: z.string(),
        isMember: z.boolean(),
        isDirectMessage: z.boolean(),
        isGroupDirectMessage: z.boolean(),
        name: z.string().nullable(),
        directMessageUser: z.string().nullable(),
      }),
      z.object({ kind: z.literal("not-found") }),
      z.object({ kind: z.literal("no-credential") }),
    ]),
    run: (ctx, slackUserId: string, teamId: string) =>
      ctx.slackWorker
        ? ctx.slackWorker.openDirectMessageWith(slackUserId, teamId)
        : Promise.resolve({ kind: "no-credential" as const }),
  }),
  slackConversationInfo: procedure({
    args: z.tuple([z.string(), z.string()]),
    response: slackConversationLookupSchema,
    run: (ctx, channelId: string, teamId: string) =>
      ctx.slackWorker
        ? ctx.slackWorker.conversationInfoOf(channelId, teamId)
        : Promise.resolve({ kind: "no-credential" as const }),
  }),
  slackDmPropose: procedure({
    args: z.tuple([slackDmProposeInput]),
    response: z.union([
      z.object({ ok: z.literal(true), text: z.string() }),
      z.object({ ok: z.literal(false), error: z.string() }),
    ]),
    run: (ctx, input: SlackDmProposeInput) =>
      ctx.slackWorker
        ? ctx.slackWorker.proposeChannelAgent(input)
        : Promise.resolve({
            ok: false as const,
            error: "Slack is not connected here.",
          }),
  }),
  slackDmSweep: slackVoid(
    z.tuple([
      z.object({ expired: z.array(z.string()), stranded: z.array(z.string()) }),
    ]),
    (slack, input: { expired: string[]; stranded: string[] }) =>
      slack.reportDmProposals(input),
  ),
  slackNotice: procedure({
    args: z.tuple([
      z.object({
        teamId: z.string(),
        channelId: z.string(),
        fallback: z.string(),
        blocks: z.array(z.record(z.string(), z.unknown())),
      }),
    ]),
    response: z.union([
      z.object({ ok: z.literal(true) }),
      z.object({ ok: z.literal(false), reason: z.string() }),
    ]),
    run: (
      ctx,
      input: {
        teamId: string;
        channelId: string;
        fallback: string;
        blocks: ChannelBlock[];
      },
    ) =>
      ctx.slackWorker
        ? ctx.slackWorker.postNotice(input)
        : Promise.resolve({ ok: false as const, reason: "no-slack" }),
  }),
  slackGrantedScopes: procedure({
    args: z.tuple([z.string()]),
    response: z.array(z.string()).nullable(),
    run: (ctx, teamId: string) =>
      ctx.slackWorker
        ? ctx.slackWorker.grantedScopesOf(teamId)
        : Promise.resolve(null),
  }),
  placeOwnerRequest: procedure({
    args: z.tuple([z.string()]),
    response: z.object({ placed: z.number() }),
    run: (ctx, approvalId: string) =>
      ctx.slackWorker
        ? ctx.slackWorker.placeOwnerRequest(approvalId)
        : Promise.resolve({ placed: 0 }),
  }),
  ownerRequestWaitChanged: slackVoid(
    z.tuple([z.string()]),
    (slack, approvalId: string) => slack.ownerRequestWaitChanged(approvalId),
  ),
  slackWelcome: slackVoid(
    z.tuple([z.string(), z.string(), z.string()]),
    (slack, agentId: string, teamId: string, dmChannelId: string) =>
      slack.welcomeDm(agentId, teamId, dmChannelId),
  ),
  settleOwnerRequest: slackVoid(
    z.tuple([z.string()]),
    (slack, approvalId: string) => slack.settleOwnerRequest(approvalId),
  ),
  ownerRequestSweep: slackVoid(z.tuple([]), (slack) =>
    slack.ownerRequestSweep(),
  ),
  ownerRequestAgentDeleted: slackVoid(
    z.tuple([z.string()]),
    (slack, agentId: string) => slack.ownerRequestAgentDeleted(agentId),
  ),
  placeOwnerQuestion: procedure({
    args: z.tuple([z.string()]),
    response: z.object({ placed: z.number() }),
    run: (ctx, runId: string) =>
      ctx.slackWorker
        ? ctx.slackWorker.placeOwnerQuestion(runId)
        : Promise.resolve({ placed: 0 }),
  }),
  settleOwnerQuestion: slackVoid(
    z.tuple([z.string()]),
    (slack, runId: string) => slack.settleOwnerQuestion(runId),
  ),
  notifyPerson: procedure({
    args: z.tuple([
      z.string(),
      z.object({ slack: z.string(), telegram: z.string().optional() }),
    ]),
    response: z.object({ sent: z.number() }),
    onError: (err, keycloakSub: string, _notice: PersonNotice) => {
      process.stderr.write(
        `[channels] could not notify ${keycloakSub}: ${err instanceof Error ? err.message : String(err)}\n`,
      );
      return { sent: 0 };
    },
    run: async (ctx, keycloakSub: string, notice: PersonNotice) => {
      const inSlack = ctx.slackWorker
        ? await ctx.slackWorker
            .notifyPerson(keycloakSub, notice.slack)
            .catch((err: unknown) => {
              process.stderr.write(
                `[channels] could not notify ${keycloakSub} in Slack: ${err instanceof Error ? err.message : String(err)}\n`,
              );
              return { sent: 0 };
            })
        : { sent: 0 };
      const { telegram } = notice;
      if (inSlack.sent > 0 || telegram === undefined || !ctx.telegramWorker)
        return inSlack;
      return ctx.telegramWorker
        .notifyPerson(keycloakSub, telegram)
        .catch((err: unknown) => {
          process.stderr.write(
            `[channels] could not notify ${keycloakSub} in Telegram: ${err instanceof Error ? err.message : String(err)}\n`,
          );
          return { sent: 0 };
        });
    },
  }),
} satisfies Record<string, ProcedureSpec>;

type RpcMethod = keyof typeof PROCEDURES;

const METHOD_NAMES = Object.keys(PROCEDURES) as [RpcMethod, ...RpcMethod[]];

export const channelRpcRequestSchema = z.object({
  method: z.enum(METHOD_NAMES),
  args: z.array(z.unknown()),
});
export type ChannelRpcRequest = z.infer<typeof channelRpcRequestSchema>;

export function createChannelManager(deps: {
  slackWorker?: SlackWorker;
  telegramWorker?: TelegramWorker;
  rpc?: BusRpc<ChannelRpcRequest, unknown>;
  blobs?: BlobHandoff;
  isLeader?: () => boolean;
}): ChannelManager {
  const { slackWorker, telegramWorker, rpc, blobs } = deps;
  const isLeader = deps.isLeader ?? (() => true);
  const workers: Worker[] = [slackWorker, telegramWorker].filter(
    Boolean,
  ) as Worker[];

  async function stashAttachment(
    attachment: ChannelAttachment,
  ): Promise<ChannelAttachment | { error: string }> {
    if (!blobs)
      return {
        error: "cannot post an attachment from this replica (no handoff)",
      };
    const { data, ...meta } = attachment;
    return {
      ...meta,
      dataKey: await blobs.put(data),
    } as unknown as ChannelAttachment;
  }

  async function restoreAttachment(
    attachment: ChannelAttachment | undefined,
  ): Promise<ChannelAttachment | undefined | { error: string }> {
    const wire = attachment as
      (ChannelAttachment & Partial<WireAttachment>) | undefined;
    if (!wire?.dataKey) return attachment;
    const data = await blobs?.take(wire.dataKey);
    if (!data)
      return {
        error:
          "attachment bytes were not available on the posting replica; retry the send",
      };
    const { dataKey: _key, ...meta } = wire;
    return { ...meta, data };
  }

  const ctx: RpcContext = {
    slackWorker,
    telegramWorker,
    workers,
    restoreAttachment,
  };

  const subscriptions: Subscription[] = [];
  let stopServing: (() => void) | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let generation = 0;

  /**
   * UNIT_BOUNDARY_DESCRIPTION: A transport that fails to start does not cost
   * the lease. Nothing about a provider outage is replica-specific, so handing
   * the lease on would only ping-pong it between replicas that fail the same
   * way — while the transports that did come up go down with each handover.
   * The holder keeps the lease, serves whatever started, and retries the rest
   * on a timer until it stands down. Both the retry and the start itself carry
   * the generation they began in: a stand-down moves it, so a start still in
   * flight neither re-arms the timer nor keeps serving on an ex-leader.
   */
  async function startTransports(generationAtStart: number): Promise<void> {
    if (generationAtStart !== generation) return;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    const attempts: [string, () => Promise<unknown>][] = [];
    if (telegramWorker)
      attempts.push(["telegram", () => telegramWorker.start()]);
    if (slackWorker) attempts.push(["slack", () => slackWorker.connect()]);
    const results = await Promise.allSettled(attempts.map(([, go]) => go()));
    if (generationAtStart !== generation) return;
    const failed = results.flatMap((r, i) =>
      r.status === "rejected" ? [attempts[i]![0]] : [],
    );

    for (const name of failed) {
      process.stderr.write(
        `[channels] ${name} worker start failed, retrying in ${TRANSPORT_RETRY_MS / 1000}s\n`,
      );
    }
    if (failed.length === 0) return;
    retryTimer = setTimeout(
      () => void startTransports(generationAtStart),
      TRANSPORT_RETRY_MS,
    );
    retryTimer.unref?.();
  }

  async function standDown() {
    generation += 1;
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = null;
    stopServing?.();
    stopServing = null;
    const stopped = await Promise.allSettled(workers.map((w) => w.stopAll()));
    const failed = stopped.flatMap((r) =>
      r.status === "rejected" ? [r.reason] : [],
    );
    if (failed.length)
      throw new Error(`channel workers failed to stop: ${failed.join("; ")}`);
  }

  async function dispatch<T>(
    method: RpcMethod,
    args: unknown[],
    local: () => Promise<T>,
  ): Promise<T> {
    if (isLeader() || !rpc) return local();
    return PROCEDURES[method].response.parse(
      await rpc.call({ method, args }),
    ) as T;
  }

  async function dispatchResult<T>(
    method: RpcMethod,
    args: unknown[],
    local: () => Promise<T>,
  ): Promise<T | { error: string }> {
    try {
      return await dispatch(method, args, local);
    } catch (err) {
      return { error: err instanceof Error ? err.message : String(err) };
    }
  }

  subscriptions.push(
    events$()
      .pipe(ofType<SlackConnected>(EventType.SlackConnected))
      .subscribe((event) => {
        if (slackWorker && isLeader()) {
          slackWorker.start(event.agentId);
          void slackWorker
            .notifyClosedBind(event.agentId, event.slackChannelId)
            .catch(() => {});
        }
      }),
  );

  subscriptions.push(
    events$()
      .pipe(ofType<SlackDisconnected>(EventType.SlackDisconnected))
      .subscribe((event) => {
        if (slackWorker && isLeader()) slackWorker.stop(event.agentId);
      }),
  );

  subscriptions.push(
    events$()
      .pipe(ofType<AgentDeleted>(EventType.AgentDeleted))
      .subscribe((event) => {
        if (slackWorker && isLeader()) slackWorker.stop(event.agentId);
      }),
  );

  const rpcFacade = Object.fromEntries(
    (Object.entries(PROCEDURES) as [RpcMethod, ProcedureSpec][]).map(
      ([method, spec]) => {
        const fixedArity =
          spec.attachment !== undefined
            ? spec.attachment.at + 1
            : spec.args instanceof z.ZodTuple && spec.args.def.rest === null
              ? spec.args.def.items.length
              : undefined;
        return [
          spec.facadeName ?? method,
          async (...args: unknown[]) => {
            const callArgs =
              fixedArity === undefined
                ? args
                : Array.from({ length: fixedArity }, (_, i) => args[i]);
            let wireArgs = callArgs;
            if (spec.attachment && !isLeader() && rpc) {
              const { at, required } = spec.attachment;
              const carrier = callArgs[at] as {
                attachment?: ChannelAttachment;
              };
              const rawAttachment = required
                ? carrier.attachment
                : carrier?.attachment;
              if (rawAttachment) {
                const attachment = await stashAttachment(rawAttachment);
                if ("error" in attachment) return attachment;
                wireArgs = [...callArgs];
                wireArgs[at] = { ...carrier, attachment };
              }
            }
            const local = () => spec.run(ctx, ...callArgs);
            const call = match(spec.mode ?? "throw")
              .with("result", () => dispatchResult(method, wireArgs, local))
              .with("void", async () => {
                await dispatch(method, wireArgs, local);
              })
              .with("throw", () => dispatch(method, wireArgs, local))
              .exhaustive();
            return spec.onError
              ? call.catch((err: unknown) => spec.onError!(err, ...callArgs))
              : call;
          },
        ];
      },
    ),
  ) as unknown as Omit<
    ChannelManager,
    | "availableChannels"
    | "telegramBotUsername"
    | "bootstrap"
    | "standDown"
    | "stopAll"
  >;

  return {
    ...rpcFacade,

    availableChannels() {
      return Object.fromEntries(workers.map((w) => [w.type, true]));
    },

    telegramBotUsername(): string | null {
      return telegramWorker?.botUsername() ?? null;
    },

    async bootstrap(channelsByInstance: Map<string, ChannelConfig[]>) {
      const generationAtStart = generation;
      if (rpc) {
        stopServing?.();
        stopServing = rpc.serve(async (req) => {
          const proc = PROCEDURES[req.method];
          if (!proc)
            throw new Error(`unknown channel rpc method ${req.method}`);
          return proc.run(ctx, ...(proc.args.parse(req.args) as never[]));
        });
      }

      await startTransports(generationAtStart);

      for (const [agentId, channels] of channelsByInstance) {
        for (const channel of channels) {
          if (generationAtStart !== generation) return;
          if (channel.type === ChannelType.Slack && slackWorker) {
            await slackWorker.start(agentId);
          }
        }
      }
    },

    standDown,

    async stopAll() {
      for (const sub of subscriptions) sub.unsubscribe();
      await standDown();
    },
  };
}
