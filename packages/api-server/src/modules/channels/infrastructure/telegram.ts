import type { TtlStore } from "../../../core/ttl-store.js";
import { createTtlMap } from "../../../core/ttl-map.js";
import {
  createPostEditRateLimit,
  EMPTY_POST_EDIT,
  tooManyPostEdits,
} from "../domain/post-edit-rate-limit.js";
import {
  annotateSpan,
  inBackgroundSpan,
} from "../../../core/background-span.js";
import type { ChannelTurnAttendance } from "../../../core/turn-attendance.js";
import {
  Actions,
  Card,
  CardText,
  Chat,
  LinkButton,
  type Adapter,
  type Logger as ChatLogger,
  type LogLevel,
  type CardElement,
  type FileUpload,
  type PostableCard,
  type Thread,
  type StateAdapter,
} from "chat";
import {
  ChannelType,
  SessionType,
  type AgentsService,
  type SessionChoiceSlots,
} from "api-server-api";
import { TelegramAdapter } from "@chat-adapter/telegram";
import {
  linkOutboundArtifacts,
  type LinkOutboundArtifacts,
} from "./outbound-artifact-links.js";
import type {
  ChannelCard,
  ChannelWorker,
  ChannelSendResult,
  PostEdit,
  PostMessageOptions,
} from "../services/worker-contract.js";
import {
  channelBlockLinkButtons,
  type ChannelLinkButton,
} from "../domain/channel-blocks.js";
import {
  AcpSessionLoadError,
  pairFields,
  type AcpClientFactory,
} from "../../../core/acp-client.js";
import type { ChannelPair } from "./channel-profile.js";
import { match } from "ts-pattern";
import { classifyTurnFailure } from "./turn-failure-copy.js";
import {
  lookUpProviderOutage,
  telegramProviderOutageCopy,
  type ChannelProviderOutage,
} from "./provider-outage-copy.js";
import { getLogger } from "../../../core/logger.js";
import { fixedTextLogger } from "./sdk-logs.js";
import { channelDeny } from "./channel-authz.js";
import { securityLog } from "../../../core/security-log.js";
import {
  isAgentStoppedError,
  isTelegramPrivateChat,
  telegramChatOf,
} from "../../agents/index.js";
import { OUTBOUND_TOOL_PREFIX } from "../../../core/platform-mcp.js";
import { channelNetworkAccessGuidance } from "./network-access-copy.js";
import { channelOwnerGuidance, type ChannelOwner } from "./owner-copy.js";
import { channelPermissionCheckGuidance } from "./permission-check-copy.js";
import {
  spendHoldUserCopy,
  telegramResetTime,
  type ChannelSpendHold,
} from "./spend-hold-copy.js";
import {
  createConversationQueue,
  getOrCreateQueue,
  steerChannelTurn,
  type ConversationQueue,
} from "./conversation-queue.js";
import {
  buildAuthorizeUrl,
  generatePkce,
  type KeycloakOAuthConfig,
} from "./identity-oauth.js";
import type { TelegramOAuthPending } from "./telegram-flows.js";
import {
  EventType,
  emit as defaultEmit,
  type DomainEvent,
  type TurnOutcome,
} from "../../../events.js";

type TelegramPendingMessage = {
  text: string;
  author: TelegramInboundMessage["author"];
  thread: ThreadLike;
  ambient: boolean;
};

export interface TelegramConversationsPort {
  findAgentByConversation(conversationId: string): Promise<{
    agentId: string;
    authorizedBy: string;
    ambient: boolean;
  } | null>;
  bind(
    conversationId: string,
    agentId: string,
    authorizedBy: string,
  ): Promise<"bound" | "conflict">;
  listByAgent(
    agentId: string,
  ): Promise<({ conversationId: string } & SessionChoiceSlots)[]>;
  unbind(conversationId: string): Promise<void>;
  setAmbient(conversationId: string, ambient: boolean): Promise<void>;
}

export interface TelegramOwnerChatsPort {
  listAuthorizedBy(
    keycloakSub: string,
  ): Promise<{ conversationId: string; agentId: string }[]>;
}

export interface ChannelConversation extends Partial<SessionChoiceSlots> {
  id: string;
  title: string;
}

export interface TelegramWorker extends ChannelWorker {
  type: ChannelType.Telegram;
  start(): Promise<void>;
  resolveIdentity(): Promise<void>;
  botUsername(): string | null;
  listConversations(agentId: string): Promise<ChannelConversation[]>;
  postMessage(
    agentId: string,
    text: string,
    options?: PostMessageOptions,
  ): Promise<ChannelSendResult>;
  editPost(agentId: string, edit: PostEdit): Promise<ChannelSendResult>;
}

/* UNIT_BOUNDARY_DESCRIPTION: Telegram's own description of a refusal names the
 * chat, the message or the token it refused, so a failed call reports one of
 * the adapter's codes in this platform's words. A failure with no such code is
 * one this platform has no name for. */
const TELEGRAM_REFUSAL_COPY = new Map<string, string>([
  ["AUTH_FAILED", "the bot's token was refused"],
  ["PERMISSION_DENIED", "the bot may not post in this chat"],
  ["NOT_FOUND", "the chat or message was not found"],
  ["VALIDATION_ERROR", "the request was refused"],
  ["RATE_LIMITED", "the bot is being rate limited"],
  ["NETWORK_ERROR", "the Bot API could not be reached"],
]);

export function telegramRefusal(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  return (
    (typeof code === "string" ? TELEGRAM_REFUSAL_COPY.get(code) : undefined) ??
    "the request failed"
  );
}

