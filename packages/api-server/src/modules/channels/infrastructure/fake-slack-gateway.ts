import type { SlackOutboundRecord } from "api-server-api";
import { FileTooLargeError } from "./slack-gateway.js";
import { renderSlackPostText } from "./slack-post-text.js";
import { revisionOf } from "../domain/slack-dm-actions.js";
import type { SlackSender } from "./slack-sender.js";
import type {
  SlackMessageAction,
  SlackMessageReplacement,
  SlackViewSubmission,
  SlackBotJoinedChannelEvent,
  SlackGateway,
  SlackGatewayHandlers,
  SlackMentionEvent,
  SlackMessage,
  SlackMessageDeletedEvent,
  SlackMessageEditedEvent,
  SlackMessageReaction,
  SlackPostMessage,
  SlackFileInfo,
  SlackSessionStoppedEvent,
  SlackSlashCommand,
  SlackUpdateMessage,
  SlackUserInfo,
  SlackEmailUser,
  SlackWorkspace,
} from "./slack-gateway.js";

export const FAKE_WORKSPACE: SlackWorkspace = "";

export interface FakeSlackChannel {
  id: string;
  name: string;
  botIsMember: boolean;
  members?: string[];
  isPrivate?: boolean;
  isGroupDirectMessage?: boolean;
  /* UNIT_BOUNDARY_DESCRIPTION: what Slack says about sharing and archiving;
   * absent is Slack not saying, which the platform reads as unknown. */
  isShared?: boolean | null;
  isArchived?: boolean | null;
  /* UNIT_BOUNDARY_DESCRIPTION: what Slack says about the bot's membership; a
   * spec leaves it out to model an answer Slack did not give. */
  memberKnown?: boolean;
  /* UNIT_BOUNDARY_DESCRIPTION: Slack answered without saying what kind of
   * conversation this is, which a reader that must be sure reads as unknown. */
  kindUnknown?: boolean;
}

export type FiredSlackEvent = Omit<SlackMentionEvent, "teamId" | "sender"> & {
  teamId?: string;
  sender?: SlackSender;
  rawShape?: SlackMentionEvent["rawShape"];
  revision?: string;
};

function firedEvent(input: FiredSlackEvent): SlackMentionEvent | null {
  const sender =
    input.sender ??
    (input.user ? ({ kind: "person", user: input.user } as const) : null);
  if (!sender) return null;
  return {
    ...input,
    sender,
    teamId: input.teamId ?? FAKE_WORKSPACE,
    rawShape:
      input.rawShape ?? (input.files?.length ? ("data" as const) : undefined),
    revision:
      input.revision ??
      (input.rawShape === "data" || input.files?.length
        ? undefined
        : revisionOf(input.text)),
  };
}
export type FiredSlackEdit = Omit<
  SlackMessageEditedEvent,
  "teamId" | "sender" | "message" | "mentionAdded"
> & {
  user?: string;
  sender?: SlackSender;
  teamId?: string;
  message?: SlackMessage;
  mentionAdded?: boolean;
};

function firedEdit(input: FiredSlackEdit): SlackMessageEditedEvent | null {
  const { user, ...edit } = input;
  const sender =
    input.sender ?? (user ? ({ kind: "person", user } as const) : null);
  if (!sender) return null;
  return {
    ...edit,
    sender,
    teamId: input.teamId ?? FAKE_WORKSPACE,
    mentionAdded: input.mentionAdded ?? false,
    message: input.message ?? {
      ts: input.ts,
      text: input.text,
      edited: true,
      ...(sender.kind === "person" ? { user: sender.user } : {}),
      ...(input.threadTs ? { threadTs: input.threadTs } : {}),
    },
  };
}

export type FiredSlackMessageDeleted = Omit<
  SlackMessageDeletedEvent,
  "teamId"
> & { teamId?: string };

export type FiredSlackCommand = Omit<
  SlackSlashCommand,
  "teamId" | "triggerId"
> & {
  teamId?: string;
  triggerId?: string;
};
export type FiredSlackMessageAction = Omit<
  SlackMessageAction,
  "teamId" | "ephemeral"
> & {
  ephemeral?: boolean;
  teamId?: string;
};
export type FiredSlackBotJoin = Omit<SlackBotJoinedChannelEvent, "teamId"> & {
  teamId?: string;
};

