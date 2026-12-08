import type { SlackConversationLabel } from "api-server-api";
import type { SlackPostOrigin } from "./slack-post-origin.js";
import type { SlackSender } from "./slack-sender.js";
import type { SlackDmRawShape } from "../domain/slack-dm-actions.js";

export interface SlackImageFile {
  id: string;
  name: string;
  mimetype: string;
  url_private: string;
  size: number;
}

export interface SlackFileInfo {
  file: SlackImageFile;
  uploader: string | null;
  sharedIn: string[];
}

export class FileTooLargeError extends Error {
  constructor(public readonly maxBytes: number) {
    super(`file is larger than ${maxBytes} bytes`);
    this.name = "FileTooLargeError";
  }
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The Slack workspace a call acts for, by its team
 * id. Every outbound call names one, and a workspace with no install row —
 * including the empty string, which Slack never sends — resolves to no
 * credential.
 */
export type SlackWorkspace = string;

export interface SlackMentionEvent {
  user?: string;
  sender: SlackSender;
  channel: string;
  ts: string;
  threadTs?: string;
  text: string;
  files?: SlackImageFile[];
  teamId: SlackWorkspace;
  channelType?: string;
  /* UNIT_BOUNDARY_DESCRIPTION: what the raw Slack event was, classified before
   * its text was flattened, and the revision of that raw text. Both are absent
   * for an event the platform made itself, such as a card click or a replayed
   * DM, which is never a fresh typed message. */
  rawShape?: SlackDmRawShape;
  revision?: string;
}

export interface SlackSlashCommand {
  text: string;
  userId: string;
  channelId: string;
  channelName?: string;
  teamId: SlackWorkspace;
  triggerId: string;
}

export type SlackChannelMessageEvent = SlackMentionEvent;

/**
 * UNIT_BOUNDARY_DESCRIPTION: A post whose text someone changed after it was
 * sent. It names the post by its own send time, not the time of the edit,
 * carries the text as it reads now, the post as a later history read would
 * return it, and whether the edit is what first tagged the bot.
 */
export interface SlackMessageEditedEvent {
  sender: SlackSender;
  channel: string;
  channelType?: string;
  teamId: SlackWorkspace;
  ts: string;
  threadTs?: string;
  text: string;
  message: SlackMessage;
  mentionAdded: boolean;
  files?: SlackImageFile[];
}

export interface SlackMessageDeletedEvent {
  channel: string;
  channelType?: string;
  ts: string;
  teamId: SlackWorkspace;
}

export type SlackAck = (response?: {
  text: string;
  blocks?: SlackBlock[];
}) => Promise<void>;

export type SlackRespond = (
  text: string,
  blocks?: SlackBlock[],
) => Promise<void>;

/**
 * UNIT_BOUNDARY_DESCRIPTION: What an interaction with an element of a post
 * carries beyond the element's identifier: the post and its thread, the
 * moment of the interaction, and what the person did. A button gives its
 * label. Any other element gives its own state, as Slack sends it. `fields`
 * is the state of every stateful element of the post at that moment, which
 * is how the values of a form reach the app when its button is clicked.
 */
export interface SlackClickedPost {
  ts: string;
  threadTs?: string;
  clickedAt: string;
  elementType: string;
  label?: string;
  changed?: Record<string, unknown>;
  fields?: Record<string, unknown>;
}

export interface SlackMessageAction {
  actionId: string;
  value: string;
  ephemeral: boolean;
  userId: string;
  channelId: string;
  channelName?: string;
  teamId: SlackWorkspace;
  post?: SlackClickedPost;
}

export interface SlackMessageReplacement {
  text: string;
  blocks: SlackBlock[];
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: Puts new content in place of the message a
 * clicked button sits in, or removes that message when given null. It goes
 * through the response URL Slack sends with the click, so it works on an
 * ephemeral message, which no other call can change.
 */
export type SlackReplaceMessage = (
  message: SlackMessageReplacement | null,
) => Promise<void>;

/**
 * UNIT_BOUNDARY_DESCRIPTION: Answers the person who clicked a button with a
 * message only they see, through the response URL Slack sends with the
 * click, and leaves the clicked message as it is.
 */
export type SlackPrivateReply = (text: string) => Promise<void>;

export type SlackTokenResolver = (
  teamId: SlackWorkspace,
) => Promise<string | null>;

export interface SlackBotJoinedChannelEvent {
  channel: string;
  inviter?: string;
  teamId: SlackWorkspace;
}

export interface SlackSessionStoppedEvent {
  channel: string;
  threadTs: string;
  user: string;
  streamingMessageTs: string[];
  teamId: SlackWorkspace;
}

export interface SlackGatewayHandlers {
  onMention: (event: SlackMentionEvent) => Promise<void>;
  onCommand: (
    command: SlackSlashCommand,
    ack: SlackAck,
    respond: SlackRespond,
  ) => Promise<void>;
  onMessage: (event: SlackChannelMessageEvent) => Promise<void>;
  onDirectMessage: (event: SlackChannelMessageEvent) => Promise<void>;
  onMessageEdited: (event: SlackMessageEditedEvent) => Promise<void>;
  /* UNIT_BOUNDARY_DESCRIPTION: a message someone deleted. Slack sends it on the
   * message subscription this app already holds for DMs, so nothing here needs
   * a new scope or a manifest change. */
  onMessageDeleted: (event: SlackMessageDeletedEvent) => Promise<void>;
  onBotJoinedChannel: (event: SlackBotJoinedChannelEvent) => Promise<void>;
  onViewSubmission: (event: SlackViewSubmission) => Promise<void>;
  onMessageAction: (
    event: SlackMessageAction,
    replace: SlackReplaceMessage,
    reply: SlackPrivateReply,
  ) => Promise<void>;
  onSessionStopped: (event: SlackSessionStoppedEvent) => Promise<void>;
}

export interface SlackViewSubmission {
  callbackId: string;
  privateMetadata: string;
  userId: string;
  teamId: SlackWorkspace;
  inputs: Record<string, string>;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: One page of a thread read, together with whether
 * the messenger had more to give. Slack serves the page from whichever end the
 * read names: given `oldest`, the oldest replies after it; given `latest` or no
 * bound at all, the newest replies before it, so the next page of a read with
 * no bound is older, not newer. Slack's reference suggests every read starts
 * at the oldest end, and it does not. Replies in a page are in the order they
 * were sent. The thread parent comes back in every page, carries the thread's
 * reply count, and does not count towards the limit. Callers that record how
 * far they have read must not infer that from the row count; the adapter
 * reports it from the messenger's own paging signal instead.
 */
export interface SlackThreadRead {
  messages: SlackMessage[];
  hasMore: boolean;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: A channel read together with whether the messenger
 * had more to give. Messages come back newest first, the order Slack's channel
 * history uses, so a caller that wants them in the order they were sent
 * reverses them itself. The paging signal matters for the same reason it does
 * on a thread read: a caller that records how far it has read must not treat a
 * capped window as the whole channel.
 */
export interface SlackChannelRead {
  messages: SlackMessage[];
  hasMore: boolean;
}

export interface SlackMessageMetadata {
  eventType: string;
  payload: Record<string, unknown>;
}

export interface SlackMessage {
  ts?: string;
  user?: string;
  text?: string;
  blocks?: SlackBlock[];
  edited?: boolean;
  threadTs?: string;
  replyCount?: number;
  latestReplyTs?: string;
  subtype?: string;
  botId?: string;
  botName?: string;
  origin?: SlackPostOrigin;
  metadata?: SlackMessageMetadata;
  fileIds?: string[];
  attachments?: SlackImageFile[];
}

export type SlackBlock = Record<string, unknown>;

export interface SlackReservedFile {
  fileId: string;
  uploadUrl: string;
}

export interface SlackPostMessage {
  channel: string;
  text: string;
  threadTs?: string;
  blocks?: SlackBlock[];
  replyBroadcast?: boolean;
  teamId: SlackWorkspace;
  unfurlLinks?: boolean;
  unfurlMedia?: boolean;
  username?: string;
  iconUrl?: string;
  metadata?: SlackMessageMetadata;
}

export interface SlackUpdateMessage {
  channel: string;
  ts: string;
  text: string;
  blocks: SlackBlock[];
  metadata: SlackMessageMetadata;
  fileIds?: string[];
  teamId: SlackWorkspace;
}

export interface SlackPostEphemeral {
  channel: string;
  user: string;
  threadTs?: string;
  text: string;
  blocks?: SlackBlock[];
  teamId: SlackWorkspace;
  username?: string;
  iconUrl?: string;
}

export interface SlackStopStream {
  channel: string;
  ts: string;
  markdownText?: string;
  blocks?: SlackBlock[];
  teamId: SlackWorkspace;
}

export interface SlackSetStatus {
  channel: string;
  threadTs: string;
  status: string;
  teamId: SlackWorkspace;
}

export interface SlackChannelInfo {
  id: string;
  name: string;
  isPrivate: boolean;
}

export type SlackChannelKind = "im" | "mpim" | "channel";

export interface SlackConversationInfo {
  /* UNIT_BOUNDARY_DESCRIPTION: whether the bot is in the conversation; null is
   * Slack not saying, which a caller that must be sure reads as unknown rather
   * than as "invite the app". */
  isMember: boolean | null;
  isDirectMessage: boolean;
  isGroupDirectMessage: boolean;
  /* UNIT_BOUNDARY_DESCRIPTION: what kind of conversation Slack said this is:
   * `im` by its own IM flag, `mpim` by its group-DM flag, `channel` by its
   * channel flag, and null when Slack stated none of them, which a reader that
   * must be sure treats as unknown rather than as a channel. */
  channelKind: SlackChannelKind | null;
  name: string | null;
  directMessageUser: string | null;
  /* UNIT_BOUNDARY_DESCRIPTION: whether Slack says this conversation is shared
   * with another organization. Only `false`, said by Slack's own summary flag,
   * is evidence that it is not; anything else is null, which a caller that must
   * be sure reads as a refusal rather than as "not shared". */
  isShared: boolean | null;
  /* UNIT_BOUNDARY_DESCRIPTION: whether Slack says the conversation is archived.
   * Null is Slack not saying, which a caller that must be sure reads as unknown
   * rather than as active. */
  isArchived: boolean | null;
}

export type SlackConversationLookup =
  | ({ kind: "found" } & SlackConversationInfo)
  | { kind: "not-found" }
  | { kind: "no-credential" };

export interface SlackConversationRef {
  channelId: string;
  teamId: SlackWorkspace;
}

export interface SlackLabelledConversation extends SlackConversationRef {
  label: SlackConversationLabel | null;
}

export interface SlackUserInfo {
  id: string;
  username?: string;
  realName?: string;
  displayName?: string;
  title?: string;
  pronouns?: string;
  email?: string;
  timezone?: string;
  timezoneLabel?: string;
  statusText?: string;
  statusEmoji?: string;
  isBot?: boolean;
  isDeleted?: boolean;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: A Slack person found by their mailbox, with the
 * evidence that says whether that mailbox is a trustworthy identity for them at
 * all. Slack reports no single "trusted" flag, so every way a person can stand
 * outside a workspace's own membership is carried here for the caller to
 * refuse: the workspace Slack attributes them to (never the one we asked
 * about), the ones an enterprise says they belong to, and the guest and
 * external markers. A marker Slack did not report is `null` — unknown, not
 * false — and the adapter answers nothing at all when the payload leaves a
 * membership fact out.
 */
export interface SlackEmailUser {
  id: string;
  teamId: string;
  enterpriseId: string | null;
  enterpriseTeams: string[] | null;
  enterpriseIsGuest: boolean | null;
  email: string;
  deleted: boolean;
  isBot: boolean;
  isAppUser: boolean;
  isRestricted: boolean;
  isUltraRestricted: boolean;
  isStranger: boolean | null;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The Slack organization a workspace belongs to, as
 * the install record holds it: an id for a workspace in one, the empty string
 * for a workspace the handshake said stands alone, and null when nothing
 * recorded one — a token imported from Helm, or an install older than the
 * column. A pairing compares it and refuses when it is unknown or differs from
 * the organization Slack reports for the person.
 */
export interface SlackWorkspaceIdentity {
  teamId: SlackWorkspace;
  enterpriseId: string | null;
}

export interface SlackMessageReaction {
  name: string;
  count: number;
  users: string[];
}

export interface SlackGateway {
  start(handlers: SlackGatewayHandlers): Promise<boolean>;
  stop(): Promise<void>;
  postMessage(args: SlackPostMessage): Promise<{ ts: string } | null>;
  /** UNIT_BOUNDARY_DESCRIPTION: replace the text, blocks and metadata of a
   *  message this bot posted, and its files when fileIds is set. Slack keeps
   *  the message's send time, its thread, and its sender name and icon; a
   *  refusal is thrown with Slack's own error code. */
  updateMessage(args: SlackUpdateMessage): Promise<void>;
  deleteMessage(
    channel: string,
    ts: string,
    teamId: SlackWorkspace,
  ): Promise<boolean>;
  deleteFile(fileId: string, teamId: SlackWorkspace): Promise<void>;
  openModal(args: {
    triggerId: string;
    view: SlackBlock;
    teamId: SlackWorkspace;
  }): Promise<void>;
  postEphemeral(args: SlackPostEphemeral): Promise<void>;
  stopStream(args: SlackStopStream): Promise<void>;
  setStatus(args: SlackSetStatus): Promise<void>;
  addReaction(args: {
    channel: string;
    ts: string;
    name: string;
    teamId: SlackWorkspace;
  }): Promise<void>;
  getThreadReplies(args: {
    channel: string;
    threadTs: string;
    limit: number;
    oldest?: string;
    latest?: string;
    inclusive?: boolean;
    teamId: SlackWorkspace;
  }): Promise<SlackThreadRead>;
  getChannelHistory(args: {
    channel: string;
    limit: number;
    oldest?: string;
    latest?: string;
    teamId: SlackWorkspace;
  }): Promise<SlackChannelRead>;
  getMessage(args: {
    channel: string;
    ts: string;
    threadTs?: string;
    teamId: SlackWorkspace;
  }): Promise<(SlackMessage & { ts: string }) | null>;
  reserveFile(args: {
    filename: string;
    length: number;
    teamId: SlackWorkspace;
  }): Promise<SlackReservedFile>;
  sendFileBytes(args: {
    reserved: SlackReservedFile;
    file: Buffer;
    filename: string;
    teamId: SlackWorkspace;
  }): Promise<void>;
  shareFile(args: {
    fileId: string;
    filename: string;
    title?: string;
    username?: string;
    iconUrl?: string;
    channelId?: string;
    threadTs?: string;
    blocks?: SlackBlock[];
    teamId: SlackWorkspace;
  }): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: the send time of the message that shares a
   *  file in a channel, or null while Slack has not recorded the share yet:
   *  sharing a file answers before the message is known. */
  fileShareTs(
    fileId: string,
    channelId: string,
    teamId: SlackWorkspace,
  ): Promise<string | null>;
  downloadFile(
    urlPrivate: string,
    maxBytes: number,
    teamId: SlackWorkspace,
  ): Promise<ArrayBuffer>;
  listBotChannels(teamId: SlackWorkspace): Promise<SlackChannelInfo[]>;
  /* UNIT_BOUNDARY_DESCRIPTION: every member of one conversation in one
   * workspace, read page by page with that workspace's own bot token, so a
   * membership check names the exact person the caller asks about instead of
   * any identity the owner has anywhere. Null is Slack not answering, which is
   * not evidence of anything and so no membership. */
  listConversationMembers(
    channelId: string,
    teamId: SlackWorkspace,
  ): Promise<string[] | null>;
  getConversationInfo(
    channelId: string,
    teamId: SlackWorkspace,
  ): Promise<SlackConversationLookup>;
  listSharedChannels(userId: string, teamId: SlackWorkspace): Promise<string[]>;
  getUserInfo(
    userId: string,
    teamId: SlackWorkspace,
  ): Promise<SlackUserInfo | null>;
  lookupUserByEmail(
    email: string,
    teamId: SlackWorkspace,
  ): Promise<SlackEmailUser | null>;
  getMessageReactions(
    channel: string,
    ts: string,
    teamId: SlackWorkspace,
  ): Promise<SlackMessageReaction[] | null>;
  getFileInfo(
    fileId: string,
    teamId: SlackWorkspace,
  ): Promise<SlackFileInfo | null>;
  openDirectMessage(userId: string, teamId: SlackWorkspace): Promise<string>;
  getPermalink(
    channel: string,
    ts: string,
    teamId: SlackWorkspace,
  ): Promise<string | null>;
  getGrantedScopes(teamId: SlackWorkspace): Promise<Set<string> | null>;
  getBotUserId(teamId: SlackWorkspace): Promise<string | null>;
}