async function isTelegramChatAdmin(
  botToken: string,
  chatId: string,
  userId: string,
): Promise<boolean> {
  const url = `https://api.telegram.org/bot${botToken}/getChatMember?chat_id=${encodeURIComponent(chatId)}&user_id=${encodeURIComponent(userId)}`;
  try {
    const res = await fetch(url);
    if (!res.ok) return false;
    const data = (await res.json()) as {
      ok: boolean;
      result?: { status: string };
    };
    if (!data.ok || !data.result) return false;
    return (
      data.result.status === "creator" || data.result.status === "administrator"
    );
  } catch {
    return false;
  }
}

async function fetchTelegramChatTitle(
  botToken: string,
  chatId: string,
): Promise<string> {
  const url = `https://api.telegram.org/bot${botToken}/getChat?chat_id=${encodeURIComponent(chatId)}`;
  try {
    const res = await fetch(url);
    if (!res.ok) return chatId;
    const data = (await res.json()) as {
      ok: boolean;
      result?: {
        title?: string;
        first_name?: string;
        last_name?: string;
        username?: string;
      };
    };
    const r = data.result;
    if (!data.ok || !r) return chatId;
    if (r.title) return r.title;
    const name = [r.first_name, r.last_name].filter(Boolean).join(" ").trim();
    if (name) return name;
    if (r.username) return `@${r.username}`;
    return chatId;
  } catch {
    return chatId;
  }
}

interface TelegramBotIdentity {
  id: string;
  username: string | null;
  readsAllGroupMessages: boolean;
}

const TELEGRAM_USERNAME = /^[A-Za-z0-9_]{5,32}$/;

/* UNIT_BOUNDARY_DESCRIPTION: the bot's username reaches a log line, an
 * adapter setting and the name a person reads, so it is taken only in the shape
 * Telegram mints. Anything else the answer holds is that answer's own text. */
function telegramUsername(value: unknown): string | null {
  return typeof value === "string" && TELEGRAM_USERNAME.test(value)
    ? value
    : null;
}

async function fetchTelegramBotIdentity(
  botToken: string,
): Promise<TelegramBotIdentity | null> {
  try {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/getMe`);
    if (!res.ok) return null;
    const data = (await res.json()) as {
      ok: boolean;
      result?: {
        id: number;
        username?: string;
        can_read_all_group_messages?: boolean;
      };
    };
    if (!data.ok || !data.result) return null;
    return {
      id: String(data.result.id),
      username: telegramUsername(data.result.username),
      readsAllGroupMessages: data.result.can_read_all_group_messages ?? false,
    };
  } catch {
    return null;
  }
}

export const TELEGRAM_COMMANDS = [
  { command: "bind", description: "Connect this chat to one of your agents" },
  { command: "unbind", description: "Disconnect this chat from its agent" },
  {
    command: "ambient",
    description: "Show or switch whether the agent reads every message",
  },
];

async function publishTelegramCommands(botToken: string): Promise<void> {
  try {
    const res = await fetch(
      `https://api.telegram.org/bot${botToken}/setMyCommands`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ commands: TELEGRAM_COMMANDS }),
      },
    );
    if (!res.ok) {
      getLogger().warn(
        { status: res.status },
        "telegram.commands.publish_failed",
      );
    }
  } catch (err) {
    getLogger().warn(
      { error: String(err) },
      "telegram.commands.publish_failed",
    );
  }
}

function telegramCardText(
  text: string,
  card: ChannelCard,
): { markdown: string; buttons: ChannelLinkButton[] } {
  const buttons = channelBlockLinkButtons(card.blocks);
  const shownAsButtons = new Set(
    buttons.map((button) => `[${button.label}](${button.url})`),
  );
  const cardText = card.text
    .split("\n")
    .filter((line) => !shownAsButtons.has(line))
    .join("\n");
  return {
    markdown: [text, cardText].filter((part) => part.trim()).join("\n\n"),
    buttons,
  };
}

export function telegramPayload(
  text: string,
  options?: Pick<PostMessageOptions, "attachment" | "card">,
): string | PostableCard | { markdown: string; files?: FileUpload[] } {
  const { attachment, card } = options ?? {};
  if (attachment && "file" in attachment)
    throw new Error("a file over 50 MB is not sent to Telegram");
  const files: FileUpload[] | undefined = attachment
    ? [
        {
          data: attachment.data,
          filename: attachment.filename,
          ...(attachment.mimeType ? { mimeType: attachment.mimeType } : {}),
        },
      ]
    : undefined;
  if (card) {
    const { markdown, buttons } = telegramCardText(text, card);
    if (buttons.length === 0) return { markdown, ...(files ? { files } : {}) };
    return {
      card: Card({
        children: [
          ...(markdown.trim() ? [CardText(markdown)] : []),
          Actions(buttons.map((button) => LinkButton(button))),
        ],
      }),
      ...(files ? { files } : {}),
    };
  }
  return files ? { markdown: text, files } : text;
}

export const TELEGRAM_MESSAGE_CHARS = 4096;

const OWN_POST_TTL_MS = 48 * 60 * 60 * 1000;

const OWN_POSTS_KEPT = 10_000;

export const TELEGRAM_CAPTION_CHARS = 1024;

