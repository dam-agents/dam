import type { SlackOutboundRecord } from "api-server-api";
import { FileTooLargeError } from "./slack-gateway.js";
import { renderSlackPostText } from "./slack-post-text.js";
import type { SlackSender } from "./slack-sender.js";
import type {
  SlackBlock,
  SlackHomeOpenedEvent,
  SlackMessageAction,
  SlackMessageReplacement,
  SlackViewSubmission,
  SlackBotJoinedChannelEvent,
  SlackGateway,
  SlackGatewayHandlers,
  SlackMentionEvent,
  SlackMessage,
  SlackMessageEditedEvent,
  SlackMessageReaction,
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
}

export type FiredSlackEvent = Omit<SlackMentionEvent, "teamId" | "sender"> & {
  teamId?: string;
  sender?: SlackSender;
};

function firedEvent(input: FiredSlackEvent): SlackMentionEvent | null {
  const sender =
    input.sender ??
    (input.user ? ({ kind: "person", user: input.user } as const) : null);
  if (!sender) return null;
  return { ...input, sender, teamId: input.teamId ?? FAKE_WORKSPACE };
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
  fireCommand(command: FiredSlackCommand): Promise<string>;
  fireBotJoinedChannel(event: FiredSlackBotJoin): Promise<void>;
  fireViewSubmission(event: SlackViewSubmission): Promise<void>;
  fireMessageAction(event: FiredSlackMessageAction): Promise<void>;
  fireHomeOpened(event: {
    teamId?: string;
    userId: string;
    /* UNIT_BOUNDARY_DESCRIPTION: the conversation Slack names for the open; null
     * stands for a client that omits it. */
    channel?: string | null;
  }): Promise<void>;
  fireHomeAction(input: {
    actionId: string;
    userId: string;
    teamId?: string;
  }): Promise<void>;
  readHomeViews(): { teamId: string; userId: string; view: SlackBlock }[];
  refuseHome(code: string | null): void;
  readDirectMessageOpens(): string[];
  refuseOpenDirectMessage(code: string | null): void;
  readCommandMessage(): SlackMessageReplacement | null;
  fireSessionStopped(event: FiredSlackSessionStop): Promise<void>;
  readOutbound(): SlackOutboundRecord[];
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
  sentFiles(): { filename: string; bytes: Buffer }[];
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
  const sentFiles: { filename: string; bytes: Buffer }[] = [];
  const fileShares = new Map<string, { channel: string; ts: string }>();
  let nextFileId = 1;
  let grantedScopes: Set<string> | null = null;
  let botUserId: string | null = "U-BOT";
  const messageReactions = new Map<string, SlackMessageReaction[]>();
  const homeViews: { teamId: string; userId: string; view: SlackBlock }[] = [];
  let homeRefusal: string | null = null;
  const directMessageOpens: string[] = [];
  let directMessageRefusal: string | null = null;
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

    async publishHome(args) {
      if (homeRefusal) {
        throw Object.assign(new Error(homeRefusal), {
          data: { error: homeRefusal },
        });
      }
      homeViews.push({ ...args });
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
      return { ...page, messages: page.messages.map(withOrigin) };
    },

    async getMessage(args) {
      const found = messagesByRef.get(`${args.channel}:${args.ts}`);
      return found ? withOrigin(found) : null;
    },

    async getChannelHistory(args) {
      const newestFirst = channelWindowOf(
        history,
        { oldest: args.oldest, latest: args.latest },
        modelsThreads,
      ).reverse();
      return {
        messages: newestFirst.slice(0, args.limit).map(withOrigin),
        hasMore: newestFirst.length > args.limit,
      };
    },

    async reserveFile(args) {
      const fileId = `F${nextFileId++}-${args.filename}`;
      stagedFiles.set(fileId, args.filename);
      return { fileId, uploadUrl: `https://files.fake/${fileId}` };
    },

    async sendFileBytes({ file, filename }) {
      if (Buffer.isBuffer(file)) {
        sentFiles.push({ filename, bytes: file });
        return;
      }
      const opened = await file();
      try {
        const bytes = await new Response(opened.body).arrayBuffer();
        sentFiles.push({ filename, bytes: Buffer.from(bytes) });
      } finally {
        opened.close();
      }
    },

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

    async openFile(file) {
      const bytes = fileBytes.get(file.url_private);
      if (!bytes) throw new Error(`HTTP 404`);
      return bytes.byteLength === file.size
        ? {
            body: new Blob([new Uint8Array(bytes)]).stream(),
            sizeBytes: file.size,
            close: () => {},
          }
        : null;
    },

    sentFiles: () => sentFiles,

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
            isMember: channel.botIsMember,
            isDirectMessage: channel.isGroupDirectMessage ?? false,
            isGroupDirectMessage: channel.isGroupDirectMessage ?? false,
            name: channel.name,
            directMessageUser: null,
          }
        : channelId.startsWith("D-")
          ? {
              kind: "found",
              isMember: true,
              isDirectMessage: true,
              isGroupDirectMessage: false,
              name: null,
              directMessageUser: channelId.slice("D-".length),
            }
          : { kind: "not-found" };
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
      directMessageOpens.push(userId);
      if (directMessageRefusal) throw new Error(directMessageRefusal);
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

    async fireHomeOpened(input) {
      const channel =
        input.channel === undefined ? `D-${input.userId}` : input.channel;
      const event: SlackHomeOpenedEvent = {
        teamId: input.teamId ?? FAKE_WORKSPACE,
        userId: input.userId,
        ...(channel === null ? {} : { channel }),
      };
      await requireHandlers().onHomeOpened(event);
    },

    async fireHomeAction(input) {
      await requireHandlers().onHomeAction({
        actionId: input.actionId,
        userId: input.userId,
        teamId: input.teamId ?? FAKE_WORKSPACE,
      });
    },

    readHomeViews() {
      return [...homeViews];
    },

    refuseHome(code) {
      homeRefusal = code;
    },

    readDirectMessageOpens() {
      return [...directMessageOpens];
    },

    refuseOpenDirectMessage(code) {
      directMessageRefusal = code;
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

    resetOutbound() {
      outbound.length = 0;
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