export type FiredSlackSessionStop = Omit<
  SlackSessionStoppedEvent,
  "teamId" | "streamingMessageTs"
> & {
  teamId?: string;
  streamingMessageTs?: string[];
};

export interface FakeSlackGateway extends SlackGateway {
  fireMention(event: FiredSlackEvent): Promise<void>;
  fireMessage(event: FiredSlackEvent): Promise<void>;
  fireDirectMessage(event: FiredSlackEvent): Promise<void>;
  fireMessageEdited(event: FiredSlackEdit): Promise<void>;
  fireMessageDeleted(event: FiredSlackMessageDeleted): Promise<void>;
  fireCommand(command: FiredSlackCommand): Promise<string>;
  fireBotJoinedChannel(event: FiredSlackBotJoin): Promise<void>;
  fireViewSubmission(event: SlackViewSubmission): Promise<void>;
  fireMessageAction(event: FiredSlackMessageAction): Promise<void>;
  readCommandMessage(): SlackMessageReplacement | null;
  fireSessionStopped(event: FiredSlackSessionStop): Promise<void>;
  readOutbound(): SlackOutboundRecord[];
  /* UNIT_BOUNDARY_DESCRIPTION: every post as the gateway was called, blocks and
   * metadata included, so a spec can read a card the way Slack receives it. */
  readRawPosts(): SlackPostMessage[];
  readUpdates(): SlackUpdateMessage[];
  resetOutbound(): void;
  setChannels(channels: FakeSlackChannel[], teamId?: string): void;
  addChannelMember(channelId: string, userId: string, teamId?: string): void;
  setHistory(messages: SlackMessage[]): void;
  setMessage(channel: string, message: SlackMessage & { ts: string }): void;
  setThreadedHistory(messages: SlackMessage[]): void;
  setUsers(users: SlackUserInfo[]): void;
  readUserLookups(): string[];
  setEmailUsers(users: SlackEmailUser[]): void;
  readEmailLookups(): string[];
  setGrantedScopes(scopes: string[] | null): void;
  setBotUserId(id: string | null): void;
  setFileBytes(urlPrivate: string, bytes: Buffer): void;
  setFileInfo(info: SlackFileInfo): void;
  setMessageReactions(
    channel: string,
    ts: string,
    reactions: SlackMessageReaction[],
  ): void;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: One page and the cursor that follows it. The
 * paging signal is page state — whether a next cursor exists — never a count of
 * the messages handed back, which the gateway contract forbids inferring from
 * because the thread parent rides along in every page. That repeat is modelled
 * on every page but the first, since a caller folding pages together has to
 * cope with it and would not see the need from a fake that tidied it away.
 */
function isAfter(ts: string | undefined, bound: string, inclusive: boolean) {
  if (ts === undefined) return true;
  const at = Number(ts);
  const floor = Number(bound);
  if (!Number.isFinite(at) || !Number.isFinite(floor)) return true;
  return inclusive ? at >= floor : at > floor;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Models one page of Slack's thread read the way the
 * real API serves it, which was checked against Slack itself. A read given
 * `oldest` starts at the oldest end and returns the first replies after it; a
 * read given `latest`, or no bound at all, starts at the newest end and returns
 * the last replies before it. Either way the page is in the order replies were
 * sent, and the parent comes back first, with the thread's reply count, outside
 * the limit. A fake that started every read at the oldest end is what let a
 * thread's oldest replies pass for its end in every test. Whether a fixture
 * models threads at all is its own explicit choice, never read off its
 * contents: setHistory means the history is the thread, setThreadedHistory
 * means reads are exact.
 */
function threadPageOf(
  history: SlackMessage[],
  args: {
    threadTs: string;
    limit: number;
    oldest?: string;
    latest?: string;
    inclusive?: boolean;
  },
  modelsThreads: boolean,
): { messages: SlackMessage[]; hasMore: boolean } {
  const thread = modelsThreads
    ? history.filter(
        (m) => m.ts === args.threadTs || m.threadTs === args.threadTs,
      )
    : [...history];
  const parent = thread.find((m) => m.ts === args.threadTs);
  const replies = thread.filter((m) => m !== parent);
  const inclusive = args.inclusive ?? false;
  const inRange = replies.filter(
    (m) =>
      (args.oldest === undefined || isAfter(m.ts, args.oldest, inclusive)) &&
      (args.latest === undefined ||
        m.ts === undefined ||
        !isAfter(m.ts, args.latest, !inclusive)),
  );
  const page =
    args.oldest !== undefined
      ? inRange.slice(0, args.limit)
      : inRange.slice(Math.max(inRange.length - args.limit, 0));
  return {
    messages: parent
      ? [{ ...parent, replyCount: replies.length }, ...page]
      : page,
    hasMore: inRange.length > page.length,
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the fake hides a platform card from history and
 * thread reads the way the real gateway does, so a spec that reads either sees
 * what an Agent sees. */
function notPlatformCard(m: SlackMessage): boolean {
  const type = m.metadata?.eventType;
  return type !== "owner_request" && type !== "slack_dm_proposal";
}

function hiddenInThread(m: SlackMessage): boolean {
  return (
    m.threadTs !== undefined &&
    m.threadTs !== m.ts &&
    m.subtype !== "thread_broadcast"
  );
}

function channelWindowOf(
  history: SlackMessage[],
  range: { oldest?: string | undefined; latest?: string | undefined },
  modelsThreads: boolean,
): SlackMessage[] {
  const topLevel = modelsThreads
    ? history.filter((m) => !hiddenInThread(m))
    : [...history];
  const floor = range.oldest === undefined ? null : Number(range.oldest);
  const ceiling = range.latest === undefined ? null : Number(range.latest);
  return topLevel.filter((m) => {
    if (m.ts === undefined) return true;
    const at = Number(m.ts);
    if (!Number.isFinite(at)) return true;
    if (floor !== null && Number.isFinite(floor) && at < floor) return false;
    if (ceiling !== null && Number.isFinite(ceiling) && at >= ceiling)
      return false;
    return true;
  });
}

export function createFakeSlackGateway(): FakeSlackGateway {
  let handlers: SlackGatewayHandlers | null = null;
  const outbound: SlackOutboundRecord[] = [];
  const rawPosts: SlackPostMessage[] = [];
  const updates: SlackUpdateMessage[] = [];
  let commandMessage: SlackMessageReplacement | null = null;
  const channelsByWorkspace = new Map<string, FakeSlackChannel[]>();
  let history: SlackMessage[] = [];
  let modelsThreads = false;
  let users: SlackUserInfo[] = [];
  const userLookups: string[] = [];
  let emailUsers: SlackEmailUser[] = [];
  const emailLookups: string[] = [];
  let nextPostTs = 100000;
  const stagedFiles = new Map<string, string>();
  const fileShares = new Map<string, { channel: string; ts: string }>();
  let nextFileId = 1;
  let grantedScopes: Set<string> | null = null;
  let botUserId: string | null = "U-BOT";
  const messageReactions = new Map<string, SlackMessageReaction[]>();
  const messagesByRef = new Map<string, SlackMessage & { ts: string }>();
  const withOrigin = <T extends SlackMessage>(message: T): T =>
    message.origin === undefined &&
    botUserId !== null &&
    message.user === botUserId
      ? { ...message, origin: "own" }
      : message;
  const fileBytes = new Map<string, Buffer>();
  const fileInfos = new Map<string, SlackFileInfo>();

  function requireHandlers(): SlackGatewayHandlers {
    if (!handlers) {
      throw new Error(
        "fake slack gateway not started — connect a Slack channel first",
      );
    }
    return handlers;
  }

  return {
    async start(h) {
      handlers = h;
      return true;
    },

    async stop() {
      handlers = null;
    },

    async postMessage(args) {
      rawPosts.push(args);
      outbound.push({
        kind: "message",
        teamId: args.teamId,
        channel: args.channel,
        text: args.text,
        ...(args.threadTs !== undefined ? { threadTs: args.threadTs } : {}),
        ...(args.replyBroadcast !== undefined
          ? { replyBroadcast: args.replyBroadcast }
          : {}),
        ...(args.unfurlLinks !== undefined
          ? { unfurlLinks: args.unfurlLinks }
          : {}),
        ...(args.unfurlMedia !== undefined
          ? { unfurlMedia: args.unfurlMedia }
          : {}),
        ...(args.username !== undefined ? { username: args.username } : {}),
        ...(args.iconUrl !== undefined ? { iconUrl: args.iconUrl } : {}),
      });
      const ts = `${Math.floor(Date.now() / 1000)}.${nextPostTs++}`;
      messagesByRef.set(`${args.channel}:${ts}`, {
        ts,
        text: args.text,
        origin: "own",
        ...(botUserId ? { user: botUserId } : {}),
        ...(args.threadTs !== undefined ? { threadTs: args.threadTs } : {}),
        ...(args.blocks ? { blocks: args.blocks } : {}),
        ...(args.metadata ? { metadata: args.metadata } : {}),
      });
      return { ts };
    },

    async updateMessage(args) {
      const key = `${args.channel}:${args.ts}`;
      const message = messagesByRef.get(key);
      if (!message) throw new Error("message_not_found");
      updates.push(args);
      messagesByRef.set(key, {
        ...message,
        text: args.text,
        blocks: args.blocks,
        metadata: args.metadata,
        ...(args.fileIds ? { fileIds: args.fileIds } : {}),
        edited: true,
      });
    },

    async deleteMessage() {
      return true;
    },

    async deleteFile() {},

    async openModal() {},

    async postEphemeral(args) {
      if (!args.user) return;
      outbound.push({
        kind: "ephemeral",
        teamId: args.teamId,
        channel: args.channel,
        user: args.user,
        text: args.text,
        ...(args.threadTs !== undefined ? { threadTs: args.threadTs } : {}),
      });
    },

    async stopStream(args) {
      outbound.push({
        kind: "stream_stop",
        teamId: args.teamId,
        channel: args.channel,
        ts: args.ts,
        ...(args.markdownText !== undefined ? { text: args.markdownText } : {}),
      });
    },

    async setStatus(args) {
      outbound.push({
        kind: "status",
        teamId: args.teamId,
        channel: args.channel,
        threadTs: args.threadTs,
        status: args.status,
      });
    },

    async addReaction(args) {
      outbound.push({
        kind: "reaction",
        teamId: args.teamId,
        channel: args.channel,
        ts: args.ts,
        name: args.name,
      });
    },

    async getThreadReplies(args) {
      const page = threadPageOf(history, args, modelsThreads);
      return {
        ...page,
        messages: page.messages.filter(notPlatformCard).map(withOrigin),
      };
    },

    /* UNIT_BOUNDARY_DESCRIPTION: the real read is `conversations.replies` with
     * `latest=ts, inclusive, limit 1`, whose page carries the thread parent and
     * the newest reply at or before the bound. The fake goes through that same
     * paging when the history models threads, so a spec cannot pass on a map
     * lookup that the real call would not answer the same way. */
    async getMessage(args) {
      const found = messagesByRef.get(`${args.channel}:${args.ts}`);
      if (found) return withOrigin(found);
      if (!modelsThreads || !args.threadTs) return null;
      const page = threadPageOf(
        history,
        { threadTs: args.threadTs, latest: args.ts, inclusive: true, limit: 1 },
        true,
      );
      const hit = page.messages.find((m) => m.ts === args.ts);
      return hit?.ts ? withOrigin({ ...hit, ts: hit.ts }) : null;
    },

    async getChannelHistory(args) {
      const newestFirst = channelWindowOf(
        history,
        { oldest: args.oldest, latest: args.latest },
        modelsThreads,
      ).reverse();
      return {
        messages: newestFirst
          .filter(notPlatformCard)
          .slice(0, args.limit)
          .map(withOrigin),
        hasMore: newestFirst.length > args.limit,
      };
    },

    async reserveFile(args) {
      const fileId = `F${nextFileId++}-${args.filename}`;
      stagedFiles.set(fileId, args.filename);
      return { fileId, uploadUrl: `https://files.fake/${fileId}` };
    },

    async sendFileBytes() {},

    async shareFile(args) {
      if (!args.channelId) return;
      const text = renderSlackPostText({ blocks: args.blocks });
      const ts = `${Math.floor(Date.now() / 1000)}.${nextPostTs++}`;
      fileShares.set(args.fileId, { channel: args.channelId, ts });
      messagesByRef.set(`${args.channelId}:${ts}`, {
        ts,
        text: text ?? "",
        origin: "own",
        ...(botUserId ? { user: botUserId } : {}),
        ...(args.threadTs !== undefined ? { threadTs: args.threadTs } : {}),
        ...(args.blocks ? { blocks: args.blocks } : {}),
        fileIds: [args.fileId],
      });
      outbound.push({
        kind: "upload",
        teamId: args.teamId,
        channelId: args.channelId,
        filename: stagedFiles.get(args.fileId) ?? args.fileId,
        ...(args.threadTs ? { threadTs: args.threadTs } : {}),
        ...(text ? { text } : {}),
      });
    },

    async fileShareTs(fileId, channelId) {
      const share = fileShares.get(fileId);
      return share?.channel === channelId ? share.ts : null;
    },

    async downloadFile(urlPrivate, maxBytes) {
      const bytes = fileBytes.get(urlPrivate);
      if (!bytes) throw new Error(`HTTP 404`);
      if (bytes.byteLength > maxBytes) {
        throw new FileTooLargeError(maxBytes);
      }
      return bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength,
      ) as ArrayBuffer;
    },

    setFileBytes(urlPrivate, bytes) {
      fileBytes.set(urlPrivate, bytes);
    },

    async getFileInfo(fileId) {
      return fileInfos.get(fileId) ?? null;
    },

    setFileInfo(info) {
      fileInfos.set(info.file.id, info);
    },

    async listBotChannels(teamId) {
      return (channelsByWorkspace.get(teamId) ?? [])
        .filter((c) => c.botIsMember)
        .map(({ id, name, isPrivate }) => ({
          id,
          name,
          isPrivate: isPrivate ?? false,
        }));
    },

    async getConversationInfo(channelId, teamId) {
      const channel = (channelsByWorkspace.get(teamId) ?? []).find(
        (c) => c.id === channelId,
      );
      return channel
        ? {
            kind: "found",
            isMember:
              channel.memberKnown === false ? null : channel.botIsMember,
            isDirectMessage: channel.isGroupDirectMessage ?? false,
            isGroupDirectMessage: channel.isGroupDirectMessage ?? false,
            channelKind: channel.kindUnknown
              ? null
              : channel.isGroupDirectMessage
                ? "mpim"
                : "channel",
            name: channel.name,
            directMessageUser: null,
            isShared: channel.isShared === undefined ? false : channel.isShared,
            isArchived:
              channel.isArchived === undefined ? false : channel.isArchived,
          }
        : channelId.startsWith("D-")
          ? {
              kind: "found",
              isMember: true,
              isDirectMessage: true,
              isGroupDirectMessage: false,
              channelKind: "im",
              name: null,
              directMessageUser: channelId.slice("D-".length),
              isShared: false,
              isArchived: false,
            }
          : { kind: "not-found" };
    },

    async listConversationMembers(channelId, teamId) {
      const channel = (channelsByWorkspace.get(teamId) ?? []).find(
        (c) => c.id === channelId,
      );
      if (!channel?.members) return null;
      return [...channel.members];
    },

    async listSharedChannels(userId, teamId) {
      return (channelsByWorkspace.get(teamId) ?? [])
        .filter((c) => c.botIsMember && (c.members ?? []).includes(userId))
        .map((c) => c.id);
    },

    async getUserInfo(userId) {
      userLookups.push(userId);
      return users.find((u) => u.id === userId) ?? null;
    },

    /* UNIT_BOUNDARY_DESCRIPTION: The fake answers with what a test configured,
     * not with a filtered result: a mismatch of mailbox, workspace or
     * organization must reach the caller's own refusals instead of being
     * tidied away here. */
    async lookupUserByEmail(email, teamId) {
      emailLookups.push(`${teamId}|${email}`);
      return emailUsers[0] ?? null;
    },

    async getMessageReactions(channel, ts) {
      return messageReactions.get(`${channel}:${ts}`) ?? null;
    },

    async getPermalink(channel, ts) {
      return `https://fake-workspace.slack.com/archives/${channel}/p${ts.replace(".", "")}`;
    },

    async openDirectMessage(userId) {
      return `D-${userId}`;
    },

    async fireMention(input) {
      const event = firedEvent(input);
      if (event) await requireHandlers().onMention(event);
    },

    async fireMessage(input) {
      const event = firedEvent(input);
      if (event) await requireHandlers().onMessage(event);
    },

    async fireMessageDeleted(input) {
      await requireHandlers().onMessageDeleted({
        ...input,
        teamId: input.teamId ?? FAKE_WORKSPACE,
      });
    },

    async fireMessageEdited(input) {
      const event = firedEdit(input);
      if (event) await requireHandlers().onMessageEdited(event);
    },

    async fireViewSubmission(event) {
      await requireHandlers().onViewSubmission(event);
    },

    async fireMessageAction(input) {
      const teamId = input.teamId ?? FAKE_WORKSPACE;
      await requireHandlers().onMessageAction(
        {
          ...input,
          ephemeral: input.ephemeral ?? true,
          teamId,
        },
        async (message) => {
          commandMessage = message;
        },
        async (text) => {
          outbound.push({
            kind: "ephemeral",
            teamId,
            channel: input.channelId,
            user: input.userId,
            text,
          });
        },
      );
    },

    readCommandMessage() {
      return commandMessage;
    },

    async fireSessionStopped(input) {
      await requireHandlers().onSessionStopped({
        ...input,
        streamingMessageTs: input.streamingMessageTs ?? [],
        teamId: input.teamId ?? FAKE_WORKSPACE,
      });
    },

    async fireBotJoinedChannel(input) {
      await requireHandlers().onBotJoinedChannel({
        ...input,
        teamId: input.teamId ?? FAKE_WORKSPACE,
      });
    },

    async fireDirectMessage(input) {
      const event = firedEvent(input);
      if (event) await requireHandlers().onDirectMessage(event);
    },

    async fireCommand(input) {
      const command: SlackSlashCommand = {
        ...input,
        teamId: input.teamId ?? FAKE_WORKSPACE,
        triggerId: input.triggerId ?? "fake-trigger",
      };
      let ackText = "";
      await requireHandlers().onCommand(
        command,
        async (response) => {
          ackText = response?.text ?? "";
          if (response?.blocks)
            commandMessage = { text: response.text, blocks: response.blocks };
        },
        async (text, blocks) => {
          if (blocks) commandMessage = { text, blocks };
          outbound.push({
            kind: "ephemeral",
            teamId: command.teamId,
            channel: command.channelId,
            user: command.userId,
            text,
          });
        },
      );
      return ackText;
    },

    readUpdates() {
      return [...updates];
    },

    readOutbound() {
      return [...outbound];
    },

    readRawPosts() {
      return [...rawPosts];
    },

    resetOutbound() {
      outbound.length = 0;
      rawPosts.length = 0;
    },

    setChannels(next, teamId = "") {
      channelsByWorkspace.set(teamId, [...next]);
    },

    addChannelMember(channelId, userId, teamId = "") {
      const channels = channelsByWorkspace.get(teamId) ?? [];
      const channel = channels.find((c) => c.id === channelId) ?? {
        id: channelId,
        name: channelId,
        botIsMember: true,
      };
      const members = [...new Set([...(channel.members ?? []), userId])];
      channelsByWorkspace.set(teamId, [
        ...channels.filter((c) => c.id !== channelId),
        { ...channel, members },
      ]);
    },

    setHistory(next) {
      history = [...next];
      modelsThreads = false;
    },

    setMessage(channel, message) {
      messagesByRef.set(`${channel}:${message.ts}`, message);
    },

    setThreadedHistory(next) {
      history = [...next];
      modelsThreads = true;
    },

    setUsers(next) {
      users = [...next];
    },

    readUserLookups() {
      return [...userLookups];
    },

    setEmailUsers(next) {
      emailUsers = [...next];
    },

    readEmailLookups() {
      return [...emailLookups];
    },

    async getGrantedScopes() {
      return grantedScopes;
    },

    async getBotUserId() {
      return botUserId;
    },

    setGrantedScopes(scopes) {
      grantedScopes = scopes ? new Set(scopes) : null;
    },

    setBotUserId(id) {
      botUserId = id;
    },

    setMessageReactions(channel, ts, reactions) {
      messageReactions.set(`${channel}:${ts}`, [...reactions]);
    },
  };
}