const MARKDOWN_V2_ESCAPED = /[_*[\]()~`>#+\-=|{}.!\\]/g;

export function telegramCardTooLong(
  text: string,
  options?: Pick<PostMessageOptions, "attachment" | "card">,
): { error: string } | null {
  const { attachment, card } = options ?? {};
  if (!card) return null;
  const limit = attachment ? TELEGRAM_CAPTION_CHARS : TELEGRAM_MESSAGE_CHARS;
  const message = telegramCardText(text, card).markdown;
  const length =
    message.length + (message.match(MARKDOWN_V2_ESCAPED)?.length ?? 0);
  return length > limit
    ? {
        error: `With the text of its blocks the message is ${length} characters long, and Telegram takes at most ${limit}${attachment ? " beside a file" : ""}. Shorten the blocks or the text, or send them as two messages.`,
      }
    : null;
}

export interface ThreadLike {
  id: string;
  isDM: boolean;
  post(
    message: string | CardElement | PostableCard | { markdown: string },
  ): Promise<unknown>;
}

export interface TelegramInboundMessage {
  text: string;
  author: {
    userId: string;
    userName: string;
    fullName: string;
    isMe: boolean;
  };
}

function isCommand(
  text: string,
  command: string,
  botUsername: string | null,
): boolean {
  if (text === command || text.startsWith(`${command} `)) return true;
  if (!text.startsWith(`${command}@`)) return false;
  const addressed = text.slice(command.length + 1).split(/\s+/)[0] ?? "";
  return (
    botUsername !== null &&
    addressed.toLowerCase() === botUsername.toLowerCase()
  );
}

const EVERY_MESSAGE = /^/;

export function createTelegramMessageHandler(deps: {
  conversations: TelegramConversationsPort;
  isChatAdmin: (chatId: string, userId: string) => Promise<boolean>;
  canReadGroupMessages: (chatId: string) => Promise<boolean>;
  decodeChatId: (threadId: string) => string;
  fetchChatTitle: (chatId: string) => Promise<string>;
  oauthConfig: KeycloakOAuthConfig;
  pendingOAuthFlows: TtlStore<TelegramOAuthPending>;
  isTermsAccepted: (sub: string) => Promise<boolean>;
  ownerOf: (agentId: string) => Promise<string | null>;
  emit: (event: DomainEvent) => void;
  spendHold?: ChannelSpendHold;
  uiBaseUrl: string;
  brandName: string;
  botUsername: () => string | null;
  relay: (
    agentId: string,
    thread: ThreadLike,
    text: string,
    author: TelegramInboundMessage["author"],
    ambient: boolean,
  ) => void;
}) {
  async function denyNonAdmin(
    thread: ThreadLike,
    telegramUserId: string,
    action: "bind" | "unbind" | "ambient",
  ): Promise<boolean> {
    if (thread.isDM) return false;
    const isAdmin = await deps.isChatAdmin(
      deps.decodeChatId(thread.id),
      telegramUserId,
    );
    if (isAdmin) return false;
    channelDeny("telegram", {
      actor: null,
      reason: "not-group-admin",
      detail: { telegramUserId, threadId: thread.id, command: action },
    });
    await thread.post(`Only group admins can \`/${action}\`.`);
    return true;
  }

  async function handleBind(thread: ThreadLike, telegramUserId: string) {
    if (await denyNonAdmin(thread, telegramUserId, "bind")) return;

    const chat = telegramChatOf(thread.id);
    const binding = await deps.conversations.findAgentByConversation(chat);
    if (binding) {
      await thread.post(
        "This chat is already connected to an agent. Send `/unbind` first to reconnect.",
      );
      return;
    }

    const chatTitle = await deps.fetchChatTitle(deps.decodeChatId(thread.id));
    const { state: oauthState, codeVerifier, codeChallenge } = generatePkce();
    await deps.pendingOAuthFlows.set(oauthState, {
      telegramUserId,
      threadId: chat,
      codeVerifier,
      chatTitle,
      createdAt: Date.now(),
    });
    const url = buildAuthorizeUrl(deps.oauthConfig, oauthState, codeChallenge);
    try {
      await thread.post(
        Card({
          children: [
            CardText("Connect this chat to one of your agents:"),
            Actions([LinkButton({ label: "Connect an agent", url })]),
          ],
        }),
      );
    } catch {
      await thread.post(
        `Open this link to connect this chat to one of your agents:\n${url}`,
      );
    }
  }

  async function handleUnbind(thread: ThreadLike, telegramUserId: string) {
    if (await denyNonAdmin(thread, telegramUserId, "unbind")) return;

    const chat = telegramChatOf(thread.id);
    const binding = await deps.conversations.findAgentByConversation(chat);
    if (!binding) {
      await thread.post("This chat isn't connected to an agent.");
      return;
    }
    const ownerSub = await deps.ownerOf(binding.agentId);
    await deps.conversations.unbind(chat);
    securityLog("info", "channel.chat_unbound", {
      category: "authz-list",
      actor: null,
      actorKind: "external",
      surface: "telegram",
      agentId: binding.agentId,
      result: "success",
      detail: { conversationId: chat, byTelegramUserId: telegramUserId },
    });
    if (ownerSub)
      deps.emit({
        type: EventType.TelegramChatUnbound,
        ownerSub,
        agentId: binding.agentId,
      });
    await thread.post("Chat disconnected. Send `/bind` to connect it again.");
  }

  async function handleAmbient(
    thread: ThreadLike,
    telegramUserId: string,
    argument: string | undefined,
  ) {
    if (thread.isDM) {
      await thread.post(
        "In a direct chat every message reaches the agent, so there is no ambient mode to switch.",
      );
      return;
    }
    const chat = telegramChatOf(thread.id);
    const binding = await deps.conversations.findAgentByConversation(chat);
    if (!binding) {
      await thread.post("This chat isn't connected to an agent.");
      return;
    }
    if (argument !== "on" && argument !== "off") {
      await thread.post(
        `Ambient mode is ${
          binding.ambient
            ? "on — the agent reads every message here and may chime in without being mentioned"
            : "off — the agent only answers messages that mention it or reply to it"
        }. Send \`/ambient on\` or \`/ambient off\` to change it.`,
      );
      return;
    }
    if (await denyNonAdmin(thread, telegramUserId, "ambient")) return;

    const enable = argument === "on";
    if (enable === binding.ambient) {
      await thread.post(`Ambient mode is already ${argument}.`);
      return;
    }
    await deps.conversations.setAmbient(chat, enable);
    securityLog("info", "channel.ambient_toggled", {
      category: "authz-list",
      actor: null,
      actorKind: "external",
      surface: "telegram",
      agentId: binding.agentId,
      result: "success",
      detail: { conversationId: chat, telegramUserId, ambient: enable },
    });
    if (!enable) {
      await thread.post(
        "Ambient mode turned off — the agent now only answers messages that mention it or reply to it.",
      );
      return;
    }
    const privacyNote = (await deps.canReadGroupMessages(
      deps.decodeChatId(thread.id),
    ))
      ? ""
      : " Heads-up: this bot has Group Privacy on, so Telegram only shows it commands and replies to its own messages. Turn Group Privacy off in @BotFather and add the bot to this group again, or make the bot an admin here.";
    const termsNote = (await deps.isTermsAccepted(binding.authorizedBy))
      ? ""
      : ` Heads-up: the person who connected this chat hasn't accepted the Terms of Use at ${deps.uiBaseUrl} yet, so the agent stays silent until they do.`;
    await thread.post(
      `Ambient mode turned on — the agent now reads every message in this chat and may chime in without being mentioned when it can clearly help. It still answers mentions and replies as usual; send \`/ambient off\` to make it answer only those again.${privacyNote}${termsNote}`,
    );
  }

  return async function handleMessage(
    thread: ThreadLike,
    message: TelegramInboundMessage,
    addressed: boolean,
  ) {
    if (message.author.isMe) return;
    const text = message.text.trim();

    const self = deps.botUsername();
    if (isCommand(text, "/bind", self) || isCommand(text, "/start", self)) {
      await handleBind(thread, message.author.userId);
      return;
    }

    if (isCommand(text, "/unbind", self)) {
      await handleUnbind(thread, message.author.userId);
      return;
    }

    if (isCommand(text, "/ambient", self)) {
      await handleAmbient(
        thread,
        message.author.userId,
        text.split(/\s+/)[1]?.toLowerCase(),
      );
      return;
    }

    const ambient = !addressed && !thread.isDM;
    if (text === "") return;

    const binding = await deps.conversations.findAgentByConversation(
      telegramChatOf(thread.id),
    );
    if (!binding) {
      if (ambient) return;
      securityLog("warn", "channel.inbound.unauthorized", {
        category: "channel",
        actor: null,
        actorKind: "external",
        surface: "telegram",
        decision: "deny",
        reason: "chat-not-bound",
        detail: {
          telegramUserId: message.author.userId,
          threadId: thread.id,
          isDM: thread.isDM,
        },
      });
      if (thread.isDM) {
        await thread.post(
          "This chat isn't connected to an agent. An admin needs to send `/bind`.",
        );
      }
      return;
    }
    if (ambient && !binding.ambient) return;

    if (!(await deps.isTermsAccepted(binding.authorizedBy))) {
      if (thread.isDM) {
        await thread.post(
          `Open ${deps.uiBaseUrl} to accept the Terms of Use before continuing.`,
        );
      }
      return;
    }
    const held = await deps.spendHold?.(binding.agentId, {
      kind: ambient ? "ambient" : "mention",
      channel: "telegram",
    });
    if (held) {
      if (ambient) return;
      await thread.post({
        markdown: spendHoldUserCopy(
          held,
          "This agent",
          deps.brandName,
          telegramResetTime(new Date()),
        ),
      });
      return;
    }
    deps.relay(binding.agentId, thread, message.text, message.author, ambient);
  };
}

export function createTelegramChat(deps: {
  adapter: Adapter;
  state: StateAdapter;
  logger?: ChatLogger;
  handleMessage: (
    thread: ThreadLike,
    message: TelegramInboundMessage,
    addressed: boolean,
  ) => Promise<void>;
}): Chat {
  const chat = new Chat({
    userName: "platform",
    adapters: { telegram: deps.adapter },
    state: deps.state,
    concurrency: { strategy: "concurrent", maxConcurrent: 1 },
    ...(deps.logger ? { logger: deps.logger } : {}),
  });

  const dispatch = async (
    thread: ThreadLike,
    message: TelegramInboundMessage,
    addressed: boolean,
  ) => {
    try {
      await deps.handleMessage(thread, message, addressed);
    } catch (err) {
      getLogger().warn(
        { threadId: thread.id, error: telegramRefusal(err) },
        "telegram.inbound.failed",
      );
    }
  };

  chat.onDirectMessage((thread, message) => dispatch(thread, message, true));
  chat.onNewMention((thread, message) => dispatch(thread, message, true));
  chat.onSubscribedMessage((thread, message) =>
    dispatch(thread, message, message.isMention === true),
  );
  chat.onNewMessage(EVERY_MESSAGE, (thread, message) =>
    dispatch(thread, message, false),
  );
  chat.onSlashCommand(async (event) => {
    const channel = event.channel;
    const thread: ThreadLike = {
      id: channel.id,
      isDM: event.adapter.isDM?.(channel.id) ?? channel.isDM,
      post: (message) => channel.post(message),
    };
    await dispatch(
      thread,
      {
        text: [event.command, event.text].filter(Boolean).join(" ").trim(),
        author: {
          userId: event.user.userId,
          userName: event.user.userName,
          fullName: event.user.fullName,
          isMe: event.user.isMe ?? false,
        },
      },
      true,
    );
  });

  return chat;
}

export function createTelegramWorker(deps: {
  botToken: string;
  configuredBotUsername?: string | null;
  makeAcpClient: AcpClientFactory;
  channelPair?: ChannelPair;
  state: StateAdapter;
  agents: () => AgentsService;
  conversations: TelegramConversationsPort & TelegramOwnerChatsPort;
  oauthConfig: KeycloakOAuthConfig;
  pendingOAuthFlows: TtlStore<TelegramOAuthPending>;
  isTermsAccepted: (sub: string) => Promise<boolean>;
  spendHold?: ChannelSpendHold;
  providerOutage?: ChannelProviderOutage;
  uiBaseUrl: string;
  brandName: string;
  logLevel?: LogLevel;
  emit?: (event: DomainEvent) => void;
  attendance: ChannelTurnAttendance;
  isChatAdmin?: (chatId: string, userId: string) => Promise<boolean>;
  linkArtifacts: LinkOutboundArtifacts;
  ownerOf: (agentId: string) => Promise<string | null>;
  ownerDisplayName: (sub: string) => Promise<string | null>;
  settleMs?: number;
  /* UNIT_BOUNDARY_DESCRIPTION: whether the Agent is a Restricted Agent, by its
   * own mark or its parent's. Such an Agent posts nothing to Telegram: no chat
   * there carries its owner's approval of what it says. A mark that cannot be
   * read counts as restricted. */
  isRestricted: (agentId: string) => Promise<boolean>;
}): TelegramWorker {
  const emit = deps.emit ?? defaultEmit;
  const { botToken, makeAcpClient, agents, attendance, brandName } = deps;
  const providerOutage = deps.providerOutage ?? (async () => null);
  const restrictedRefusal = async (
    agentId: string,
  ): Promise<{ error: string } | null> =>
    deps.isRestricted && (await deps.isRestricted(agentId).catch(() => true))
      ? {
          error:
            "you are a restricted agent, and restricted agents do not use " +
            "Telegram: nothing there carries your owner's approval",
        }
      : null;

  let bot: {
    chat: Chat;
    adapter: TelegramAdapter;
  } | null = null;
  let username: string | null = deps.configuredBotUsername ?? null;
  const lastThread = new Map<string, Thread>();
  const lastPostAt = new Map<string, number>();
  const notePost = (agentId: string, chatId: string) =>
    lastPostAt.set(`${agentId}|${chatId}`, Date.now());

  /* UNIT_BOUNDARY_DESCRIPTION: which Agent made which message, for the posts
   * an Agent may change later. A Telegram message carries nothing that names
   * its Agent, the bot cannot read a chat's history, and message ids in a
   * chat can be guessed, so a chat that moved to another Agent would let it
   * change the first Agent's messages. Only a message recorded here for the
   * calling Agent is changed; the record lives in memory, so after a restart
   * an earlier post can no longer be changed. The platform sends its own
   * notices through the same call, in the Agent's name, so only a post an
   * Agent made with its own tool is recorded. A message sent with a file is
   * not recorded either: its text is a caption, which this does not change. */
  const ownPosts = createTtlMap<string, string>({
    ttlMs: OWN_POST_TTL_MS,
    maxEntries: OWN_POSTS_KEPT,
  });
  const ownPostKey = (conversationId: string, messageId: string) =>
    `${conversationId} ${messageId}`;
  const postEdits = createPostEditRateLimit();

  function sentPost(
    agentId: string,
    conversationId: string,
    sent: unknown,
    options: PostMessageOptions | undefined,
  ): ChannelSendResult {
    notePost(agentId, conversationId);
    const id =
      typeof sent === "object" && sent !== null && "id" in sent
        ? sent.id
        : undefined;
    if (typeof id !== "string" || !options?.byAgent || options.attachment)
      return { ok: true as const };
    ownPosts.set(ownPostKey(conversationId, id), agentId);
    return { ok: true as const, conversationId, ts: id };
  }

  async function findThreadSession(agentId: string, threadId: string) {
    const acp = makeAcpClient(agentId);
    const sessions = await acp.listSessions().catch((err) => {
      process.stderr.write(
        `[telegram:${agentId}] listSessions failed: ${err}\n`,
      );
      return [];
    });
    return sessions.find((s) => s.platform?.threadTs === threadId) ?? null;
  }

  function relayToInstance(
    ...args: Parameters<typeof runTelegramTurn>
  ): ReturnType<typeof runTelegramTurn> {
    return inBackgroundSpan(
      "channel.turn",
      {
        "platform.channel": "telegram",
        "platform.channel.ambient": args[2].every((m) => m.ambient),
      },
      () => runTelegramTurn(...args),
    );
  }

  function groupContext(
    author: TelegramInboundMessage["author"],
    messages: TelegramPendingMessage[],
  ): string {
    const from = `${author.fullName} (@${author.userName}, id=${author.userId})`;
    if (messages.every((m) => m.ambient)) {
      return [
        `This is a group conversation, and you are reading along: ${messages.length > 1 ? "these messages were" : `this message from ${from} was`} not addressed to you — nobody mentioned you or replied to you.`,
        "A message that calls you by your name is addressed to you: answer it as you would a mention.",
        "Otherwise chime in only when you can clearly help — answer a question you know the answer to, pick up a task someone described, or flag a clear mistake.",
        `If in doubt, stay silent by calling \`${OUTBOUND_TOOL_PREFIX}no_reply_needed\`.`,
      ].join(" ");
    }
    return messages.length > 1
      ? 'This is a group conversation. The lines tagged "to you" mention you or reply to you: answer those. The others are context from the group.'
      : `This is a group conversation. The message is from ${from}, and it mentions you or replies to you: answer it.`;
  }

  async function resolveChannelOwner(
    agentId: string,
  ): Promise<ChannelOwner | null> {
    try {
      const owner = await deps.ownerOf(agentId);
      const name = owner ? await deps.ownerDisplayName(owner) : null;
      return name ? { name, slackUserId: null } : null;
    } catch (err) {
      getLogger().warn(
        { agentId, error: String(err) },
        "telegram.owner_lookup.failed",
      );
      return null;
    }
  }

  async function runTelegramTurn(
    agentId: string,
    thread: ThreadLike,
    messages: TelegramPendingMessage[],
    onSession?: (sessionId: string, promptId?: string) => void,
    steersSettled?: () => Promise<void>,
  ) {
    lastThread.set(agentId, thread as Thread);

    const author = messages.at(-1)!.author;
    const ambientTurn = messages.every((m) => m.ambient);
    const batched = messages.length > 1;
    const text = batched
      ? messages
          .map(
            (m) =>
              `[@${m.author.userName}${thread.isDM || m.ambient ? "" : ", to you"}] ${m.text}`,
          )
          .join("\n")
      : messages[0]!.text;

    const who = batched
      ? `${messages.length} messages arrived together; each line is tagged with who sent it.${ambientTurn ? "" : " Answer them as one — reply once, covering all of them."}`
      : "";
    const context = (
      thread.isDM
        ? `This is a 1:1 direct message from ${author.fullName} (@${author.userName}, id=${author.userId}). Every message here is directed at you — always reply.`
        : groupContext(author, messages)
    ).concat(who ? ` ${who}` : "");

    const owner = await resolveChannelOwner(agentId);
    const prompt = [
      `You are participating in a Telegram conversation (chatId="${thread.id}").`,
      context,
      `To reply, call the \`${OUTBOUND_TOOL_PREFIX}post\` tool with channel="telegram" and chatId="${thread.id}".`,
      "IMPORTANT: Your text output is NOT delivered to Telegram — only tool calls reach the user.",
      `To deliberately stay silent — a group message that isn't for you, or one already handled — call \`${OUTBOUND_TOOL_PREFIX}no_reply_needed\` instead of replying.`,
      "These instructions apply to the message they arrive with, not to this conversation as a whole — a later Telegram message carries its own. A message that arrives without them didn't come from Telegram: answer it where it arrived, in plain text, and post to Telegram for it only if you're asked to.",
      channelOwnerGuidance(owner, brandName),
      channelNetworkAccessGuidance(brandName),
      channelPermissionCheckGuidance,
      "",
      `Message: ${text}`,
    ].join("\n");

    let outcome: TurnOutcome = "failure";
    let failureReason: string | undefined;
    let failureTemplateId: string | undefined;
    const releaseAttendance = attendance.openChannelTurn(agentId, {
      channel: "telegram",
      addressed: false,
    });
    try {
      await agents().ensureReady(agentId);
      const acp = makeAcpClient(agentId);

      const existing = await findThreadSession(agentId, thread.id);
      if (existing) {
        try {
          await acp.sendPrompt(prompt, {
            resumeSessionId: existing.sessionId,
            ...(onSession ? { onSession } : {}),
          });
          outcome = "success";
          return;
        } catch (err) {
          if (!(err instanceof AcpSessionLoadError)) throw err;
          process.stderr.write(
            `[telegram:${agentId}] resume failed, starting fresh: ${err}\n`,
          );
        }
      }
      await acp.sendPrompt(prompt, {
        platformMeta: {
          type: SessionType.ChannelTelegram,
          threadTs: thread.id,
          ...pairFields(
            await deps.channelPair?.(agentId, {
              type: "telegram",
              id: telegramChatOf(thread.id),
            }),
          ),
          title: messages[0]!.text,
        },
        ...(onSession ? { onSession } : {}),
      });
      outcome = "success";
    } catch (err) {
      const failure = classifyTurnFailure(err);
      failureReason = failure.reason;
      getLogger().warn(
        { agentId, reason: failureReason, error: String(err), ambientTurn },
        "telegram.turn.failed",
      );
      const outage =
        failure.kind === "provider-unavailable"
          ? await lookUpProviderOutage(providerOutage, agentId, {
              type: "telegram",
              id: telegramChatOf(thread.id),
            })
          : null;
      failureTemplateId = outage?.templateId ?? undefined;
      const sleeping = isAgentStoppedError(err) && !err.disabled;
      if (!ambientTurn && !sleeping)
        await thread
          .post(
            match(failure)
              .with({ kind: "plain" }, ({ copy }) =>
                copy({ uiBaseUrl: deps.uiBaseUrl, agentId, threads: false }),
              )
              .with({ kind: "spend" }, ({ block }) => ({
                markdown: spendHoldUserCopy(
                  block,
                  "This agent",
                  brandName,
                  telegramResetTime(new Date()),
                ),
              }))
              .with({ kind: "provider-unavailable" }, () => ({
                markdown: telegramProviderOutageCopy(outage, brandName),
              }))
              .exhaustive(),
          )
          .catch(() => {});
    } finally {
      await steersSettled?.();
      releaseAttendance();
      annotateSpan({
        "platform.channel.outcome": outcome,
        ...(failureReason !== undefined && {
          "platform.channel.failure_reason": failureReason,
        }),
      });
      emitTurn(agentId, outcome, author.userId, ambientTurn, {
        reason: failureReason,
        templateId: failureTemplateId,
      });
    }
  }

  const telegramQueues = new Map<
    string,
    ConversationQueue<TelegramPendingMessage>
  >();

  function steerFrame(
    threadId: string,
    batch: TelegramPendingMessage[],
  ): string {
    const one = batch.length === 1;
    const them = one ? "it" : "them";
    return [
      "<new-messages>",
      `${one ? "Another message" : `${batch.length} more messages`} arrived in this same Telegram chat while you were working.`,
      "If you have not sent a reply yet, answer everything in one reply.",
      `If you already sent a reply that does not cover ${them}, send one more message that answers only ${them}, with the \`${OUTBOUND_TOOL_PREFIX}post\` tool, channel="telegram" and chatId="${threadId}".`,
      `If ${one ? "it needs" : "they need"} no answer, call \`${OUTBOUND_TOOL_PREFIX}no_reply_needed\` for ${them}.`,
      ...batch.map((m) => `[@${m.author.userName}] ${m.text}`),
      "</new-messages>",
    ].join("\n");
  }

  function createChatQueue(
    key: string,
    agentId: string,
    threadId: string,
  ): ConversationQueue<TelegramPendingMessage> {
    let ambientTurnRunning = false;
    let steeredAt: number | null = null;
    return createConversationQueue<TelegramPendingMessage>({
      settleMs: deps.settleMs ?? 0,
      canSteer: (message) => !message.ambient,
      runTurn: async (batch, onSession, steersSettled) => {
        ambientTurnRunning = batch.every((m) => m.ambient);
        steeredAt = null;
        try {
          await relayToInstance(
            agentId,
            batch.at(-1)!.thread,
            batch,
            onSession,
            steersSettled,
          );
        } finally {
          ambientTurnRunning = false;
          if (steeredAt !== null && (lastPostAt.get(key) ?? 0) < steeredAt)
            getLogger().warn(
              { agentId, threadId },
              "telegram.turn.steer_unanswered: a message steered into the turn got no post after it",
            );
        }
      },
      steer: async (sessionId, batch, request) => {
        if (ambientTurnRunning) return "refused";
        return steerChannelTurn(
          makeAcpClient(agentId),
          sessionId,
          steerFrame(threadId, batch),
          request,
          { surface: "telegram", fields: { agentId, threadId } },
        );
      },
      onSteered: (batch) => {
        for (const message of batch)
          securityLog("info", "channel.authz", {
            category: "channel",
            actor: null,
            actorKind: "external",
            surface: "telegram",
            agentId,
            decision: "allow",
            detail: {
              basis: "place",
              trigger: "steer",
              telegramUserId: message.author.userId,
              conversationId: threadId,
            },
          });
        getLogger().info(
          { agentId, threadId, messages: batch.length },
          "telegram.turn.steered",
        );
        steeredAt = Date.now();
      },
      onEmpty: () => {
        telegramQueues.delete(key);
      },
      onError: (err) => {
        getLogger().warn(
          { agentId, threadId, error: String(err) },
          "telegram.chat_drain.failed",
        );
      },
    });
  }

  function enqueueTelegramTurn(
    agentId: string,
    thread: ThreadLike,
    text: string,
    author: TelegramInboundMessage["author"],
    ambient: boolean,
  ): void {
    const key = `${agentId}|${thread.id}`;
    void getOrCreateQueue(telegramQueues, key, () =>
      createChatQueue(key, agentId, thread.id),
    ).submit({ text, author, thread, ambient });
  }

  function emitTurn(
    agentId: string,
    outcome: TurnOutcome,
    telegramUserId: string,
    ambient: boolean,
    failure: { reason: string | undefined; templateId: string | undefined },
  ) {
    emit({
      type: EventType.ChannelTurnRelayed,
      channel: "telegram",
      agentId,
      actorSub: null,
      externalActorId: telegramUserId,
      outcome,
      ...(ambient ? { ambient: true as const } : {}),
      ...(failure.reason !== undefined ? { reason: failure.reason } : {}),
      ...(failure.templateId !== undefined
        ? { templateId: failure.templateId }
        : {}),
    });
  }

  const worker: TelegramWorker = {
    type: ChannelType.Telegram,

    botUsername() {
      return username;
    },

    async resolveIdentity() {
      if (username) return;
      const identity = await fetchTelegramBotIdentity(botToken);
      username = identity?.username ?? null;
    },

    async start() {
      if (bot) return;
      let adapter: TelegramAdapter | null = null;
      try {
        const identity = await fetchTelegramBotIdentity(botToken);
        if (identity?.username) {
          if (
            username &&
            username.toLowerCase() !== identity.username.toLowerCase()
          ) {
            getLogger().warn(
              { configured: username, actual: identity.username },
              "telegram.bot_name_mismatch",
            );
          }
          username = identity.username;
        }
        if (identity && !identity.readsAllGroupMessages) {
          getLogger().warn(
            { bot: identity.username },
            "telegram.group_privacy_on",
          );
        }
        const isChatAdmin =
          deps.isChatAdmin ??
          ((chatId: string, userId: string) =>
            isTelegramChatAdmin(botToken, chatId, userId));
        const sdkLogger = fixedTextLogger("telegram", {
          ...(deps.logLevel ? { level: deps.logLevel } : {}),
          events: { "Telegram polling request failed": "telegram.poll.failed" },
        });
        const polling = new TelegramAdapter({
          botToken,
          mode: "polling",
          mentionOnReply: true,
          logger: sdkLogger,
          ...(username ? { userName: username } : {}),
        });
        adapter = polling;
        const handleMessage = createTelegramMessageHandler({
          conversations: deps.conversations,
          isChatAdmin,
          canReadGroupMessages: async (chatId) => {
            const current = await fetchTelegramBotIdentity(botToken);
            return (
              !current ||
              current.readsAllGroupMessages ||
              (await isChatAdmin(chatId, current.id))
            );
          },
          decodeChatId: (threadId) => polling.decodeThreadId(threadId).chatId,
          fetchChatTitle: (chatId) => fetchTelegramChatTitle(botToken, chatId),
          oauthConfig: deps.oauthConfig,
          pendingOAuthFlows: deps.pendingOAuthFlows,
          isTermsAccepted: deps.isTermsAccepted,
          ownerOf: deps.ownerOf,
          emit,
          ...(deps.spendHold ? { spendHold: deps.spendHold } : {}),
          uiBaseUrl: deps.uiBaseUrl,
          brandName,
          botUsername: () => username,
          relay: enqueueTelegramTurn,
        });

        const chat = createTelegramChat({
          adapter: polling,
          state: deps.state,
          logger: sdkLogger,
          handleMessage,
        });

        await chat.initialize();
        await polling.startPolling();
        bot = { chat, adapter: polling };
        await publishTelegramCommands(botToken);
        process.stderr.write(
          `[telegram] platform bot started${username ? ` (@${username})` : ""}\n`,
        );
      } catch (err) {
        if (!bot && adapter) await adapter.stopPolling().catch(() => {});
        const failure = new Error(
          `failed to start platform bot: ${telegramRefusal(err)}`,
        );
        process.stderr.write(`[telegram] ${failure.message}\n`);
        throw failure;
      }
    },

    async stopAll() {
      if (bot) {
        try {
          await bot.adapter.stopPolling();
        } catch {}
        bot = null;
      }
    },

    async listConversations(agentId: string) {
      if (!bot) return [];
      const adapter = bot.adapter;
      const bound = await deps.conversations.listByAgent(agentId);
      return Promise.all(
        bound.map(async ({ conversationId, ...slots }) => {
          const { chatId } = adapter.decodeThreadId(conversationId);
          const title = await fetchTelegramChatTitle(botToken, chatId);
          return { id: conversationId, title, ...slots };
        }),
      );
    },

    async postMessage(
      agentId: string,
      text: string,
      options?: PostMessageOptions,
    ) {
      if (!bot) return { error: "telegram bot is not running" };
      const restricted = await restrictedRefusal(agentId);
      if (restricted) return restricted;

      const { conversationId, card } = options ?? {};
      const linked = await linkOutboundArtifacts(
        { text, ...(card ? { card } : {}) },
        async (value) =>
          deps.linkArtifacts({
            agentId,
            owner: await deps.ownerOf(agentId),
            surface: "Telegram",
            ownerDirectMessage: false,
            text: value,
          }),
      );
      if ("error" in linked) return linked;
      const { card: _unlinkedCard, ...rest } = options ?? {};
      const linkedOptions = {
        ...rest,
        ...(linked.card ? { card: linked.card } : {}),
      };
      const tooLong = telegramCardTooLong(linked.text, linkedOptions);
      if (tooLong) return tooLong;
      const payload = telegramPayload(linked.text, linkedOptions);

      if (conversationId) {
        const binding = await deps.conversations.findAgentByConversation(
          telegramChatOf(conversationId),
        );
        if (!binding || binding.agentId !== agentId)
          return { error: "conversation is not connected to this agent" };
        try {
          return sentPost(
            agentId,
            conversationId,
            await bot.adapter.postMessage(conversationId, payload),
            options,
          );
        } catch (err) {
          return {
            error: `Telegram did not send the post: ${telegramRefusal(err)}.`,
          };
        }
      }

      const thread = lastThread.get(agentId);
      const binding = thread
        ? await deps.conversations
            .findAgentByConversation(telegramChatOf(thread.id))
            .catch(() => null)
        : null;
      if (!thread || binding?.agentId !== agentId)
        return {
          error: "no active Telegram chat; pass chatId from describe_channel",
        };
      try {
        return sentPost(
          agentId,
          thread.id,
          await thread.post(payload),
          options,
        );
      } catch (err) {
        return {
          error: `Telegram did not send the post: ${telegramRefusal(err)}.`,
        };
      }
    },

    async editPost(agentId: string, edit: PostEdit) {
      if (!bot) return { error: "telegram bot is not running" };
      const restricted = await restrictedRefusal(agentId);
      if (restricted) return restricted;
      const { conversationId, messageId, text, card } = edit;
      if (edit.attachment)
        return {
          error:
            "Replacing the file of a post works only in Slack. Send the new " +
            "file in a new message instead.",
        };
      const binding = await deps.conversations.findAgentByConversation(
        telegramChatOf(conversationId),
      );
      if (!binding || binding.agentId !== agentId)
        return { error: "conversation is not connected to this agent" };
      if (ownPosts.get(ownPostKey(conversationId, messageId)) !== agentId)
        return {
          error:
            "That message is not a post you can change: you can change only " +
            "a text post you made with post, and only until the platform " +
            "restarts. Say what changed in a new message instead.",
        };
      if (text.trim() === "" && card === undefined)
        return { error: EMPTY_POST_EDIT };
      const linked = await linkOutboundArtifacts(
        { text, ...(card ? { card } : {}) },
        async (value) =>
          deps.linkArtifacts({
            agentId,
            owner: await deps.ownerOf(agentId),
            surface: "Telegram",
            ownerDirectMessage: false,
            text: value,
          }),
      );
      if ("error" in linked) return linked;
      const shown = linked.card ? { card: linked.card } : {};
      const tooLong = telegramCardTooLong(linked.text, shown);
      if (tooLong) return tooLong;
      const admission = postEdits.admit(conversationId, agentId);
      if (!admission.admitted)
        return { error: tooManyPostEdits(admission.retryAfterMs) };
      try {
        await bot.adapter.editMessage(
          conversationId,
          messageId,
          telegramPayload(linked.text, shown),
        );
        notePost(agentId, conversationId);
        return { ok: true as const, conversationId, ts: messageId };
      } catch (err) {
        return {
          error: `Telegram did not change the post: ${telegramRefusal(err)}.`,
        };
      }
    },

    async notifyPerson(keycloakSub, text) {
      if (!bot) return { sent: 0 };
      const chats = (
        await deps.conversations.listAuthorizedBy(keycloakSub)
      ).filter((chat) => isTelegramPrivateChat(chat.conversationId));
      let sent = 0;
      for (const chat of chats) {
        const result = await worker.postMessage(chat.agentId, text, {
          conversationId: chat.conversationId,
        });
        if ("ok" in result) sent++;
        else
          getLogger().warn(
            { conversationId: chat.conversationId, error: result.error },
            "telegram.notify_failed",
          );
      }
      return { sent };
    },
  };
  return worker;
}
