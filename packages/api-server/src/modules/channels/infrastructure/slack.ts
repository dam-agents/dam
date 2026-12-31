import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { avatarCharacter, SLACK_EMOJI_INDEX } from "api-server-api/avatar/svg";
import {
  createMemoryTtlStore,
  type TtlStore,
} from "../../../core/ttl-store.js";
import { createTtlMap, type TtlMap } from "../../../core/ttl-map.js";
import {
  annotateSpan,
  inBackgroundSpan,
} from "../../../core/background-span.js";
import type { ChannelTurnAttendance } from "../../../core/turn-attendance.js";
import type { OwnerRequestReach } from "./network-access-copy.js";
import {
  createSlackOwnerRequests,
  OWNER_REQUESTS_OFF,
  type AddressedTurnThread,
  type OwnerRequestPortsForSlack,
  type OwnerRequestsOptIn,
} from "./slack-owner-requests.js";
import {
  answerOfAction,
  buttonTargetOfValue,
  OWNER_REQUEST_OPEN_ACTION,
  OWNER_REQUEST_RELEASE_ACTION,
} from "../domain/owner-request-cards.js";
import {
  addressedGuidance,
  ambientGuidance,
  botHistoryLabel,
  slackTurnContract,
  type AmbientPeerReply,
  type SlackTurnRoster,
  type SlackTurnWhisper,
  postDeletedNotice,
  supersededTurnNote,
} from "./slack-turn-copy.js";
import {
  slackRules,
  slackWebLinks,
  webAppBase,
  type SlackWebLinks,
} from "./slack-rules-copy.js";
import { match, P } from "ts-pattern";
import type { SlackConversationStanding } from "../services/slack-workspace-probe.js";
import {
  pickableSlackChannels,
  type SlackChannelChoices,
  type SlackChannelMembership,
  type SlackWorkspaceReach,
} from "../domain/slack-channel-choices.js";
import {
  agentPageUrl,
  ambientThreadKey,
  isAmbientThreadKey,
  slackChannelIdFromThreadKey,
  slackThreadKey,
  ChannelType,
  SessionType,
  type Agent,
  type AgentsService,
  type SlackConversationLabel,
} from "api-server-api";
import {
  classifyInboundAttachment,
  type InboundAttachment,
} from "../inbound-image.js";
import {
  inboundFilePath,
  looksLikeSignInPage,
  promptSafeName,
  wasSentAsImage,
  MAX_FILE_BYTES,
  TOTAL_FILE_BYTES_CAP,
} from "../inbound-file.js";
import {
  createAttachmentBudget,
  encodedFootprint,
  stagedFootprint,
  type AttachmentBudget,
  type AttachmentClaim,
} from "../attachment-budget.js";
import type { AgentFileStreamsFactory } from "./agent-file-streams.js";
import type { AgentWorkspaceFilesFactory } from "./agent-workspace-files.js";
import {
  linkOutboundArtifacts,
  type LinkOutboundArtifacts,
} from "./outbound-artifact-links.js";
import type {
  AddressedWorker,
  AttachmentQuery,
  AttachmentResult,
  ChannelAttachment,
  ChannelCard,
  ChannelHistoryQuery,
  ChannelReaction,
  ChannelReply,
  ChannelSendResult,
  PostEdit,
  ChannelUser,
  ChannelWorker,
  MessageLinkQuery,
  PostMessageOptions,
  ReactionsQuery,
  ThreadLeave,
  ThreadQuery,
  ThreadStart,
} from "../services/worker-contract.js";
import {
  createMemorySlackOwnedThreads,
  type SlackOwnedThread,
  type SlackOwnedThreads,
} from "./slack-owned-threads-repository.js";
import {
  createMemorySlackUntaggedReplyNotes,
  type SlackUntaggedReplyNotes,
} from "./slack-untagged-reply-notes-repository.js";
import { UNTAGGED_NOTE_QUIET_MS } from "../domain/untagged-reply-note.js";
import {
  ownedThreadGuidance,
  ownedThreadMessages,
  type OwnedThreadBatch,
} from "./slack-owned-thread-copy.js";
import { changedMessagesBlock, editedMessageText } from "./slack-edit-copy.js";
import {
  createMessageEdits,
  MESSAGE_EDIT_TTL_MS,
  type MessageEdit,
} from "../domain/message-edits.js";
import {
  createPostEditRateLimit,
  EMPTY_POST_EDIT,
  tooManyPostEdits,
} from "../domain/post-edit-rate-limit.js";
import type { ContentBlock } from "@agentclientprotocol/sdk";
import {
  AcpModelCallFailedError,
  AcpModelRefusedError,
  AcpSessionLoadError,
  pairFields,
  AcpTurnAbandonedError,
  type AcpClient,
  type AcpClientFactory,
  type AcpSessionInfo,
  type PermissionHold,
  type PermissionHolder,
  type PromptUpdate,
} from "../../../core/acp-client.js";
import type { ChannelPair } from "./channel-profile.js";
import { classifyTurnFailure } from "./turn-failure-copy.js";
import { createTurnRecovery, type WatchedTurnEnd } from "./turn-recovery.js";
import {
  EventType,
  emit as defaultEmit,
  type DomainEvent,
  type TurnOutcome,
} from "../../../events.js";
import type {
  ExternalLink,
  IdentityLinkService,
} from "./../services/identity-link-service.js";
import type { ChannelOwner } from "./owner-copy.js";
import {
  buildAuthorizeUrl,
  generatePkce,
  type KeycloakOAuthConfig,
} from "./identity-oauth.js";
import { formatError } from "../../../core/format-error.js";
import { slackErrorCode } from "./slack-error-code.js";
import { channelDeny } from "./channel-authz.js";
import { agentIconUrl } from "./agent-avatar-icons.js";
import { getLogger } from "../../../core/logger.js";
import { securityLog } from "../../../core/security-log.js";
import {
  isNewOutOfMemoryRestart,
  type PodRestartState,
} from "../../agents/index.js";
import {
  slackResetTime,
  spendHoldUserCopy,
  type ChannelSpendHold,
} from "./spend-hold-copy.js";
import {
  lookUpProviderOutage,
  slackProviderOutageCopy,
  type ChannelProviderOutage,
} from "./provider-outage-copy.js";
import { runWhileAgentStarts, type WakeWaitOptions } from "./wake-wait.js";
import { FileTooLargeError } from "./slack-gateway.js";
import type {
  SlackAck,
  SlackRespond,
  SlackBlock,
  SlackBotJoinedChannelEvent,
  SlackConversationInfo,
  SlackConversationLookup,
  SlackConversationRef,
  SlackEmailUser,
  SlackLabelledConversation,
  SlackWorkspace,
  SlackChannelInfo,
  SlackChannelMessageEvent,
  SlackGateway,
  SlackHomeAction,
  SlackPostMessage,
  SlackReservedFile,
  SlackFileInfo,
  SlackSessionStoppedEvent,
  SlackImageFile,
  SlackMentionEvent,
  SlackMessage,
  SlackMessageEditedEvent,
  SlackSlashCommand,
  SlackThreadRead,
  SlackUserInfo,
  SlackClickedPost,
  SlackMessageAction,
  SlackMessageReplacement,
  SlackPrivateReply,
  SlackReplaceMessage,
  SlackViewSubmission,
} from "./slack-gateway.js";
import {
  createTurnPresenter,
  renderAssistantBlocks,
} from "./slack-turn-presenter.js";
import {
  escapeMrkdwn,
  markdownToSections,
  plainTextSections,
} from "./slack-mrkdwn.js";
import { slackBlocksRefusal } from "./slack-refused-blocks.js";
import {
  agentActionOf,
  channelFieldValue,
  channelFieldValues,
  channelBlocksText,
  checkChannelBlocks,
  countChannelBlocks,
  type AgentAction,
  type ChannelBlock,
} from "../domain/channel-blocks.js";
import {
  assistantDmGreeting,
  linkButtonReply,
} from "../domain/slack-onboarding.js";
import {
  HOME_CLEANUP_ACTION,
  HOME_DISCONNECT_ACTION,
  slackHomeUnavailableView,
  slackHomeView,
} from "../domain/slack-home.js";
import { acceptDirectMessage } from "../domain/slack-dm-bridge.js";
import { mentionedCommand, parseSwitchArgs } from "./slack-mention-commands.js";
import {
  agentContextBlock,
  agentFooterLabel,
  catchUpLegend,
  commandMenuHint,
  historyLegend,
  historyPreamble,
  labelHistoryMessage,
  marksThread,
  agentAuthor,
  attachmentMarker,
  closingBlock,
  companionAgentLabel,
  footerCarriesHint,
  footerMarksAmbientRound,
  footerSessionId,
  threadWindowMarker,
  isCompanionAgentPost,
  type AgentFooter,
} from "./agent-footer.js";
import {
  DELETE_POST_CONFIRM,
  agentPostMetadata,
  deletePostFileIds,
  filesPostedApart,
  madeByAgent,
  deletePostModal,
  parseAgentPostLink,
  parseDeletePostModal,
} from "./slack-post-delete.js";
import {
  MAX_AGENTS_SHOWN,
  commandMenu,
  commandMenuNotice,
  commandMenuResult,
  confirmDisconnect,
  ignoredAppsMenu,
  isCommandMenuAction,
  parseCommandMenuAction,
  type CommandMenuState,
} from "./slack-command-menu.js";
import {
  aboveBoundary,
  formatChannelHistoryCursor,
  formatThreadCursor,
  isAfterTs,
  lastOwnPostTs,
  laterTs,
  newestTs,
  nextBoundary,
  parseChannelHistoryCursor,
  parseThreadCursor,
  selectUnseen,
  type CatchUpSelection,
} from "../domain/thread-catch-up.js";
import {
  createConversationQueue,
  getOrCreateQueue,
  steerChannelTurn,
  type ConversationQueue,
} from "./conversation-queue.js";
import {
  defaultOf,
  matchRosterName,
  orderAmbientReaders,
  parseWhisperRequest,
  sameAgentName,
  peerTaggedBy,
  openingName,
  routeMention,
  senderReaches,
  sessionTitleOf,
  type RosterEntry,
} from "./slack-routing.js";
import type { SlackSender } from "./slack-sender.js";
import type {
  SlackIgnoredApp,
  SlackIgnoredApps,
} from "./slack-ignored-apps-repository.js";
import type { SlackLoopGuardDropsRepository } from "./slack-loop-guard-drops-repository.js";
import {
  BOT_POST_COOLDOWN_MS,
  BOT_POST_TURNS_PER_WINDOW,
  BOT_POST_WINDOW_MS,
  createBotPostRateLimit,
} from "../domain/bot-post-rate-limit.js";
import { createUndeliveredPosts } from "../domain/undelivered-posts.js";
import {
  createThreadSupersede,
  type HeldTurn,
} from "../domain/thread-supersede.js";
import {
  parseWhisperSession,
  whisperOpenedReply,
  whisperQuestionText,
  whisperSessionMetadata,
  type WhisperSession,
} from "./slack-whisper.js";

function rosterCopy(
  roster: RosterEntry[] | undefined,
  selfInstanceName: string,
): SlackTurnRoster | undefined {
  if (!roster || roster.length < 2) return undefined;
  return {
    peers: roster
      .filter((entry) => entry.instanceName !== selfInstanceName)
      .map((entry) => ({ name: entry.name, isDefault: entry.isDefault })),
    selfIsDefault:
      roster.find((entry) => entry.instanceName === selfInstanceName)
        ?.isDefault === true,
  };
}

function framePrompt(opts: {
  contract: string;
  guidance?: string;
  context?: string[];
  contextLegend?: string;
  changed?: string[];
  text: string;
  images: FetchedImage[];
  files?: DeliveredFile[];
}): string | ContentBlock[] {
  const parts: string[] = [opts.contract];
  if (opts.guidance) parts.push(opts.guidance);
  if (opts.context && opts.context.length > 0) {
    const legend = opts.contextLegend ? [opts.contextLegend, ""] : [];
    parts.push(
      ["<context>", ...legend, ...opts.context, "</context>"].join("\n"),
    );
  }
  if (opts.changed && opts.changed.length > 0)
    parts.push(changedMessagesBlock(opts.changed));
  parts.push(opts.text);
  const delivered = opts.files ?? [];
  if (delivered.length > 0) {
    const list = delivered.map((f) => `- ${f.name} → ${f.path}`).join("\n");
    parts.push(
      `<attached-files>\nSaved in your workspace, attached to this message:\n${list}\n</attached-files>`,
    );
  }
  const text = parts.join("\n\n");
  if (opts.images.length === 0 && delivered.length === 0) return text;
  return [
    { type: "text", text },
    ...opts.images.map((i) => i.block),
    ...delivered.map((f): ContentBlock => ({
      type: "resource_link",
      uri: `file://${f.path}`,
      name: f.name,
      size: f.size,
      ...(f.contentType ? { mimeType: f.contentType } : {}),
    })),
  ];
}

function isDirectMessageId(channelId: string): boolean {
  return channelId.startsWith("D");
}

/* UNIT_BOUNDARY_DESCRIPTION: a conversation a direct message is kept in: Slack
 * names one by a `D` channel, and an agent can also be handed the person, whose
 * `U` id the gateway resolves into that channel. */
function isDirectConversation(channelId: string): boolean {
  return isDirectMessageId(channelId) || /^[UW][A-Z0-9]+$/.test(channelId);
}

function isGroupDirectMessageName(channelName: string | undefined): boolean {
  return channelName?.startsWith("mpdm-") ?? false;
}

function groupDirectMessageMembers(channelName: string | null): string[] {
  if (!channelName) return [];
  return channelName
    .replace(/^mpdm-/, "")
    .replace(/-\d+$/, "")
    .split("--")
    .filter(Boolean);
}

const MEMBERSHIP_CHECK_BUDGET_MS = 1_500;

const ROSTER_ACK_BUDGET_MS = 2_000;

const ROLE_LINE_MAX = 200;

interface CommandReply {
  ack: SlackAck;
  respond: SlackRespond;
  receivedAt: number;
}

interface CommandAnswer {
  text: string;
  blocks?: SlackBlock[];
}

const WHISPER_ROOT_TTL_MS = 10 * 60_000;

export type FetchedImage = {
  block: ContentBlock;
  meta: { name: string; size: number };
};

export type FetchedFile = {
  name: string;
  bytes: Buffer;
  uploader: string;
  contentType?: string;
};

type DeliveredFile = {
  name: string;
  path: string;
  size: number;
  contentType?: string;
};

type TurnDelivery = { files: DeliveredFile[]; withheldNote: string };

type FetchedFailure = {
  name: string;
  kind: "image" | "file";
  plural?: true;
  reason: string;
};

type FetchAttachmentsResult = {
  images: FetchedImage[];
  files: FetchedFile[];
  later: SlackImageFile[];
  failures: FetchedFailure[];
  release: () => void;
};

const TOTAL_IMAGE_BYTES_CAP = 30 * 1_000_000;
const CONCURRENT_IMAGE_FETCH_LIMIT = 10;

function createSemaphore(max: number) {
  let active = 0;
  const queue: Array<() => void> = [];
  return {
    async acquire(): Promise<() => void> {
      if (active < max) active++;
      else await new Promise<void>((r) => queue.push(r));
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const next = queue.shift();
        if (next) next();
        else active--;
      };
    },
  };
}

const imageFetchSemaphore = createSemaphore(CONCURRENT_IMAGE_FETCH_LIMIT);

async function withheldCopy(
  gw: SlackGateway,
  teamId: SlackWorkspace,
  attachment: Exclude<InboundAttachment, { kind: "image" }>,
  noun: "image" | "file",
): Promise<string> {
  if (attachment.kind === "unreadable") {
    return attachment.retryable
      ? `it is ${attachment.description}, so the upload arrived incomplete. Try resending.`
      : `it is ${attachment.description}. The agent reads PNG, JPEG, GIF and WebP images.`;
  }
  const scopes = await grantedScopes(gw, teamId);
  return scopes && !scopes.has("files:read")
    ? "Slack returned a web page instead of the file — this install lacks the " +
        "`files:read` permission, so it cannot download attachments. Reinstall " +
        `the app with that scope and send the ${noun} again.`
    : "Slack returned a web page instead of the file, so the agent never saw " +
        `the ${noun}. That usually means the app cannot download attachments in ` +
        "this conversation — check that it is still installed and can read files.";
}

function describeSlackFile(f: SlackImageFile) {
  return { name: f.name, mimeType: f.mimetype };
}

function attachmentName(f: SlackImageFile): string {
  return promptSafeName(f.name || "file");
}

const OVER_HELD_BUDGET =
  "the agent is already holding as many attachments as it can at once. " +
  "Send it again in a moment.";

function megabytes(bytes: number): string {
  return (bytes / 1_000_000).toFixed(1);
}

async function fetchSlackAttachments(
  gateway: SlackGateway,
  files: SlackImageFile[] | undefined,
  uploader: string,
  budget: AttachmentBudget,
  teamId: SlackWorkspace,
  pictureDelivery: "shown" | "handed" = "shown",
): Promise<FetchAttachmentsResult> {
  const attachments = files ?? [];
  const shownAsPicture = (f: SlackImageFile) =>
    pictureDelivery === "shown" && wasSentAsImage(describeSlackFile(f));
  const pictures = attachments.filter(shownAsPicture);
  const documents = attachments.filter((f) => !shownAsPicture(f));

  const release = await imageFetchSemaphore.acquire();
  try {
    const images: FetchedImage[] = [];
    const staged: FetchedFile[] = [];
    const later: SlackImageFile[] = [];
    const failures: FetchedFailure[] = [];
    const claims: AttachmentClaim[] = [];

    const pictureBytes = pictures.reduce((sum, f) => sum + (f.size ?? 0), 0);
    const picturesOverCap = pictureBytes > TOTAL_IMAGE_BYTES_CAP;
    if (picturesOverCap) {
      failures.push({
        name: pictures.map(attachmentName).join(", "),
        kind: "image",
        plural: true,
        reason:
          `they total ${megabytes(pictureBytes)} MB, over the ` +
          `${(TOTAL_IMAGE_BYTES_CAP / 1_000_000).toFixed(0)} MB of images a ` +
          "single message can carry. Send smaller images or fewer at once.",
      });
    }

    let pictureBytesTaken = 0;
    for (const f of picturesOverCap ? [] : pictures) {
      const remaining = TOTAL_IMAGE_BYTES_CAP - pictureBytesTaken;
      const claim = budget.reserve(encodedFootprint(f.size || remaining));
      if (!claim) {
        failures.push({
          name: attachmentName(f),
          kind: "image",
          reason: OVER_HELD_BUDGET,
        });
        continue;
      }
      try {
        const bytes = Buffer.from(
          await gateway.downloadFile(f.url_private, remaining, teamId),
        );
        pictureBytesTaken += bytes.length;
        const attachment = classifyInboundAttachment(bytes);
        if (attachment.kind !== "image") {
          getLogger().warn(
            {
              file: attachmentName(f),
              claimedMimeType: f.mimetype,
              bytes: bytes.length,
              verdict: attachment.kind,
            },
            "slack.image.unreadable",
          );
          claim.release();
          failures.push({
            name: attachmentName(f),
            kind: "image",
            reason: await withheldCopy(gateway, teamId, attachment, "image"),
          });
          continue;
        }
        const data = bytes.toString("base64");
        claim.settle(data.length);
        claims.push(claim);
        images.push({
          block: { type: "image", data, mimeType: attachment.mimeType },
          meta: { name: attachmentName(f), size: f.size ?? bytes.length },
        });
      } catch (err) {
        claim.release();
        failures.push({
          name: attachmentName(f),
          kind: "image",
          reason:
            err instanceof FileTooLargeError
              ? `it is over the ${megabytes(TOTAL_IMAGE_BYTES_CAP)} MB of ` +
                "images a single message can carry."
              : `${formatError(err)}. Try resending.`,
        });
      }
    }

    let stagedBytes = 0;
    const overCap = (size: number): boolean =>
      size > MAX_FILE_BYTES || stagedBytes + size > TOTAL_FILE_BYTES_CAP;

    for (const f of documents) {
      const name = attachmentName(f);
      if (overCap(f.size ?? 0)) {
        later.push(f);
        continue;
      }
      const claim = budget.reserve(stagedFootprint(f.size || MAX_FILE_BYTES));
      if (!claim) {
        failures.push({ name, kind: "file", reason: OVER_HELD_BUDGET });
        continue;
      }
      try {
        const bytes = Buffer.from(
          await gateway.downloadFile(f.url_private, MAX_FILE_BYTES, teamId),
        );
        if (overCap(bytes.length)) {
          claim.release();
          later.push(f);
          continue;
        }
        const head = bytes.subarray(0, 8192).toString("latin1");
        const refused =
          looksLikeSignInPage(head) ||
          (classifyInboundAttachment(bytes).kind === "web_page" &&
            !(await hasScope(gateway, teamId, "files:read")));
        if (bytes.length === 0 || refused) {
          getLogger().warn(
            {
              file: name,
              claimedMimeType: f.mimetype,
              bytes: bytes.length,
              verdict: bytes.length === 0 ? "empty" : "refused",
            },
            "slack.file.unreadable",
          );
          claim.release();
          failures.push({
            name,
            kind: "file",
            reason:
              bytes.length === 0
                ? "it arrived empty, so the upload didn't complete. Try resending."
                : await withheldCopy(
                    gateway,
                    teamId,
                    { kind: "web_page" },
                    "file",
                  ),
          });
          continue;
        }
        stagedBytes += bytes.length;
        claim.settle(stagedFootprint(bytes.length));
        claims.push(claim);
        staged.push({
          name,
          bytes,
          uploader,
          ...(f.mimetype ? { contentType: f.mimetype } : {}),
        });
      } catch (err) {
        claim.release();
        if (err instanceof FileTooLargeError) {
          later.push(f);
          continue;
        }
        failures.push({
          name,
          kind: "file",
          reason: `${formatError(err)}. Try resending.`,
        });
      }
    }
    return {
      images,
      files: staged,
      later,
      failures,
      release: () => {
        for (const claim of claims) claim.release();
      },
    };
  } finally {
    release();
  }
}

type TurnAttachments = {
  images: FetchedImage[];
  files: FetchedFile[];
  withheldNote: string;
  release: () => void;
};

function renderLargeFilesNote(files: SlackImageFile[]): string {
  if (files.length === 0) return "";
  return (
    `\n\nToo large to be handed to you with this message, so not in your ` +
    `workspace yet:${files.map(attachmentMarker).join("")} When the request ` +
    `depends on such a file, call fetch_message_attachment with its fileId ` +
    `to write it there.`
  );
}

function renderWithheldNote(failures: FetchedFailure[]): string {
  if (failures.length === 0) return "";
  const list = failures.map((f) => `${f.name} (${f.reason})`).join("; ");
  return (
    `\n\nAn attachment on this message could not be read and was not ` +
    `included: ${list} Say so plainly if the question depends on seeing it — ` +
    `do not guess at its contents.`
  );
}

function renderTurnFiles(attachments: {
  images: FetchedImage[];
  files: FetchedFile[];
}): string {
  const list = [
    ...attachments.images.map(
      (i) => `${i.meta.name} (${megabytes(i.meta.size)} MB)`,
    ),
    ...attachments.files.map(
      (f) => `${f.name} (${megabytes(f.bytes.length)} MB)`,
    ),
  ];
  if (list.length === 0) return "";
  return `\nTurn included: ${list.join(", ")}.`;
}

const THREAD_LOOKBACK = 50;

const STALE_THREAD_CURSOR =
  "that cursor is not one this thread handed you — a cursor comes back " +
  "from a read of this same thread and reaches only backwards inside it, " +
  "so one from another thread, or naming a point this thread does not " +
  "reach, is refused rather than answered with some other window. Drop it " +
  "and read the thread again from its end.";

const CHANNEL_LOOKBACK = 100;

const STALE_CHANNEL_CURSOR =
  "that cursor is not one a read of this conversation's history handed " +
  "you — a cursor comes back from read_channel_history and reaches only " +
  "backwards inside the conversation it came from. Drop it and read again " +
  "without a cursor.";

const CHANNEL_HISTORY_UNIDENTIFIED =
  "this call could not be tied to the session making it, so the " +
  "conversation it may read is unknown and nothing was read";

function channelTurnReachRefusal(own: string, asked: string): string {
  const where = own
    ? `only that conversation's history, ${own}`
    : "no Slack history, since a Telegram chat has none";
  return (
    `a turn that answers in a messenger conversation reads ${where}; ` +
    `the people there may not be in ${asked}. Your owner can ask you to ` +
    "read it from a web chat."
  );
}

function channelHistoryNotOn(
  asked: string,
  readable: readonly { id: string }[],
): string {
  const where =
    readable.length === 0
      ? "and it is on nowhere for you"
      : `and it is on for you in ${readable.map((c) => c.id).join(", ")}`;
  return (
    `channel history is not on for you in ${asked}. You can read the ` +
    "history only of a conversation where it was turned on for you, " +
    `${where}. A person who may change it there turns it on.`
  );
}

const CHANNEL_CATCH_UP_CAP = 500;

const CATCH_UP_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * UNIT_BOUNDARY_DESCRIPTION: A window of a thread as an Agent reads it, shared by
 * the history a first turn in a thread is handed and by `read_thread`, so the
 * two cannot disagree about which window a long thread shows. With no `before`
 * the window is the thread's newest replies, which Slack serves in one read;
 * with one it is the replies just before that ts. The message that opened the
 * thread comes first whatever the window holds. `offsets` places each message
 * inside the window, the opener being 0, and `repliesBefore` counts the replies
 * older than the window; together they give a reply its position counted from
 * the thread's first reply, which does not change as the thread grows, unlike a
 * total. The count is the reply count Slack puts on the opener, less what sits
 * at or after the window, both taken from one Slack response so a reply posted
 * between two reads cannot shift it. Where it disagrees with Slack's own paging signal it
 * is dropped, because a reply number shown wrong misleads more than none. The
 * cursor reads the window just before this one.
 */
interface ThreadWindow {
  messages: SlackMessage[];
  offsets: Map<SlackMessage, number>;
  repliesBefore: number | null;
  hasEarlier: boolean;
  cursor: string | null;
}

const THREAD_COUNT_LIMIT = 1000;

async function countRepliesFrom(
  gateway: SlackGateway,
  args: {
    channel: string;
    threadTs: string;
    teamId: SlackWorkspace;
    from: string;
  },
): Promise<{ newer: number; total: number | undefined } | null> {
  const read = await gateway.getThreadReplies({
    channel: args.channel,
    threadTs: args.threadTs,
    teamId: args.teamId,
    limit: THREAD_COUNT_LIMIT,
    oldest: args.from,
    inclusive: true,
  });
  if (read.hasMore) return null;
  const opener = read.messages.find((message) => message.ts === args.threadTs);
  return {
    newer: read.messages.filter((message) => message !== opener).length,
    total: opener?.replyCount,
  };
}

async function readThreadWindow(
  gateway: SlackGateway,
  args: {
    channel: string;
    threadTs: string;
    teamId: SlackWorkspace;
    before?: string;
  },
): Promise<ThreadWindow> {
  const page = await gateway.getThreadReplies({
    channel: args.channel,
    threadTs: args.threadTs,
    teamId: args.teamId,
    limit: THREAD_LOOKBACK,
    ...(args.before !== undefined ? { latest: args.before } : {}),
  });
  const opener =
    page.messages.find((message) => message.ts === args.threadTs) ?? null;
  const replies = page.messages.filter((message) => message !== opener);
  const offsets = new Map<SlackMessage, number>(
    replies.map((message, i) => [message, i + 1]),
  );
  if (opener !== null) offsets.set(opener, 0);
  const after =
    args.before === undefined
      ? { newer: 0, total: opener?.replyCount }
      : await countRepliesFrom(gateway, { ...args, from: args.before });
  const counted =
    after !== null && after.total !== undefined
      ? after.total - after.newer - replies.length
      : null;
  const earliest = replies[0]?.ts;
  return {
    messages: opener !== null ? [opener, ...replies] : replies,
    offsets,
    repliesBefore:
      counted !== null && counted >= 0 && counted > 0 === page.hasMore
        ? counted
        : null,
    hasEarlier: page.hasMore,
    cursor:
      page.hasMore && earliest !== undefined
        ? formatThreadCursor({ threadTs: args.threadTs, before: earliest })
        : null,
  };
}

function markThreadWindow(
  lines: readonly string[],
  offsets: readonly number[],
  window: {
    threadTs: string;
    repliesBefore: number | null;
    hasEarlier: boolean;
    cursor: string | null;
    alwaysLabel: boolean;
  },
): { lines: string[]; windowed: boolean } {
  const plain = { lines: [...lines], windowed: false };
  const placed = lines.map((line, i) => ({ line, offset: offsets[i] ?? 0 }));
  const opening = placed.filter((p) => p.offset === 0);
  const replies = placed.filter((p) => p.offset > 0);
  const first = replies[0];
  const last = replies[replies.length - 1];
  if (first === undefined || last === undefined) return plain;
  if (!window.hasEarlier && !window.alwaysLabel) return plain;
  const { repliesBefore } = window;
  const marker = threadWindowMarker({
    threadTs: window.threadTs,
    hasEarlier: window.hasEarlier,
    cursor: window.cursor,
    shown:
      repliesBefore === null
        ? null
        : {
            repliesBefore,
            first: repliesBefore + first.offset,
            last: repliesBefore + last.offset,
          },
  });
  if (marker === null) return plain;
  return {
    lines: [
      ...opening.map((p) => p.line),
      marker,
      ...replies.map((p) => p.line),
    ],
    windowed: window.hasEarlier,
  };
}

interface ConversationRead extends SlackThreadRead {
  thread: ThreadWindow | null;
}

async function readConversation(
  gateway: SlackGateway,
  channel: string,
  threadTs: string | undefined,
  since: string | undefined,
  teamId: SlackWorkspace,
): Promise<ConversationRead> {
  if (threadTs !== undefined && since === undefined) {
    const thread = await readThreadWindow(gateway, {
      channel,
      threadTs,
      teamId,
    });
    return { messages: thread.messages, hasMore: false, thread };
  }
  if (threadTs !== undefined) {
    const read = await gateway.getThreadReplies({
      channel,
      threadTs,
      limit: THREAD_LOOKBACK,
      teamId,
      ...(since ? { oldest: since } : {}),
    });
    return { ...read, thread: null };
  }
  const read = await gateway.getChannelHistory({
    channel,
    limit: since === undefined ? CHANNEL_LOOKBACK : CHANNEL_CATCH_UP_CAP,
    teamId,
    ...(since ? { oldest: since } : {}),
  });
  return {
    messages: read.messages.slice().reverse(),
    hasMore: read.hasMore,
    thread: null,
  };
}

const NO_COMMIT = (): void => {};

interface CatchUpFrame {
  frame: { context?: string[]; contextLegend?: string; changed?: string[] };
  commit: () => void;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: A prompt and the boundary write that only becomes
 * true once the agent has it. The write is deferred rather than done where it is
 * computed, because a boundary that moves before the send would step over
 * messages a failed send never delivered — the loss the boundary exists to
 * prevent.
 */
interface BuiltPrompt {
  prompt: string | ContentBlock[];
  commit: () => void;
}

interface LabelledEntry {
  message: SlackMessage;
  footer: { agentId: string } | null;
}

function labelMessages(
  entries: LabelledEntry[],
  names: Map<string, string>,
  readingAgentId: string,
  bot: { userId: string | null; label: string },
  opts: { showThreadMarkers: boolean; showTs?: boolean },
): string[] {
  return entries.map((e) =>
    labelHistoryMessage(
      e.message,
      e.footer && {
        agentId: e.footer.agentId,
        name: names.get(e.footer.agentId) ?? e.footer.agentId,
      },
      readingAgentId,
      bot,
      opts,
    ),
  );
}

async function resolveAuthorNames(
  entries: LabelledEntry[],
  resolveAgentName: (agentId: string) => Promise<string>,
): Promise<Map<string, string>> {
  const authorIds = [
    ...new Set(entries.flatMap((e) => (e.footer ? [e.footer.agentId] : []))),
  ];
  return new Map(
    await Promise.all(
      authorIds.map(async (id) => [id, await resolveAgentName(id)] as const),
    ),
  );
}

async function getContextMessages(read: {
  gateway: SlackGateway;
  channel: string;
  teamId: SlackWorkspace;
  threadTs: string | undefined;
  readingAgentId: string;
  carried: readonly string[];
  bot: { userId: string | null; label: string };
  resolveAgentName: (agentId: string) => Promise<string>;
  catchUp: CatchUpSelection | null;
}): Promise<{
  lines: string[];
  offeredThreads: string[];
  hasThreadMarker: boolean;
  hasAttachmentMarker: boolean;
  hasAgentAuthored: boolean;
  hasCompanionAgent: boolean;
  hasUnattributedBot: boolean;
  readNewestTs: string | null;
  readHasMore: boolean;
  threadWindow: { windowed: boolean; cursor: string | null };
}> {
  const { bot, catchUp, threadTs } = read;
  const conversation = await readConversation(
    read.gateway,
    read.channel,
    threadTs,
    catchUp?.since,
    read.teamId,
  );

  const all = conversation.messages.map((message) => ({
    ts: message.ts,
    authorAgentId: agentAuthor(message)?.agentId ?? null,
    message,
  }));
  const carried = new Set(read.carried);
  const selected = catchUp
    ? selectUnseen(all, catchUp)
    : all.filter((e) => e.ts === undefined || !carried.has(e.ts));
  const entries = selected.map((e) => ({
    message: e.message,
    footer: e.authorAgentId ? { agentId: e.authorAgentId } : null,
  }));

  const names = await resolveAuthorNames(entries, read.resolveAgentName);

  const showThreadMarkers = threadTs === undefined;
  const labelled = labelMessages(entries, names, read.readingAgentId, bot, {
    showThreadMarkers,
  });
  const { thread } = conversation;
  const marked =
    thread !== null && threadTs !== undefined
      ? markThreadWindow(
          labelled,
          entries.map((e) => thread.offsets.get(e.message) ?? 0),
          {
            threadTs,
            repliesBefore: thread.repliesBefore,
            hasEarlier: thread.hasEarlier,
            cursor: thread.cursor,
            alwaysLabel: false,
          },
        )
      : { lines: labelled, windowed: false };
  const offered = showThreadMarkers
    ? entries.flatMap((e) =>
        marksThread(e.message) && e.message.ts !== undefined
          ? [e.message.ts]
          : [],
      )
    : [];
  return {
    lines: marked.lines,
    offeredThreads: offered,
    hasThreadMarker: offered.length > 0,
    hasAttachmentMarker: entries.some(
      (e) => (e.message.attachments ?? []).length > 0,
    ),
    hasAgentAuthored: entries.some((e) => e.footer !== null),
    hasCompanionAgent: entries.some((e) => isCompanionAgentPost(e.message)),
    hasUnattributedBot: entries.some(
      (e) => !e.footer && !!bot.userId && e.message.user === bot.userId,
    ),
    readNewestTs: newestTs(all),
    readHasMore: conversation.hasMore,
    threadWindow: {
      windowed: marked.windowed,
      cursor: marked.windowed ? (thread?.cursor ?? null) : null,
    },
  };
}

export interface SlackBoundConversation {
  id: string;
  teamId: SlackWorkspace;
  customEmoji?: string[] | null;
  history?: true;
  postOnly?: true;
}

export interface SlackBindingInfo {
  instanceName: string;
  owner: string;
  teamId: SlackWorkspace;
  ambient: boolean;
  history: boolean;
  isDefault: boolean;
}

/* UNIT_BOUNDARY_DESCRIPTION: `resolveSlackBindings` gives the Agents people in
 * a conversation can reach, so it leaves post-only bindings out and every
 * inbound path is closed to them. `resolveSlackPostOnly` gives those left out,
 * only so the conversation can be told which Agents may post there. */
export interface ChannelRegistry {
  resolveSlackPostOnly?(
    slackChannelId: string,
  ): Promise<Pick<SlackBindingInfo, "instanceName" | "owner" | "teamId">[]>;
  resolveSlackBindings(slackChannelId: string): Promise<SlackBindingInfo[]>;
  resolveSlackChannelsByInstance(
    agentId: string,
  ): Promise<SlackBoundConversation[]>;
}

export interface SlackWorker extends ChannelWorker, AddressedWorker {
  type: ChannelType.Slack;
  connect(): Promise<void>;
  placeOwnerRequest(approvalId: string): Promise<{ placed: number }>;
  ownerRequestWaitChanged(approvalId: string): Promise<void>;
  welcomeDm(
    instanceName: string,
    teamId: SlackWorkspace,
    dmChannelId: string,
  ): Promise<void>;
  settleOwnerRequest(approvalId: string): Promise<void>;
  ownerRequestSweep(): Promise<void>;
  ownerRequestAgentDeleted(agentId: string): Promise<void>;
  conversationStanding(
    slackChannelId: string,
    teamId: SlackWorkspace,
  ): Promise<SlackConversationStanding>;
  channelChoices(keycloakSub: string): Promise<SlackChannelChoices>;
  channelMembership(
    keycloakSub: string,
    slackChannelId: string,
    teamId: SlackWorkspace,
  ): Promise<SlackChannelMembership>;
  emailUserByEmail(
    email: string,
    teamId: SlackWorkspace,
  ): Promise<SlackEmailUser | null>;
  openDirectMessageWith(
    slackUserId: string,
    teamId: SlackWorkspace,
  ): Promise<SlackConversationLookup & { channelId?: string }>;
  conversationInfoOf(
    channelId: string,
    teamId: SlackWorkspace,
  ): Promise<SlackConversationLookup>;
  grantedScopesOf(teamId: SlackWorkspace): Promise<string[] | null>;
  /** UNIT_BOUNDARY_DESCRIPTION: tell the person who just bound an Agent into a
   *  DM the Bridge released that the DM stays closed. */
  notifyClosedBind(instanceName: string, slackChannelId: string): Promise<void>;
  /** UNIT_BOUNDARY_DESCRIPTION: an Agent changed, or with null any Agent
   *  may have, so its name, avatar and description are read again at its next
   *  post or roster, and a rename shows in Slack at once. */
  agentChanged(instanceName: string | null): void;
  start(instanceName: string): Promise<void>;
  stop(instanceName: string): Promise<void>;
  resolveConversationLabels(
    refs: SlackConversationRef[],
  ): Promise<SlackLabelledConversation[]>;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: What the worker needs to know about the DM Bridge:
 * whether a pairing was revoked, which closes turns and delivery into that DM
 * for that Agent whatever a binding or a link still says, and what an in-chat
 * unbind has to release. An unreadable answer counts as closed.
 */
export type SlackDmReleaseOutcome =
  "none" | "revoked" | "superseded" | "failed";

export interface SlackDmBridgePort {
  blocks(
    agentId: string,
    teamId: SlackWorkspace,
    dmChannelId: string,
  ): Promise<boolean>;
  releaseInChat(args: {
    agentId: string;
    teamId: SlackWorkspace;
    slackChannelId: string;
  }): Promise<SlackDmReleaseOutcome>;
  /** UNIT_BOUNDARY_DESCRIPTION: the records of an Agent in one conversation
   *  that are not active, wherever their workspace, so an ordinary bind into a
   *  DM the Bridge released can tell the person that the DM stays closed. */
  closedFor(
    agentId: string,
    slackChannelId: string,
  ): Promise<{ teamId: string; dmChannelId: string }[]>;
  /** UNIT_BOUNDARY_DESCRIPTION: the DMs this Bridge recorded in one workspace
   *  that are not finished, so an in-chat unbind can resolve and authorize a
   *  revoke whose binding is already gone. */
  pendingInChat(args: {
    teamId: SlackWorkspace;
    slackChannelId: string;
  }): Promise<
    { agentId: string; ownerSub: string; state: "active" | "revoking" }[]
  >;
  /* UNIT_BOUNDARY_DESCRIPTION: Disconnect on the Home tab — whether anything
   * reaches that DM, which is what the page offers the control for, and the one
   * transaction that closes it. Absent, the page offers no such control rather
   * than one that would close nothing. */
  homeDisconnect?: {
    connected(teamId: SlackWorkspace, dmChannelId: string): Promise<boolean>;
    /* UNIT_BOUNDARY_DESCRIPTION: whether this person closed this DM here before,
     * which is what lets them repeat the press when only a binding came back. */
    closed(teamId: SlackWorkspace, slackUserId: string): Promise<boolean>;
    disconnect(input: {
      teamId: SlackWorkspace;
      slackUserId: string;
      dmChannelId: string;
      /* UNIT_BOUNDARY_DESCRIPTION: the account the press is made for, or null for
       * the repeat a press of their own authorizes, which deletes no link. */
      ownerSub: string | null;
    }): Promise<
      {
        cardId: string;
        ownerSub: string;
        teamId: string;
        agentId: string;
        kind: "turn" | "background" | "call" | "question";
        dmChannel: string;
        messageTs: string;
      }[]
    >;
  };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The DM Bridge pairing a DM nothing answers yet with
 * the assistant of the person who wrote there. The mailbox is what Slack reports
 * for that person and only points at a candidate owner: the Bridge proves the
 * pairing itself, so a wrong one pairs nobody. Null is the ordinary answer.
 */
export type SlackDmPairingPort = (input: {
  teamId: SlackWorkspace;
  dmChannelId: string;
  slackUserId: string;
  email: string | null;
}) => Promise<{ agentId: string } | null>;

export interface SlackOAuthPending {
  slackUserId: string;
  channelId: string;
  teamId: string;
  codeVerifier: string;
  intent: "login" | "bind" | "onboard";
  createdAt: number;
}

type TurnWorkspace = (conversationId?: string) => SlackWorkspace | undefined;

function workspaceOf(
  bound: SlackBoundConversation[],
  conversationId: string | undefined,
  turnWorkspace: TurnWorkspace,
): SlackWorkspace | undefined {
  const workspaces = new Set(bound.map((c) => c.teamId));
  if (workspaces.size === 1) return [...workspaces][0];
  if (!conversationId) return turnWorkspace();
  return (
    bound.find((c) => c.id === conversationId)?.teamId ??
    turnWorkspace(conversationId)
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: who an Agent may message directly outside its
 * bound conversations — a 1:1 DM, by user id or DM id. Kept apart from the
 * channel rule on purpose: whether such DMs stay allowed is its own decision
 * (#6780), and it changes here alone. */
type RefuseDirectMessage = (
  conversationId: string,
  teamId: SlackWorkspace,
  user: string | null,
) => Promise<{ error: string } | null>;

/* UNIT_BOUNDARY_DESCRIPTION: `turnChannel` is the channel of the turn being
 * answered: someone spoke to the Agent there, so it may answer there as in a
 * bound conversation. */
interface OutboundReach {
  turnChannel?: string | undefined;
  refuseDirectMessage: RefuseDirectMessage;
}

/* UNIT_BOUNDARY_DESCRIPTION: `unbound` names a channel or group DM the Agent
 * is not connected to. Every tool refuses it; only a new top-level post may go
 * on to ask the owner to approve that one post. */
interface RefusedTarget {
  error: string;
  unbound?: { id: string; teamId: SlackWorkspace };
}

function refusePostOnly(
  bound: SlackBoundConversation[],
  conversationId: string,
  tool: string,
): { error: string } | null {
  return bound.find((c) => c.id === conversationId)?.postOnly
    ? {
        error:
          `${conversationId} is a post-only conversation: you may post a new ` +
          `top-level message there and edit your posts, and ${tool} is not ` +
          `available there`,
      }
    : null;
}

type AdmitTarget = (
  teamId: SlackWorkspace,
  conversationId: string,
) => Promise<{ error: string } | null>;

/* UNIT_BOUNDARY_DESCRIPTION: the one place every outbound post, reply and
 * thread resolves its destination, so it is also the one place the Bridge's
 * closure is checked for all of them: a target the worker may not send to is
 * refused before any persona, upload or message work starts. */
async function resolveOutboundTarget(
  gateway: SlackGateway,
  bound: SlackBoundConversation[],
  conversationId: string | undefined,
  turnWorkspace: TurnWorkspace,
  reach: OutboundReach,
  admit?: AdmitTarget,
): Promise<{ id: string; teamId: SlackWorkspace } | RefusedTarget> {
  const target = await resolveTarget(
    gateway,
    bound,
    conversationId,
    turnWorkspace,
    reach,
  );
  if ("error" in target) return target;
  return (admit ? await admit(target.teamId, target.id) : null) ?? target;
}

const APPROVED_OUTSIDE_LINE =
  "This agent is not connected here. Its owner approved this one post.";

const APPROVED_BOUND_LINE = "Its owner approved this post.";

/* UNIT_BOUNDARY_DESCRIPTION: Slack fetches a link or image of a post from its
 * own servers to preview it, a request no network rule or approval sees, so a
 * Restricted Agent's posts never preview (#7593). */
const RESTRICTED_UNFURL = { unfurlLinks: false, unfurlMedia: false } as const;

const RESTRICTED_POST_HELD =
  "you are a restricted agent: outside your owner's DM, every post waits " +
  "for your owner's approval";

const RESTRICTED_UNBOUND_DM_ERROR =
  "you are not connected to your owner's Slack DM yet, so there is no DM to " +
  "post into. Your owner connects it in Slack, in their own DM with the app; " +
  "your Channels settings show the command. A post into a channel needs no " +
  "connection: pass the channel's id as chatId, and it waits for your " +
  "owner's approval";

const RESTRICTED_NO_SLACK_ACCOUNT_ERROR =
  "your owner has not linked a Slack account, so it is not known which Slack " +
  "workspace you may post in. Ask them to link it in the web app, then post " +
  "again";

const RESTRICTED_GROUP_DM_ERROR =
  "you are a restricted agent, and a restricted agent posts into no group " +
  "DM, even with your owner's approval: everyone in it would read the post. " +
  "Say that you could not post there";

const RESTRICTED_PLAIN_TEXT_ERROR =
  "you are a restricted agent: outside your owner's DM you may post only " +
  "plain text, which your owner approves before it is sent — no blocks, " +
  "cards or files";

const RESTRICTED_BLOCKS_ERROR =
  "you are a restricted agent: your Slack messages are plain text, shown " +
  "exactly as you write them, so blocks are refused. A card, an image or a " +
  "button names an address that Slack would load. Send the content as text, " +
  "or attach a file";

/* UNIT_BOUNDARY_DESCRIPTION: the name of a file as the text of a Restricted
 * Agent's post that holds the file alone. The Agent chooses the name, and
 * Slack reads a post's text for addresses, so the name keeps only letters,
 * digits and a few marks: it can no longer be read as an address. */
function restrictedFileLabel(filename: string): string {
  return filename.replace(/[^\p{L}\p{N} ._-]/gu, "_");
}

function restrictedRefusal(tool: string): { error: string } {
  return {
    error:
      `you are a restricted agent: ${tool} is available only in your ` +
      `owner's DM. Elsewhere, use post: your owner approves each post ` +
      `before it is sent`,
  };
}

function notConnectedError(
  conversationId: string,
  bound: SlackBoundConversation[],
): string {
  return (
    `${conversationId} is not a conversation you are connected to. You may ` +
    `reach only the conversations you are connected to ` +
    `(${bound.map((c) => c.id).join(", ")}) and direct messages. Do not ` +
    `post into another conversation instead: say that you could not reach ` +
    `${conversationId}, and that your owner can connect it to you if you ` +
    `should use it`
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: an Agent posts into a channel only when the
 * channel is bound to it — the binding is the channel's consent (#6780). A
 * channel its owner is in, or one the bot happens to be in, is not enough: the
 * people there never connected the Agent. */
async function resolveTarget(
  gateway: SlackGateway,
  bound: SlackBoundConversation[],
  conversationId: string | undefined,
  turnWorkspace: TurnWorkspace,
  reach: OutboundReach,
): Promise<{ id: string; teamId: SlackWorkspace } | RefusedTarget> {
  if (!conversationId) {
    const home = bound.filter((c) => !c.postOnly);
    if (home.length === 1) return { id: home[0]!.id, teamId: home[0]!.teamId };
    if (home.length === 0)
      return {
        error:
          `this agent is connected only to post-only Slack conversations ` +
          `(${bound.map((c) => c.id).join(", ")}), and none of them is a ` +
          "default — pass the id of the one you mean as chatId",
      };
    return {
      error:
        `this agent is connected to ${bound.length} Slack conversations ` +
        `(${bound.map((c) => c.id).join(", ")}) and cannot tell which one ` +
        "you mean — pass one of these ids as chatId",
    };
  }
  const boundTarget = bound.find((c) => c.id === conversationId);
  if (boundTarget) {
    return { id: boundTarget.id, teamId: boundTarget.teamId };
  }

  const teamId = workspaceOf(bound, conversationId, turnWorkspace);
  if (teamId === undefined) {
    return {
      error:
        `${conversationId} is not one of this agent's conversations, and the ` +
        `agent is connected to more than one Slack workspace — reach it from a ` +
        `conversation in the workspace it belongs to`,
    };
  }

  if (/^[UW][A-Z0-9]+$/.test(conversationId)) {
    const refused = await reach.refuseDirectMessage(
      conversationId,
      teamId,
      conversationId,
    );
    if (refused) return refused;
    try {
      return {
        id: await gateway.openDirectMessage(conversationId, teamId),
        teamId,
      };
    } catch (err) {
      return {
        error: `could not open a direct message with ${conversationId}: ${formatError(err)}`,
      };
    }
  }
  const answering = conversationId === reach.turnChannel;
  const directMessage = isDirectMessageId(conversationId);
  if (!answering && !directMessage) {
    return {
      error: notConnectedError(conversationId, bound),
      unbound: { id: conversationId, teamId },
    };
  }
  let lookup: SlackConversationLookup;
  try {
    lookup = await gateway.getConversationInfo(conversationId, teamId);
  } catch (err) {
    return {
      error: `could not resolve conversation ${conversationId}: ${formatError(err)}`,
    };
  }
  const info = match(lookup)
    .with({ kind: "found" }, (found) => found)
    .with({ kind: "not-found" }, { kind: "no-credential" }, () => null)
    .exhaustive();
  if (!info) {
    return {
      error: `conversation ${conversationId} not found — if it is a private channel, the bot must be invited to it first (/invite)`,
    };
  }
  if (!info.isMember) {
    return {
      error: `the bot is not a member of ${conversationId} — invite it to the channel first (/invite)`,
    };
  }
  if (!answering) {
    const refused = await reach.refuseDirectMessage(
      conversationId,
      teamId,
      info.isDirectMessage ? info.directMessageUser : null,
    );
    if (refused) return refused;
  }
  return { id: conversationId, teamId };
}

/* UNIT_BOUNDARY_DESCRIPTION: Slack refusing the call carries its error code,
 * and that is the one answer that proves nothing was posted. Any other
 * failure — a dropped socket, a timeout, an answer nobody saw — stays a plain
 * error, so a caller that must not repeat a message can tell the two apart. */
function sendFailure(err: unknown): { error: string; refused?: string } {
  const data = (err as { data?: { error?: unknown } } | null)?.data;
  const refusal = typeof data?.error === "string" ? data.error : null;
  return refusal
    ? { error: formatError(err), refused: refusal }
    : { error: formatError(err) };
}

export const TURN_LINGER_MS = 60 * 60_000;

const MAY_STILL_RUN_REASONS = new Set([
  "acp-error",
  "relay-lost",
  "turn-stalled",
]);

function mayLeaveHarnessRunning(
  ghostTurn: boolean,
  failureReason: string | undefined,
): boolean {
  return (
    ghostTurn ||
    (failureReason !== undefined && MAY_STILL_RUN_REASONS.has(failureReason))
  );
}

export interface UnansweredFollowUp {
  eventTs: string;
  speaker?: string;
  text?: string;
}

function followUpNudge(
  threadTs: string,
  followUps: readonly UnansweredFollowUp[],
): string {
  return [
    "<turn-undelivered>",
    "You replied in this Slack conversation, but these messages arrived while you were working and got no answer:",
    ...followUps.map(
      (m) => `[ts ${m.eventTs}] ${m.speaker ?? "someone"}: ${m.text ?? ""}`,
    ),
    `Answer only these messages now with the reply tool (threadTs="${threadTs}"); do not repeat what you already posted.`,
    "If they need no answer, call no_reply_needed instead.",
    "</turn-undelivered>",
  ].join("\n");
}

export function undeliveredNudge(
  threadTs: string,
  opts: {
    sawFailure: boolean;
    outOfMemory?: boolean;
    followUps?: readonly UnansweredFollowUp[];
  },
): string {
  if (opts.followUps !== undefined && opts.followUps.length > 0)
    return followUpNudge(threadTs, opts.followUps);
  return [
    "<turn-undelivered>",
    opts.sawFailure
      ? "Your previous turn in this Slack thread ended without a reply being posted, and the person was already told the turn had gone wrong — so they are waiting on an answer, knowing only that something failed."
      : "Your previous turn in this Slack thread ended without a reply being posted — the person waiting in the thread never saw an answer.",
    ...(opts.outOfMemory
      ? [
          "The turn was cut short because the agent ran out of memory and restarted. " +
            "Tell the person so, and that only a platform operator can raise the " +
            "owner's memory budget, which is what would give the agent more room.",
        ]
      : []),
    `Post your result now with the reply tool (threadTs="${threadTs}").`,
    ...(opts.sawFailure || opts.outOfMemory
      ? []
      : [
          "Write it as the answer they are waiting for, not as a correction: " +
            "do not mention this notice and do not apologise for the delay — " +
            "the only thing they ever see is what you post.",
        ]),
    "If silence was deliberate, call no_reply_needed instead.",
    "</turn-undelivered>",
  ].join("\n");
}

const USER_CACHE_TTL_MS = 10 * 60_000;

const CONVERSATION_LABEL_TTL_MS = 5 * 60_000;

const PENDING_POST_DELETE_TTL_MS = 15 * 60_000;

const SLACK_MAX_BLOCKS = 50;

const PASSED_CLICK_TTL_MS = 60_000;

const FIELD_CHANGE_QUIET_MS = 1_500;

const FILE_SHARE_TS_ATTEMPTS = 10;

const FILE_SHARE_TS_POLL_MS = 300;

const userLookupSemaphore = createSemaphore(5);

const conversationInfoSemaphore = createSemaphore(5);

function conversationKey(ref: SlackConversationRef): string {
  return `${ref.teamId}/${ref.channelId}`;
}

function normalizeSlackUserId(input: string): string | null {
  const bare = input.trim().replace(/^<@/, "").replace(/>$/, "").split("|")[0]!;
  return /^[UW][A-Z0-9]+$/i.test(bare) ? bare.toUpperCase() : null;
}

async function grantedScopes(
  gw: SlackGateway,
  teamId: SlackWorkspace,
): Promise<Set<string> | null> {
  try {
    return await gw.getGrantedScopes(teamId);
  } catch {
    return null;
  }
}

async function hasScope(
  gw: SlackGateway,
  teamId: SlackWorkspace,
  scope: string,
): Promise<boolean> {
  const scopes = await grantedScopes(gw, teamId);
  return !scopes || scopes.has(scope);
}

function signsAgentPosts(scopes: Set<string> | null): boolean {
  return !scopes?.has("chat:write.customize");
}

const SCOPE_WITHHELD_USERS =
  "this workspace did not grant the permission to look people up (users:read)";
const SCOPE_WITHHELD_REACTIONS =
  "this workspace did not grant the permission to read reactions (reactions:read)";

const AGENT_SIGNATURE_RE = /^\S+\s+\*[^*\n]*\*\s+/;

type AgentPersona = {
  persona: Pick<SlackPostMessage, "username" | "iconUrl">;
  sign: (text: string, bold: "*" | "**" | "") => string;
  emoji: string;
};

async function withoutAgentSignature<
  T extends { text: string; sender: SlackSender; teamId: SlackWorkspace },
>(gw: SlackGateway, event: T): Promise<T> {
  if (event.sender.kind !== "agent") return event;
  if (!signsAgentPosts(await grantedScopes(gw, event.teamId))) return event;
  return { ...event, text: event.text.replace(AGENT_SIGNATURE_RE, "") };
}

const SCOPE_CAPABILITIES: Array<{ scope: string; backs: string }> = [
  { scope: "app_mentions:read", backs: "answering mentions" },
  { scope: "chat:write", backs: "posting replies" },
  { scope: "files:read", backs: "reading the files people attach" },
  { scope: "files:write", backs: "sending files into a channel" },
  { scope: "channels:history", backs: "reading channel history for context" },
  { scope: "im:history", backs: "answering direct messages" },
  { scope: "reactions:write", backs: "the agent's own emoji reactions" },
  { scope: "users:read", backs: "telling the agent who people are" },
  { scope: "reactions:read", backs: "reading the reactions on a message" },
  { scope: "channels:read", backs: "posting outside the bound channel" },
];

async function reportMissingPermissions(
  gw: SlackGateway,
  teamId: SlackWorkspace,
): Promise<void> {
  const scopes = await grantedScopes(gw, teamId);
  if (!scopes) return;
  const missing = SCOPE_CAPABILITIES.filter((c) => !scopes.has(c.scope));
  if (missing.length === 0) return;
  getLogger().warn(
    {
      teamId,
      missing: missing.map((m) => m.scope),
      affects: missing.map((m) => m.backs),
    },
    `slack.permissions.missing: the Slack app lacks ${missing
      .map((m) => `${m.scope} (${m.backs})`)
      .join(
        ", ",
      )}. Reinstall the app to grant them — an app already installed ` +
      `keeps the permissions it was installed with.`,
  );
}

async function turnContractContext(
  gw: SlackGateway,
  channel: string,
  eventTs: string,
  teamId: SlackWorkspace,
  opts?: { batched?: boolean },
): Promise<{
  canLookupUsers: boolean;
  permalink: string | null;
  botUserId: string | null;
}> {
  const [lookup, permalink, botUserId] = await Promise.all([
    hasScope(gw, teamId, "users:read"),
    opts?.batched
      ? Promise.resolve(null)
      : gw.getPermalink(channel, eventTs, teamId).catch(() => null),
    gw.getBotUserId(teamId).catch(() => null),
  ]);
  return { canLookupUsers: lookup, permalink, botUserId };
}

/** UNIT_BOUNDARY_DESCRIPTION: holds a harness's permission prompt of an
 *  addressed Slack turn for the agent's owner, who answers it on the turn
 *  card; null leaves the prompt to the relay's refusal. */
export type OwnerPromptHold = (request: {
  agentId: string;
  ownerSub: string;
  sessionId: string;
  rpcId: number | string;
  toolCall: unknown;
  options: unknown;
  slackTurn: {
    teamId: string;
    channelId: string;
    threadTs: string;
    startedBy: string | null;
  };
  signal: AbortSignal;
  stop: AbortSignal;
  decidedAt: number;
}) => Promise<PermissionHold | null>;

export type SlackWorkerDeps = {
  makeAcpClient: AcpClientFactory;
  channelPair?: ChannelPair;
  createGateway: () => SlackGateway;
  agents: () => AgentsService;
  templateDescription?: (templateId: string) => Promise<string | null>;
  identityLinks: IdentityLinkService;
  oauthConfig: KeycloakOAuthConfig;
  pendingOAuthFlows: TtlStore<SlackOAuthPending>;
  getInstanceOwner: (agentId: string) => Promise<string | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: whether the Agent is a Restricted Agent, by its
   * own mark or its parent's. Its words then reach only its owner's DM unless
   * the owner approved them. */
  isRestricted: (agentId: string) => Promise<boolean>;
  ownerDisplayName: (sub: string) => Promise<string | null>;
  channelRegistry: ChannelRegistry;
  unbindSlackChannel: (
    agentId: string,
    slackChannelId: string,
  ) => Promise<void>;
  /* UNIT_BOUNDARY_DESCRIPTION: The DM Bridge's records, as the worker needs
   * them: whether a DM's pairing was revoked (turns and delivery there are then
   * closed, whatever the binding or link still says), and what an in-chat
   * unbind leaves behind — the threads that Agent's Sessions owned there and
   * the email pairing that put them there. */
  dmBridges?: SlackDmBridgePort;
  /* UNIT_BOUNDARY_DESCRIPTION: what a person wrote in a DM before it was
   * connected to anything, so the assistant they just connected answers it
   * instead of greeting an empty conversation. Kept where every replica reads
   * it, because the sign-in finishes on whichever replica answers the browser. */
  pendingDmMessages?: TtlStore<SlackMentionEvent[]>;
  dmPairing?: SlackDmPairingPort;
  /* UNIT_BOUNDARY_DESCRIPTION: the Home tab's two reads: the account a link names
   * for a Slack person in one workspace, so a link proven in another workspace
   * never shows its owner's agents here, and that owner's agents as an id and a
   * name — a projection, since the page needs nothing else and Slack is not where
   * an agent's settings belong. */
  slackOwnerIn: (
    teamId: SlackWorkspace,
    slackUserId: string,
  ) => Promise<string | null>;
  ownedAgentNames: (
    ownerSub: string,
  ) => Promise<{ id: string; name: string }[]>;
  setSlackChannelAmbient: (
    agentId: string,
    slackChannelId: string,
    ambient: boolean,
  ) => Promise<void>;
  setSlackChannelHistory: (
    agentId: string,
    slackChannelId: string,
    history: boolean,
  ) => Promise<void>;
  agentsFor: (owner: string) => AgentsService;
  ignoredApps: SlackIgnoredApps;
  loopGuardDrops?: Pick<SlackLoopGuardDropsRepository, "record">;
  setSlackDefault: (
    agentId: string,
    slackChannelId: string,
  ) => Promise<boolean>;
  brand: { name: string; short: string };
  isTermsAccepted: (sub: string) => Promise<boolean>;
  spendHold?: ChannelSpendHold;
  providerOutage?: ChannelProviderOutage;
  linkArtifacts: LinkOutboundArtifacts;
  uiBaseUrl: string;
  attendance: ChannelTurnAttendance;
  ownerRequestReach?: (
    agentId: string,
    teamId?: SlackWorkspace,
  ) => Promise<OwnerRequestReach>;
  ownerRequestsOptIn?: OwnerRequestsOptIn;
  holdOwnerPrompt?: OwnerPromptHold;
  ownerRequests?: OwnerRequestPortsForSlack;
  ownerRequestHoldMs?: number;
  ownerActive?: (ownerSub: string) => Promise<boolean>;
  workspaceFiles: AgentWorkspaceFilesFactory;
  fileStreams: AgentFileStreamsFactory;
  listWorkspaces: () => Promise<SlackWorkspace[]>;
  emit?: (event: DomainEvent) => void;
  settleMs?: number;
  fieldChangeQuietMs?: number;
  wakeWait?: WakeWaitOptions;
  readPodRestarts?: (agentId: string) => Promise<PodRestartState | null>;
  ownedThreads?: SlackOwnedThreads;
  untaggedReplyNotes?: SlackUntaggedReplyNotes;
  untaggedNoteQuietMs?: number;
};

const FIRST_LINE_MAX = 200;

/* UNIT_BOUNDARY_DESCRIPTION: the agent-runtime's surface for a message no
 * viewer typed that may still join a running turn, the one a message from
 * another of the Agent's Sessions carries. A reply in a thread a Session
 * started is the same kind of message. */
const MESSAGE_SURFACE = "message";

/* UNIT_BOUNDARY_DESCRIPTION: a turn whose conversation the Bridge released
 * while the machinery was still getting ready. It ends the turn quietly — the
 * person is long gone from that DM — and is never reported as a model failure. */
class ReleasedConversationError extends Error {
  readonly released = true;
}

const BRIDGE_CLOSED_COPY =
  "The DM Bridge released this conversation, so this agent no longer reaches it here. " +
  "Ask its owner to connect it again.";

const BRIDGE_UNKNOWN_COPY =
  "Could not check whether this conversation still reaches the agent, so nothing was sent.";

/* UNIT_BOUNDARY_DESCRIPTION: how long a message written into a DM that answers
 * nothing is kept for the answer it is about to get: the sign-in it waits for
 * expires in ten minutes, so nothing can be handed over later than that. */
export const PENDING_DM_TTL_MS = 10 * 60 * 1000;

/* UNIT_BOUNDARY_DESCRIPTION: how many messages a person can write into an
 * unconnected DM and still have answered by the assistant they connect: the
 * newest few, so a paste of many lines cannot become a queue the assistant
 * answers one by one. */
const PENDING_DM_MAX = 5;

export function createSlackWorker(deps: SlackWorkerDeps): SlackWorker {
  const {
    makeAcpClient,
    channelPair,
    createGateway,
    agents,
    identityLinks,
    oauthConfig,
    pendingOAuthFlows,
    getInstanceOwner,
    isRestricted,
    ownerDisplayName,
    channelRegistry,
    unbindSlackChannel,
    dmBridges,
    pendingDmMessages = createMemoryTtlStore<SlackMentionEvent[]>(
      PENDING_DM_TTL_MS,
    ),
    dmPairing,
    slackOwnerIn,
    ownedAgentNames,
    setSlackChannelAmbient,
    setSlackChannelHistory,
    agentsFor,
    ignoredApps,
    loopGuardDrops,
    setSlackDefault,
    brand,
    isTermsAccepted,
    spendHold,
    providerOutage = async () => null,
    linkArtifacts,
    uiBaseUrl,
    attendance,
    workspaceFiles,
    fileStreams,
    listWorkspaces,
    emit = defaultEmit,
    settleMs = 0,
    fieldChangeQuietMs = FIELD_CHANGE_QUIET_MS,
    wakeWait = {},
    readPodRestarts = async () => null,
    ownedThreads = createMemorySlackOwnedThreads(),
    untaggedReplyNotes = createMemorySlackUntaggedReplyNotes(),
    untaggedNoteQuietMs = UNTAGGED_NOTE_QUIET_MS,
  } = deps;
  const brandShort = brand.short;
  const webBase = webAppBase(uiBaseUrl);
  const channelRules = slackRules({
    brand,
    webLinks: slackWebLinks(uiBaseUrl),
  });
  let gateway: SlackGateway | null = null;

  /* UNIT_BOUNDARY_DESCRIPTION: A DM the Bridge revoked admits no turn and takes
   * no delivery, even while a binding or an OAuth link still reaches it. Only a
   * DM can carry a Bridge record, so nothing else pays for the check, and a
   * record this call cannot read closes the conversation rather than opening it.
   */
  async function bridgeClosed(
    agentId: string,
    teamId: SlackWorkspace,
    channelId: string,
  ): Promise<{ error: string } | null> {
    if (!dmBridges || !isDirectMessageId(channelId)) return null;
    try {
      return (await dmBridges.blocks(agentId, teamId, channelId))
        ? { error: BRIDGE_CLOSED_COPY }
        : null;
    } catch (err) {
      getLogger().warn(
        { agentId, channelId, code: slackErrorCode(err) },
        "slack.dm_bridge.unreadable",
      );
      return { error: BRIDGE_UNKNOWN_COPY };
    }
  }

  /* UNIT_BOUNDARY_DESCRIPTION: whether the conversation of an owned thread is
   * one the Agent still holds: a channel through its binding, and a direct
   * message whether or not it has a row of its own, because a thread can be
   * started in a DM that was never bound. A post-only binding holds nobody, so
   * it answers no. */
  function ownedConversationHeld(
    connected: SlackBoundConversation[],
    channelId: string,
  ): boolean {
    const here = connected.find((c) => c.id === channelId);
    if (here) return here.postOnly !== true;
    return isDirectConversation(channelId);
  }

  async function linkedWorkspaces(
    links: { teamId: string | null }[],
  ): Promise<SlackWorkspace[]> {
    return [
      ...new Set([
        ...(await listWorkspaces()),
        ...links.flatMap((l) => (l.teamId === null ? [] : [l.teamId])),
      ]),
    ];
  }

  async function mayMessageDirectly(
    gw: SlackGateway,
    instanceName: string,
    userId: string,
    teamId: SlackWorkspace,
  ): Promise<boolean> {
    const owner = await getInstanceOwner(instanceName);
    if (owner) {
      const ownerUsers = await identityLinks.externalUsersOf("slack", owner);
      if (ownerUsers.includes(userId)) return true;
    }
    if (await restrictedAgent(instanceName)) return false;
    const bound = (
      await channelRegistry.resolveSlackChannelsByInstance(instanceName)
    ).filter((c) => c.teamId === teamId && !c.postOnly);
    for (const { id } of bound.filter((c) => isDirectMessageId(c.id))) {
      const lookup = await gw.getConversationInfo(id, teamId);
      if (lookup.kind === "found" && lookup.directMessageUser === userId)
        return true;
    }
    const boundIds = new Set(bound.map((c) => c.id));
    const shared = await gw.listSharedChannels(userId, teamId);
    return shared.some((id) => boundIds.has(id));
  }

  async function refuseOutsideDirectReach(
    gw: SlackGateway,
    instanceName: string,
    conversationId: string,
    teamId: SlackWorkspace,
    user: string | null,
  ): Promise<{ error: string } | null> {
    if (!user) {
      return {
        error: `could not tell who ${conversationId} is a direct message with, so it is not one you may post into`,
      };
    }
    let allowed: boolean;
    try {
      allowed = await mayMessageDirectly(gw, instanceName, user, teamId);
    } catch (err) {
      return {
        error: `could not check whether you may message ${user} directly: ${formatError(err)}`,
      };
    }
    return allowed
      ? null
      : {
          error:
            `${user} is not your owner, nor in a conversation you are ` +
            `connected to. You may message directly only your owner, the ` +
            `person in a 1:1 DM you are connected to, and the members of ` +
            `channels you are connected to`,
        };
  }

  function directReach(
    gw: SlackGateway,
    instanceName: string,
  ): RefuseDirectMessage {
    return (conversationId, teamId, user) =>
      refuseOutsideDirectReach(gw, instanceName, conversationId, teamId, user);
  }

  /* UNIT_BOUNDARY_DESCRIPTION: a mark that cannot be read counts as
   * restricted, so a lookup failure never opens a conversation. */
  const restrictedAgent = (agentId: string): Promise<boolean> =>
    isRestricted(agentId).catch((err: unknown) => {
      getLogger().warn(
        { agentId, err },
        "slack.restricted_lookup.failed; treating the agent as restricted",
      );
      return true;
    });

  /* UNIT_BOUNDARY_DESCRIPTION: whether a Restricted Agent's words would reach
   * someone other than its owner at this target: anything but a 1:1 DM with
   * one of the owner's linked Slack accounts in that workspace. A target that
   * cannot be checked counts as outside. Always false for an Agent without
   * the mark. */
  async function restrictedOutside(
    gw: SlackGateway,
    instanceName: string,
    target: { id: string; teamId: SlackWorkspace },
  ): Promise<boolean> {
    if (!(await restrictedAgent(instanceName))) return false;
    /* UNIT_BOUNDARY_DESCRIPTION: a DM bound to a Restricted Agent so that
     * people talk to it is its owner's own, since no other DM is ever bound so
     * (the bind checks, and the start-up confinement of older bindings), so it
     * is known without asking Slack, which needs a scope to look at a DM. */
    if (isDirectMessageId(target.id)) {
      const bound = (
        await channelRegistry
          .resolveSlackChannelsByInstance(instanceName)
          .catch(() => [])
      ).find((c) => c.id === target.id && c.teamId === target.teamId);
      if (bound && bound.postOnly !== true) return false;
    }
    const owner = await getInstanceOwner(instanceName).catch(() => null);
    if (owner === null) return true;
    return !(await isOwnerDirectMessage(gw, owner, target).catch(() => false));
  }

  /* UNIT_BOUNDARY_DESCRIPTION: whether a target is a group DM, where a
   * Restricted Agent never posts, approved or not: every member would read
   * it. One that cannot be checked counts as one. */
  async function isGroupDirectMessageTarget(
    gw: SlackGateway,
    target: { id: string; teamId: SlackWorkspace },
  ): Promise<boolean> {
    if (isDirectMessageId(target.id) || /^[UW][A-Z0-9]+$/.test(target.id))
      return false;
    try {
      const info = await gw.getConversationInfo(target.id, target.teamId);
      return info.kind !== "found" || info.isGroupDirectMessage;
    } catch {
      return true;
    }
  }

  async function isOwnerDirectMessage(
    gw: SlackGateway,
    owner: string,
    target: { id: string; teamId: SlackWorkspace },
  ): Promise<boolean> {
    let counterpart: string | null;
    if (/^[UW][A-Z0-9]+$/.test(target.id)) counterpart = target.id;
    else {
      const info = await gw.getConversationInfo(target.id, target.teamId);
      counterpart =
        info.kind === "found" &&
        info.isDirectMessage &&
        !info.isGroupDirectMessage
          ? info.directMessageUser
          : null;
    }
    if (counterpart === null) return false;
    return (await ownerSlackUserIds(owner, target.teamId)).has(counterpart);
  }

  async function ownerSlackUserIds(
    owner: string,
    teamId: SlackWorkspace,
  ): Promise<Set<string>> {
    const links = await identityLinks.externalLinksOf("slack", owner);
    return new Set(
      links.filter((l) => l.teamId === teamId).map((l) => l.externalUserId),
    );
  }

  async function linkForTarget(
    gw: SlackGateway,
    instanceName: string,
    target: { id: string; teamId: SlackWorkspace },
    payload: { text: string; card?: ChannelCard | undefined },
  ): Promise<{ text: string; card?: ChannelCard } | { error: string }> {
    let scope: Promise<{
      owner: string | null;
      ownerDirectMessage: boolean;
    }> | null = null;
    const boundScope = () =>
      (scope ??= (async () => {
        const owner = await getInstanceOwner(instanceName).catch(() => null);
        if (owner === null) return { owner, ownerDirectMessage: false };
        try {
          return {
            owner,
            ownerDirectMessage: await isOwnerDirectMessage(gw, owner, target),
          };
        } catch (err) {
          getLogger().warn(
            { agentId: instanceName, code: slackErrorCode(err) },
            "slack.owner_dm_lookup.failed",
          );
          return { owner, ownerDirectMessage: false };
        }
      })());
    return linkOutboundArtifacts(payload, async (text) => {
      const { owner, ownerDirectMessage } = await boundScope();
      return linkArtifacts({
        agentId: instanceName,
        owner,
        surface: "Slack",
        ownerDirectMessage,
        text,
      });
    });
  }

  type TurnRef = {
    channel: string;
    threadTs: string;
    eventTs: string;
    teamId: SlackWorkspace;
    sessionId?: string;
    releaseAttendance?: () => void;
    posted?: boolean;
    messaged?: boolean;
    declined?: boolean;
    forwarded?: boolean;
    handedOff?: boolean;
    text?: string;
    replyText?: string;
    replyTexts?: string[];
    replyTs?: Array<string | undefined>;
    ambient?: boolean;
    slackUserId?: string;
    hasThread?: boolean;
    hadAttachments?: boolean;
    whisper?: SlackTurnWhisper;
    steered?: boolean;
    speaker?: string;
    addressed?: boolean;
    menuHintGiven?: boolean;
  };

  type AddressedMessage = {
    text: string;
    eventTs: string;
    slackUserId: string;
    speaker?: string;
    sender?: SlackSender;
    inThread: boolean;
    edited?: true;
  };

  const botPosts = createBotPostRateLimit();

  const undeliveredPosts = createUndeliveredPosts();

  async function memberConversation(
    gw: SlackGateway,
    conversation: { id: string; teamId: SlackWorkspace },
  ): Promise<{ label: string | null } | { error: string }> {
    let lookup: SlackConversationLookup;
    try {
      lookup = await gw.getConversationInfo(
        conversation.id,
        conversation.teamId,
      );
    } catch (err) {
      return {
        error: `could not resolve conversation ${conversation.id}: ${formatError(err)}`,
      };
    }
    if (lookup.kind !== "found")
      return {
        error: `conversation ${conversation.id} not found — if it is a private channel, the bot must be invited to it first (/invite)`,
      };
    if (!lookup.isMember)
      return {
        error: `the bot is not a member of ${conversation.id} — invite it to the channel first (/invite)`,
      };
    return { label: lookup.name ? `#${lookup.name}` : null };
  }

  async function outsidePostRequest(
    gw: SlackGateway,
    refused: { error: string; unbound: { id: string; teamId: SlackWorkspace } },
    restricted = false,
  ): Promise<ChannelSendResult> {
    const member = await memberConversation(gw, refused.unbound);
    if ("error" in member) return member;
    return {
      error: refused.error,
      outside: {
        conversationId: refused.unbound.id,
        teamId: refused.unbound.teamId,
        ...(member.label ? { label: member.label } : {}),
        ...(restricted ? { restricted: true as const } : {}),
      },
    };
  }

  /* UNIT_BOUNDARY_DESCRIPTION: a Restricted Agent's post into a channel while
   * it is bound to nothing. Its owner approves each such post, so it needs no
   * binding first: the owner's DM is for talking with the Agent, not for
   * posting elsewhere. With no binding to tell the workspace, the channel is
   * looked for only in the workspaces its owner has a linked account in, so
   * the Agent learns of no channel elsewhere. Nothing is posted here. */
  async function unboundRestrictedPost(
    gw: SlackGateway,
    instanceName: string,
    text: string,
    conversationId: string | undefined,
    plainText: boolean,
  ): Promise<ChannelSendResult> {
    if (
      !conversationId ||
      isDirectMessageId(conversationId) ||
      /^[UW][A-Z0-9]+$/.test(conversationId)
    )
      return { error: RESTRICTED_UNBOUND_DM_ERROR };
    const owner = await getInstanceOwner(instanceName).catch(() => null);
    const active = await listWorkspaces();
    const only = active.length <= 1 ? (active[0] ?? "") : undefined;
    const links =
      owner === null ? [] : await identityLinks.externalLinksOf("slack", owner);
    const workspaces = new Set(
      links
        .map((link) => link.teamId ?? only)
        .filter(
          (teamId): teamId is SlackWorkspace =>
            teamId !== undefined && (teamId === "" || active.includes(teamId)),
        ),
    );
    if (workspaces.size === 0)
      return { error: RESTRICTED_NO_SLACK_ACCOUNT_ERROR };
    let refused: { error: string } | null = null;
    for (const teamId of workspaces) {
      const target = { id: conversationId, teamId };
      const member = await memberConversation(gw, target);
      if ("error" in member) {
        refused ??= member;
        continue;
      }
      if (await isGroupDirectMessageTarget(gw, target))
        return { error: RESTRICTED_GROUP_DM_ERROR };
      if (!plainText) return { error: RESTRICTED_PLAIN_TEXT_ERROR };
      return (
        sentElsewhere(instanceName, text, conversationId) ??
        outsidePostRequest(
          gw,
          { error: RESTRICTED_POST_HELD, unbound: target },
          true,
        )
      );
    }
    return refused!;
  }

  function sentElsewhere(
    instanceName: string,
    text: string,
    conversationId: string,
  ): { error: string } | null {
    const meant = undeliveredPosts.meantFor(instanceName, text);
    return meant === null || meant === conversationId
      ? null
      : {
          error:
            `this message was meant for ${meant} and did not get there, so ` +
            `it is not posted into ${conversationId} instead. Say that you ` +
            `could not reach ${meant}; do not send the message to another ` +
            `conversation`,
        };
  }

  async function approvedOutsideTarget(
    gw: SlackGateway,
    approved: { conversationId: string; teamId: string },
  ): Promise<{ id: string; teamId: SlackWorkspace } | { error: string }> {
    const target = { id: approved.conversationId, teamId: approved.teamId };
    const member = await memberConversation(gw, target);
    return "error" in member ? member : target;
  }

  const postEdits = createPostEditRateLimit();

  const messageEdits = createMessageEdits<SlackMessage>();

  type AddressedReception = {
    road: "addressed";
    instanceName: string;
    text: string;
    queue: ConversationQueue<AddressedPending> | null;
    conversation: AddressedConversation;
    slackUserId: string;
    inThread: boolean;
  };

  type OwnedReception = {
    road: "owned";
    instanceName: string;
    text: string;
    queue: ConversationQueue<OwnedPending> | null;
  };

  type Reception = AddressedReception | OwnedReception;

  const receptions = createTtlMap<string, Reception[]>({
    ttlMs: MESSAGE_EDIT_TTL_MS,
  });

  /* UNIT_BOUNDARY_DESCRIPTION: the messages Agents read along that have
   * arrived but are not queued yet, because their files are still fetched.
   * An edit in that time replaces the text here, and the queue takes it. */
  const readAlongArrivals = new Map<string, { text: string }>();

  /* UNIT_BOUNDARY_DESCRIPTION: the messages handed to the Agents that read
   * along, with the text they were handed and the Agent whose thread holds
   * them, if any. A person's edit to one of them, once it no longer waits,
   * starts an ambient round as a new read-along message would; the text kept
   * here tells a real change from the same edit reported twice. */
  const readAlongMessages = createTtlMap<
    string,
    { text: string; ownedBy?: string }
  >({ ttlMs: MESSAGE_EDIT_TTL_MS });

  function messageKey(channel: string, ts: string): string {
    return `${channel} ${ts}`;
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: records that a message is being sent to an
   * Agent — as an addressed one, or into a thread one of its Sessions owns —
   * or answers that it already was. The claim is made in one step, before
   * anything is fetched, because Slack can report one message more than once
   * (as a mention again when it is edited, and beside the edit that first
   * tags the bot) and two reports must not both start a turn. The record
   * holds the text the Agent has or is about to be handed and, once the
   * message is queued, the queue that took it, so a later edit can follow the
   * message to the same Session; until then an edit only replaces that text.
   */
  function claimReception<R extends Reception>(
    channel: string,
    ts: string,
    reception: R,
  ): R | null {
    const key = messageKey(channel, ts);
    const held = receptions.get(key) ?? [];
    if (held.some((r) => r.instanceName === reception.instanceName))
      return null;
    receptions.set(key, [...held, reception]);
    return reception;
  }

  function forgetReception(
    channel: string,
    ts: string,
    instanceName: string,
  ): void {
    const key = messageKey(channel, ts);
    const kept = (receptions.get(key) ?? []).filter(
      (r) => r.instanceName !== instanceName,
    );
    if (kept.length === 0) receptions.delete(key);
    else receptions.set(key, kept);
  }

  async function labelChangedMessages(
    gw: SlackGateway,
    instanceName: string,
    teamId: SlackWorkspace,
    changed: readonly MessageEdit<SlackMessage>[],
    bot?: { userId: string | null; label: string },
  ): Promise<string[]> {
    if (changed.length === 0) return [];
    const entries = changed.map((edit) => ({
      message: edit.message,
      footer: edit.authorAgentId ? { agentId: edit.authorAgentId } : null,
    }));
    return labelMessages(
      entries,
      await resolveAuthorNames(entries, resolveAgentName),
      instanceName,
      bot ?? {
        userId: await gw.getBotUserId(teamId).catch(() => null),
        label: botHistoryLabel(brand),
      },
      { showThreadMarkers: false, showTs: true },
    );
  }

  const BOT_MENTION_SEEN_TTL_MS = 10 * 60 * 1000;
  const botMentionsSeen = createTtlMap<string, true>({
    ttlMs: BOT_MENTION_SEEN_TTL_MS,
  });

  const commandTipsSent = createTtlMap<string, true>({
    ttlMs: BOT_MENTION_SEEN_TTL_MS,
  });

  function firstBotMentionSighting(channel: string, ts: string): boolean {
    const key = `${channel} ${ts}`;
    if (botMentionsSeen.get(key) !== undefined) return false;
    botMentionsSeen.set(key, true);
    return true;
  }

  function botPostConversation(channel: string, threadTs?: string): string {
    return `${channel} ${threadTs ?? "top"}`;
  }

  async function speakerOf(sender: SlackSender): Promise<string> {
    return match(sender)
      .with({ kind: "person" }, ({ user }) => `<@${user}>`)
      .with(
        { kind: "agent" },
        async ({ agentId }) =>
          `${(await resolveAgentName(agentId)) || agentId} (another agent)`,
      )
      .with({ kind: "companion" }, ({ name, botId }) =>
        companionAgentLabel(name || botId),
      )
      .with({ kind: "app" }, ({ name, botId }) => `${name || botId} (an app)`)
      .exhaustive();
  }

  function senderDetail(sender: SlackSender | undefined) {
    return match(sender)
      .with(undefined, { kind: "person" }, () => ({}))
      .with({ kind: "agent" }, ({ agentId }) => ({
        sender: "agent",
        senderAgentId: agentId,
      }))
      .with({ kind: "companion" }, ({ botId }) => ({
        sender: "companion",
        senderBotId: botId,
      }))
      .with({ kind: "app" }, ({ botId }) => ({
        sender: "app",
        senderBotId: botId,
      }))
      .exhaustive();
  }

  async function isIgnoredApp(
    sender: SlackSender,
    channelId: string,
  ): Promise<boolean> {
    if (sender.kind !== "app" && sender.kind !== "companion") return false;
    let ignored: SlackIgnoredApp[];
    try {
      ignored = await ignoredApps.list(channelId);
    } catch (err) {
      getLogger().warn(
        { channelId, code: slackErrorCode(err) },
        "slack.ignored_apps.unread",
      );
      return false;
    }
    if (!ignored.some((app) => app.botId === sender.botId)) return false;
    getLogger().debug(
      { channelId, botId: sender.botId },
      "slack.app_post.ignored",
    );
    return true;
  }

  async function admitBotPost(
    sender: SlackSender,
    event: { channel: string; threadTs?: string; teamId: SlackWorkspace },
  ): Promise<boolean> {
    if (sender.kind === "person") return true;
    const admission = botPosts.admitBotPost(
      botPostConversation(event.channel, event.threadTs),
    );
    if (admission === "admitted") return true;
    getLogger().info(
      { channelId: event.channel, sender: sender.kind, admission },
      "slack.bot_post.rate_limited",
    );
    void recordLoopGuardDrop(sender, event.channel, !!event.threadTs);
    if (admission === "tripped") await noticeBotPostsPaused(event);
    return false;
  }

  function minutesLabel(ms: number): string {
    const minutes = Math.round(ms / 60_000);
    return minutes === 1 ? "a minute" : `${minutes} minutes`;
  }

  async function noticeBotPostsPaused(event: {
    channel: string;
    threadTs?: string;
    teamId: SlackWorkspace;
  }): Promise<void> {
    const where = event.threadTs ? "this thread" : "this channel";
    const text =
      `:pause_button: Agents and apps posted in ${where} more than ${BOT_POST_TURNS_PER_WINDOW} times in ${minutesLabel(BOT_POST_WINDOW_MS)}, ` +
      `so their posts here start no agent turns for ${minutesLabel(BOT_POST_COOLDOWN_MS)}. ` +
      "This stops agents from waking each other in a loop. A person's message still reaches the agents.";
    try {
      await gateway?.postMessage({
        channel: event.channel,
        teamId: event.teamId,
        threadTs: event.threadTs,
        text,
      });
    } catch (err) {
      getLogger().warn(
        { channelId: event.channel, code: slackErrorCode(err) },
        "slack.bot_post.pause_unposted",
      );
    }
  }

  async function recordLoopGuardDrop(
    sender: Exclude<SlackSender, { kind: "person" }>,
    channelId: string,
    thread: boolean,
  ): Promise<void> {
    if (!loopGuardDrops) return;
    try {
      const name =
        sender.kind === "agent"
          ? (await resolveAgentName(sender.agentId)) || sender.agentId
          : sender.name || sender.botId;
      await loopGuardDrops.record(channelId, {
        at: new Date().toISOString(),
        thread,
        sender: sender.kind === "agent" ? "agent" : "app",
        name,
      });
    } catch (err) {
      getLogger().warn(
        { channelId, code: slackErrorCode(err) },
        "slack.bot_post.drop_unrecorded",
      );
    }
  }

  const inFlightTurns = new Map<string, Set<TurnRef>>();

  const threadSupersede = createThreadSupersede();

  type SupersedableTurn = { turn: HeldTurn; signal: AbortSignal };

  function holdSupersedable(
    instanceName: string,
    channel: string,
    sessionKey: string,
    carries: () => readonly string[],
    claim?: (ts: string) => void,
  ): SupersedableTurn & { end: () => void } {
    const cancelled = new AbortController();
    const turn = threadSupersede.hold(instanceName, {
      channel,
      sessionKey,
      carries,
      ...(claim && { claim }),
      cancel: () => cancelled.abort(),
    });
    return { turn, signal: cancelled.signal, end: () => turn.end() };
  }

  async function waitForSupersededTurns(
    instanceName: string,
    channel: string,
    rootTs: string,
  ): Promise<string> {
    const earlier = threadSupersede.supersede(instanceName, {
      channel,
      rootTs,
      sessionKey: slackThreadKey(channel, rootTs),
    });
    if (!earlier) return "";
    const turns = await earlier;
    getLogger().info(
      {
        agentId: instanceName,
        channelId: channel,
        threadTs: rootTs,
        cancelled: turns.filter((turn) => turn.cancelled).length,
        waited: turns.length,
      },
      "slack.turn.superseded_earlier",
    );
    return supersededTurnNote(turns);
  }

  const turnReplies = (refs: TurnRef[]) =>
    refs.flatMap((ref) => ref.replyTexts ?? []);

  function noteCarriedByThread(
    instanceName: string,
    threadKey: string,
    tss: readonly string[],
  ): void {
    if (tss.length === 0) return;
    replaceSeenAbove(instanceName, threadKey, [
      ...readSeenAbove(instanceName, threadKey),
      ...tss,
    ]);
  }

  function addTo<K, T>(sets: Map<K, Set<T>>, key: K, item: T): void {
    let set = sets.get(key);
    if (!set) {
      set = new Set();
      sets.set(key, set);
    }
    set.add(item);
  }

  function removeFrom<K, T>(sets: Map<K, Set<T>>, key: K, item: T): void {
    const set = sets.get(key);
    if (!set) return;
    set.delete(item);
    if (set.size === 0) sets.delete(key);
  }

  const lingeringTurns = new Map<string, Map<TurnRef, number>>();

  function beginTurn(instanceName: string, ref: TurnRef) {
    addTo(inFlightTurns, instanceName, ref);
    ref.releaseAttendance ??= attendance.openChannelTurn(instanceName, {
      channel: "slack",
      addressed: ref.addressed === true,
    });
    if (!ref.whisper) noteAgentThread(instanceName, ref.channel, ref.threadTs);
  }

  function endTurn(
    instanceName: string,
    ref: TurnRef,
    opts?: { harnessMayStillRun?: boolean },
  ) {
    removeFrom(inFlightTurns, instanceName, ref);
    ref.releaseAttendance?.();
    ref.releaseAttendance = undefined;
    if (ref.addressed === true) void turnLinesAfterEnd(instanceName, ref);
    if (opts?.harnessMayStillRun) {
      let lingering = lingeringTurns.get(instanceName);
      if (!lingering) {
        lingering = new Map();
        lingeringTurns.set(instanceName, lingering);
      }
      lingering.set(ref, Date.now() + TURN_LINGER_MS);
    }
  }

  async function turnLinesAfterEnd(instanceName: string, ref: TurnRef) {
    if (!ownerRequestCards) return;
    try {
      const ownerSub = await getInstanceOwner(instanceName);
      if (!ownerSub) return;
      await ownerRequestCards.turnEnded({
        agentId: instanceName,
        ownerSub,
        teamId: ref.teamId,
        channelId: ref.channel,
        threadTs: ref.threadTs,
      });
    } catch (err) {
      getLogger().warn(
        { agentId: instanceName, code: slackErrorCode(err) },
        "owner_request.turn_end_lines_failed",
      );
    }
  }

  type StoppableTurn = {
    instanceName: string;
    startedBy: (slackUserId: string) => boolean;
    sessionIds: Set<string>;
    stop: () => Promise<void>;
    release?: () => Promise<{
      turnStartedAt: number;
      sessionIds: string[];
      askers: string[];
    } | null>;
  };

  const stoppableTurns = new Map<string, Set<StoppableTurn>>();

  // UNIT_BOUNDARY_DESCRIPTION: the "Don't wait" of one addressed Slack turn, for its first turn and for the nudge after an undelivered reply alike: its refs stop being addressed and leave the addressed attendance, so the agent's next request is refused at once, and the release names when the turn began, its sessions and the people who asked. Null when none of the refs is addressed any more, so a second press does nothing.
  async function releaseAddressedTurn(
    refs: readonly TurnRef[],
    turnStartedAt: number,
    sessionIds: Iterable<string>,
  ): Promise<{
    turnStartedAt: number;
    sessionIds: string[];
    askers: string[];
  } | null> {
    const addressed = refs.filter((ref) => ref.addressed === true);
    if (addressed.length === 0) return null;
    for (const ref of addressed) {
      ref.addressed = false;
      if (ref.releaseAttendance)
        await attendance.releaseAddressed(ref.releaseAttendance);
    }
    return {
      turnStartedAt,
      sessionIds: [...sessionIds],
      askers: [
        ...new Set(
          addressed.flatMap((ref) =>
            ref.slackUserId ? [ref.slackUserId] : [],
          ),
        ),
      ],
    };
  }

  function holdStoppableTurn(
    channel: string,
    threadTs: string,
    turn: StoppableTurn,
  ): () => void {
    const key = `${channel} ${threadTs}`;
    addTo(stoppableTurns, key, turn);
    return () => removeFrom(stoppableTurns, key, turn);
  }

  const watchedTurnRefs = new Map<string, Set<TurnRef>>();

  function holdWatchedRefs(instanceName: string, refs: TurnRef[]) {
    for (const ref of refs) addTo(watchedTurnRefs, instanceName, ref);
  }

  function releaseWatchedRefs(instanceName: string, refs: TurnRef[]) {
    for (const ref of refs) removeFrom(watchedTurnRefs, instanceName, ref);
  }

  function lingeringFor(instanceName: string): TurnRef[] {
    const lingering = lingeringTurns.get(instanceName);
    if (!lingering) return [];
    const now = Date.now();
    for (const [ref, expiresAt] of lingering) {
      if (expiresAt <= now) lingering.delete(ref);
    }
    if (lingering.size === 0) {
      lingeringTurns.delete(instanceName);
      return [];
    }
    return [...lingering.keys()];
  }

  function separateReplyTargets(refs: TurnRef[]): boolean {
    return new Set(refs.map((ref) => ref.threadTs)).size > 1;
  }

  function resolveTurn(
    instanceName: string,
    kind: "reply" | "react",
  ): { ref: TurnRef } | { ambiguous: true } | { none: true } {
    const candidates = liveTurnRefs(instanceName);
    if (candidates.length === 0) return { none: true };
    const target = (ref: TurnRef) =>
      kind === "reply"
        ? `${ref.channel} ${ref.threadTs}`
        : `${ref.channel} ${ref.eventTs}`;
    const targets = new Set(candidates.map(target));
    return targets.size === 1 ? { ref: candidates[0]! } : { ambiguous: true };
  }

  function liveTurnRefs(instanceName: string): TurnRef[] {
    return [
      ...(inFlightTurns.get(instanceName) ?? []),
      ...lingeringFor(instanceName),
    ];
  }

  function findTurnRef(
    instanceName: string,
    match: (ref: TurnRef) => boolean,
  ): TurnRef | undefined {
    const live = [...(inFlightTurns.get(instanceName) ?? [])];
    for (let i = live.length - 1; i >= 0; i--) {
      if (match(live[i]!)) return live[i];
    }
    const lingering = lingeringFor(instanceName);
    for (let i = lingering.length - 1; i >= 0; i--) {
      if (match(lingering[i]!)) return lingering[i];
    }
    for (const ref of watchedTurnRefs.get(instanceName) ?? []) {
      if (match(ref)) return ref;
    }
    return undefined;
  }

  function turnWorkspace(instanceName: string): TurnWorkspace {
    return (conversationId) => {
      if (conversationId) {
        return findTurnRef(
          instanceName,
          (ref) => ref.channel === conversationId,
        )?.teamId;
      }
      const workspaces = new Set(
        liveTurnRefs(instanceName).map((ref) => ref.teamId),
      );
      return workspaces.size === 1 ? [...workspaces][0] : undefined;
    };
  }

  function noteEngagedTurn(
    instanceName: string,
    match: (ref: TurnRef) => boolean,
    opts: { messaged?: boolean; replyText?: string; replyTs?: string } = {},
  ) {
    noteEngaged(findTurnRef(instanceName, match), opts);
  }

  /* UNIT_BOUNDARY_DESCRIPTION: whether a reply carries the command menu hint.
   * Only the turn record of a person's top-level message gives it, because
   * that message opened the thread. A message that joins the running turn
   * gets a newer record in the same thread, and every later turn there starts
   * from a reply, so neither of them gives it. The flag is set before any
   * await, so two replies cannot both take the hint. */
  function takeMenuHint(
    instanceName: string,
    conversationId: string,
    threadTs: string,
  ): boolean {
    if (isDirectMessageId(conversationId)) return false;
    const opener = findTurnRef(
      instanceName,
      (ref) =>
        ref.threadTs === threadTs &&
        ref.channel === conversationId &&
        ref.hasThread === false,
    );
    if (!opener?.slackUserId || opener.whisper || opener.menuHintGiven)
      return false;
    opener.menuHintGiven = true;
    return true;
  }

  function noteEngaged(
    engaged: TurnRef | undefined,
    opts: { messaged?: boolean; replyText?: string; replyTs?: string } = {},
  ) {
    if (!engaged) return;
    engaged.posted = true;
    if (opts.messaged) engaged.messaged = true;
    if (!opts.replyText) return;
    /* UNIT_BOUNDARY_DESCRIPTION: what the turn said is kept per post, so an
     * edit of a post the turn made replaces what that post said instead of
     * standing beside it: the readers after it in a round are told the post's
     * current words. */
    const said = [...(engaged.replyTexts ?? [])];
    const times = said.map((_, i) => engaged.replyTs?.[i]);
    const at =
      opts.replyTs === undefined ? -1 : times.lastIndexOf(opts.replyTs);
    const index = at === -1 ? said.length : at;
    said[index] = opts.replyText;
    times[index] = opts.replyTs;
    engaged.replyTexts = said;
    engaged.replyTs = times;
    engaged.replyText = said.join("\n");
  }

  const userCache = createTtlMap<string, SlackUserInfo | null>({
    ttlMs: USER_CACHE_TTL_MS,
    maxEntries: 500,
  });

  async function lookupUser(
    gw: SlackGateway,
    workspace: SlackWorkspace,
    id: string,
  ): Promise<SlackUserInfo | null> {
    const key = `${workspace}/${id}`;
    const cached = userCache.get(key);
    if (cached !== undefined) return cached;
    const release = await userLookupSemaphore.acquire();
    let info: SlackUserInfo | null;
    try {
      info = await gw.getUserInfo(id, workspace);
    } finally {
      release();
    }
    userCache.set(key, info);
    return info;
  }

  const conversationLabelCache = createTtlMap<
    string,
    SlackConversationLabel | null
  >({ ttlMs: CONVERSATION_LABEL_TTL_MS, maxEntries: 500 });

  async function directMessagePartner(
    gw: SlackGateway,
    workspace: SlackWorkspace,
    userId: string | null,
  ): Promise<string | null> {
    if (!userId) return null;
    try {
      const user = await lookupUser(gw, workspace, userId);
      return user?.displayName || user?.realName || user?.username || null;
    } catch (err) {
      const code = slackErrorCode(err);
      process.stderr.write(
        `[slack] users.info failed for ${userId}${code ? ` (${code})` : ""}\n`,
      );
      return null;
    }
  }

  const conversationLabelInFlight = new Map<
    string,
    Promise<SlackConversationLabel | null>
  >();

  function resolveConversationLabel(
    gw: SlackGateway,
    ref: SlackConversationRef,
  ): Promise<SlackConversationLabel | null> {
    const key = conversationKey(ref);
    const pending = conversationLabelInFlight.get(key);
    if (pending) return pending;
    const lookup = (async (): Promise<SlackConversationLabel | null> => {
      const release = await conversationInfoSemaphore.acquire();
      let lookup: SlackConversationLookup;
      try {
        lookup = await gw.getConversationInfo(ref.channelId, ref.teamId);
      } catch (err) {
        const code = slackErrorCode(err);
        process.stderr.write(
          `[slack] conversations.info failed for ${ref.channelId}${code ? ` (${code})` : ""}\n`,
        );
        return null;
      } finally {
        release();
      }
      const label = await match(lookup)
        .with({ kind: "found" }, (info) => labelOf(gw, ref, info))
        .with({ kind: "not-found" }, () => ({ kind: "gone" }) as const)
        .with({ kind: "no-credential" }, () => null)
        .exhaustive();
      conversationLabelCache.set(key, label);
      return label;
    })().finally(() => conversationLabelInFlight.delete(key));
    conversationLabelInFlight.set(key, lookup);
    return lookup;
  }

  async function labelOf(
    gw: SlackGateway,
    ref: SlackConversationRef,
    info: SlackConversationInfo,
  ): Promise<SlackConversationLabel | null> {
    if (info.isGroupDirectMessage) {
      return {
        kind: "group-direct-message",
        members: groupDirectMessageMembers(info.name),
      };
    }
    if (info.isDirectMessage) {
      return {
        kind: "direct-message",
        with: await directMessagePartner(
          gw,
          ref.teamId,
          info.directMessageUser,
        ),
      };
    }
    return info.name ? { kind: "channel", name: info.name } : null;
  }

  const AMBIGUOUS_THREAD_ERROR =
    "This agent is handling more than one Slack thread right now — pass the " +
    'threadTs shown in your turn instructions (reply threadTs="…", react ' +
    'messageTs="…") so this lands in the thread you are answering.';

  const AMBIGUOUS_MESSAGE_ERROR =
    "This agent is handling more than one Slack thread right now — pass the " +
    "messageTs shown in your turn instructions so this inspects the message " +
    "you mean.";

  async function resolveAgentDisplayName(
    instanceName: string,
  ): Promise<string | null> {
    try {
      const agent = await agents().get(instanceName);
      const name = agent?.name?.trim();
      return name && name !== instanceName ? name : null;
    } catch {
      return null;
    }
  }

  async function resolveChannelOwner(
    instanceName: string,
    teamId: SlackWorkspace,
  ): Promise<ChannelOwner | null> {
    let owner: string | null;
    try {
      owner = await getInstanceOwner(instanceName);
    } catch (err) {
      getLogger().warn(
        { agentId: instanceName, step: "owner", code: slackErrorCode(err) },
        "slack.owner_lookup.failed",
      );
      return null;
    }
    const name = owner ? await ownerName(instanceName, owner) : null;
    if (!owner || !name) return null;
    return {
      name,
      slackUserId: await ownerSlackUserId(instanceName, owner, teamId),
    };
  }

  async function ownerName(
    instanceName: string,
    owner: string,
  ): Promise<string | null> {
    try {
      return await ownerDisplayName(owner);
    } catch (err) {
      getLogger().warn(
        { agentId: instanceName, step: "name", code: slackErrorCode(err) },
        "slack.owner_lookup.failed",
      );
      return null;
    }
  }

  async function ownerSlackUserId(
    instanceName: string,
    owner: string,
    teamId: SlackWorkspace,
  ): Promise<string | null> {
    try {
      const links = await identityLinks.externalLinksOf("slack", owner);
      const inWorkspace =
        links.find((link) => link.teamId === teamId) ??
        (await soleWorkspaceLink(links, teamId));
      return inWorkspace?.externalUserId ?? null;
    } catch (err) {
      getLogger().warn(
        { agentId: instanceName, step: "link", code: slackErrorCode(err) },
        "slack.owner_lookup.failed",
      );
      return null;
    }
  }

  async function soleWorkspaceLink(
    links: ExternalLink[],
    teamId: SlackWorkspace,
  ): Promise<ExternalLink | undefined> {
    const legacy = links.find((link) => link.teamId === null);
    if (!legacy) return undefined;
    const active = await listWorkspaces();
    return active.length === 1 && active[0] === teamId ? legacy : undefined;
  }

  const AGENT_NAME_TTL_MS = 30_000;
  const newAgentNameCache = () =>
    createTtlMap<
      string,
      { name: string; avatar: string | undefined; description: string }
    >({ ttlMs: AGENT_NAME_TTL_MS, maxEntries: 500 });
  let agentNameCache = newAgentNameCache();
  /* UNIT_BOUNDARY_DESCRIPTION: when each Agent last changed, and when any may have, kept as long as a cached identity lives, so a read that began before the change does not cache what it read: it may hold the name from before a rename. */
  const agentChangedAt = createTtlMap<string, number>({
    ttlMs: AGENT_NAME_TTL_MS,
    maxEntries: 500,
  });
  let anyAgentChangedAt = -Infinity;

  async function resolveAgentName(instanceName: string): Promise<string> {
    return (await resolveAgentIdentity(instanceName)).name;
  }

  async function resolveAgentIdentity(instanceName: string): Promise<{
    name: string;
    avatar: string | undefined;
    description: string;
  }> {
    const readAt = Date.now();
    const cached = agentNameCache.get(instanceName);
    if (cached) return cached;
    let name: string;
    let avatar: string | undefined;
    let description = "";
    try {
      const agent = await agents().get(instanceName);
      name = agent?.name?.trim() || instanceName;
      avatar = agent?.spec?.avatar;
      description = await ownDescription(agent);
    } catch {
      name = instanceName;
    }
    const changedAt = Math.max(
      agentChangedAt.get(instanceName) ?? -Infinity,
      anyAgentChangedAt,
    );
    if (changedAt < readAt)
      agentNameCache.set(instanceName, { name, avatar, description }, readAt);
    return { name, avatar, description };
  }

  async function ownDescription(agent: Agent | null): Promise<string> {
    const own = agent?.spec?.description?.trim() ?? "";
    if (!own || !agent?.templateId || !deps.templateDescription) return own;
    const inherited = await deps
      .templateDescription(agent.templateId)
      .catch(() => null);
    return own === inherited?.trim() ? "" : own;
  }

  const THREAD_SEEN_TTL_MS = 24 * 60 * 60 * 1000;
  const threadSeen = createTtlMap<string, string>({
    ttlMs: THREAD_SEEN_TTL_MS,
  });

  function threadSeenKey(instanceName: string, threadKey: string): string {
    return `${instanceName} ${threadKey}`;
  }

  function noteThreadSeen(
    instanceName: string,
    threadKey: string,
    ts: string | null,
  ): void {
    if (!ts) return;
    threadSeen.set(threadSeenKey(instanceName, threadKey), ts);
  }

  function readThreadSeen(
    instanceName: string,
    threadKey: string,
  ): string | null {
    return threadSeen.get(threadSeenKey(instanceName, threadKey)) ?? null;
  }

  const seenAbove = createTtlMap<string, string[]>({
    ttlMs: THREAD_SEEN_TTL_MS,
  });

  function replaceSeenAbove(
    instanceName: string,
    threadKey: string,
    tss: string[],
  ): void {
    const key = threadSeenKey(instanceName, threadKey);
    if (tss.length === 0) {
      seenAbove.delete(key);
      return;
    }
    seenAbove.set(key, tss);
  }

  function readSeenAbove(instanceName: string, threadKey: string): string[] {
    return seenAbove.get(threadSeenKey(instanceName, threadKey)) ?? [];
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: What a delivered turn adds to the seen record.
   * The boundary is a single point, so it may only reach a time below which
   * every message was shown or carried: the batch, held back further by a read
   * that hit its cap. A message steered into the turn sits above that point
   * and is recorded one by one instead, because the messages between the batch
   * and the steered one were shown to nobody and must stay unseen.
   */
  function commitSeenBoundary(turn: {
    instanceName: string;
    threadKey: string;
    read: { hasMore: boolean; newestReadTs: string | null };
    deliveredUpTo: string;
    steeredTs: () => string[];
  }): void {
    const boundary = nextBoundary(
      {
        hasMore: turn.read.hasMore,
        newestReadTs: turn.read.newestReadTs,
        coveredUpTo: turn.deliveredUpTo,
      },
      readThreadSeen(turn.instanceName, turn.threadKey),
    );
    noteThreadSeen(turn.instanceName, turn.threadKey, boundary);
    replaceSeenAbove(
      turn.instanceName,
      turn.threadKey,
      aboveBoundary(
        [
          ...readSeenAbove(turn.instanceName, turn.threadKey),
          ...turn.steeredTs(),
        ],
        boundary,
      ),
    );
  }

  const OFFERED_THREAD_TTL_MS = 48 * 60 * 60 * 1000;
  const offeredThreads = createTtlMap<
    string,
    { channel: string; byHistory: boolean }
  >({
    ttlMs: OFFERED_THREAD_TTL_MS,
  });

  function noteOfferedThreads(
    instanceName: string,
    channel: string,
    threadTss: string[],
    by: "window" | "history" = "window",
  ): void {
    for (const ts of threadTss) {
      const key = `${instanceName} ${ts}`;
      if (by === "history" && offeredThreads.get(key)?.byHistory === false)
        continue;
      offeredThreads.set(key, { channel, byHistory: by === "history" });
    }
  }

  function noteTurnThread(ctx: {
    instanceName: string;
    channel: string;
    threadTs: string;
    hasThread: boolean;
  }): void {
    if (ctx.hasThread)
      noteOfferedThreads(ctx.instanceName, ctx.channel, [ctx.threadTs]);
  }

  async function readsChannelHistoryIn(
    instanceName: string,
    channel: string,
    roster: RosterEntry[] | undefined,
  ): Promise<boolean> {
    const listed = roster?.find((e) => e.instanceName === instanceName);
    if (listed) return listed.history;
    try {
      const bound =
        await channelRegistry.resolveSlackChannelsByInstance(instanceName);
      return bound.some((c) => c.id === channel && c.history === true);
    } catch {
      return false;
    }
  }

  async function historyReachOf(
    instanceName: string,
    sessionId: string | undefined,
  ): Promise<{ only: string | null } | { error: string }> {
    if (sessionId === undefined) return { error: CHANNEL_HISTORY_UNIDENTIFIED };
    const turn = findTurnRef(
      instanceName,
      (ref) => ref.sessionId === sessionId,
    );
    if (turn) return { only: turn.channel };
    let sessions: AcpSessionInfo[];
    try {
      sessions = await makeAcpClient(instanceName).listSessions();
    } catch (err) {
      return {
        error:
          "could not tell which conversation this session answers in, so " +
          `nothing was read: ${formatError(err)}`,
      };
    }
    const caller = sessions.find((s) => s.sessionId === sessionId);
    if (!caller) return { error: CHANNEL_HISTORY_UNIDENTIFIED };
    if (caller.platform?.type === SessionType.ChannelSlack)
      return {
        only: slackChannelIdFromThreadKey(caller.platform.threadTs) ?? "",
      };
    if (caller.platform?.type === SessionType.ChannelTelegram)
      return { only: "" };
    return { only: null };
  }

  function readOfferedThread(
    instanceName: string,
    ts: string,
    bound: readonly SlackBoundConversation[],
  ): { channel: string } | null {
    const offer = offeredThreads.get(`${instanceName} ${ts}`);
    if (offer === undefined) return null;
    const stillReadable =
      !offer.byHistory ||
      bound.some((c) => c.id === offer.channel && c.history === true);
    return stillReadable ? { channel: offer.channel } : null;
  }

  const AGENT_THREAD_TTL_MS = 7 * 24 * 60 * 60 * 1000;
  const agentThreads = createTtlMap<string, true>({
    ttlMs: AGENT_THREAD_TTL_MS,
  });
  const untaggedNoteWaits = new Map<
    ReturnType<typeof setTimeout>,
    (waited: boolean) => void
  >();
  const recordedSlackUsers = createTtlMap<string, true>({
    ttlMs: AGENT_THREAD_TTL_MS,
  });

  function noteExpiring(entries: TtlMap<string, true>, key: string): void {
    entries.set(key, true);
  }

  function isLive(entries: TtlMap<string, true>, key: string): boolean {
    return entries.get(key) !== undefined;
  }

  function noteAgentThread(
    instanceName: string,
    channel: string,
    threadTs: string,
  ): void {
    noteExpiring(agentThreads, `${instanceName} ${channel} ${threadTs}`);
  }

  function isAgentThread(
    instanceName: string,
    channel: string,
    threadTs: string,
  ): boolean {
    return isLive(agentThreads, `${instanceName} ${channel} ${threadTs}`);
  }

  async function resolveRoster(slackChannelId: string): Promise<RosterEntry[]> {
    const bindings = await channelRegistry.resolveSlackBindings(slackChannelId);
    return Promise.all(
      bindings.map(async (binding) => ({
        instanceName: binding.instanceName,
        name: await resolveAgentName(binding.instanceName),
        owner: binding.owner,
        teamId: binding.teamId,
        ambient: binding.ambient,
        history: binding.history,
        isDefault: binding.isDefault,
      })),
    );
  }

  async function agentPersona(
    gw: SlackGateway,
    instanceName: string,
    conversation: { id: string; teamId: SlackWorkspace },
  ): Promise<AgentPersona> {
    const signs = signsAgentPosts(await grantedScopes(gw, conversation.teamId));
    const [{ name: username, avatar }, owner, bound] = await Promise.all([
      resolveAgentIdentity(instanceName),
      getInstanceOwner(instanceName).catch(() => null),
      channelRegistry
        .resolveSlackChannelsByInstance(instanceName)
        .catch((err: unknown) => {
          getLogger().warn(
            { instanceName, code: slackErrorCode(err) },
            "slack.persona.bindings_unavailable: posting with the robot face",
          );
          return [];
        }),
    ]);
    const character = owner ? avatarCharacter(avatar, owner, username) : null;
    const custom =
      character &&
      bound.find((c) => c.id === conversation.id)?.customEmoji?.[
        SLACK_EMOJI_INDEX[character]
      ];
    const emoji = custom ? `:${custom}:` : ":robot_face:";
    if (signs) {
      const name = username.replace(/[*<>&]/g, "");
      return {
        persona: {},
        sign: (text, bold) => `${emoji} ${bold}${name}${bold}\n\n${text}`,
        emoji,
      };
    }
    return {
      persona: {
        username,
        ...(character ? { iconUrl: agentIconUrl(character) } : {}),
      },
      sign: (text) => text,
      emoji,
    };
  }

  async function agentFooter(
    instanceName: string,
    post: {
      sessionId?: string | undefined;
      ambientRound?: boolean | undefined;
      menuHint?: boolean;
    } = {},
  ): Promise<AgentFooter> {
    const resolved = await resolveAgentName(instanceName);
    return {
      uiBaseUrl,
      agentId: instanceName,
      label: agentFooterLabel(resolved === instanceName ? undefined : resolved),
      ...(post.sessionId ? { sessionId: post.sessionId } : {}),
      ...(post.ambientRound ? { ambientRound: post.ambientRound } : {}),
      ...(post.menuHint ? { hint: commandMenuHint(brandShort) } : {}),
    };
  }

  function fileShareOf(
    post: AgentPost,
    markdown: string,
    footerBlock: SlackBlock,
    byAgent: boolean,
  ): FileShare | null {
    const body = [...markdownToSections(markdown), ...(post.cardBlocks ?? [])];
    return body.length < SLACK_MAX_BLOCKS
      ? { blocks: [...body, footerBlock], text: post.text, byAgent }
      : null;
  }

  type AgentPost = {
    text: string;
    cardBlocks: SlackBlock[] | undefined;
    blocks: SlackBlock[];
    replyText: string;
  };

  function agentPost(
    text: string,
    card: ChannelCard | undefined,
    footer: AgentFooter,
    sign: (text: string, bold: "*" | "**" | "") => string,
    restricted: boolean,
  ): AgentPost {
    if (restricted) {
      const written = sign(text, "");
      return {
        text: escapeMrkdwn(written),
        cardBlocks: undefined,
        blocks: [...plainTextSections(written), agentContextBlock(footer)],
        replyText: text,
      };
    }
    const beside = (cardText: string) =>
      [text, cardText].filter((part) => part.trim()).join("\n\n");
    const withCard = beside(card?.text ?? "");
    return {
      text: sign(
        beside(card ? channelBlocksText(card.blocks, "slack") : ""),
        "*",
      ),
      cardBlocks: card?.blocks,
      blocks: renderAssistantBlocks(footer, sign(text, "**"), card?.blocks),
      replyText: withCard,
    };
  }

  function postRefusal(post: AgentPost): { error: string } | null {
    const length = countChannelBlocks(post.blocks);
    return length > SLACK_MAX_BLOCKS
      ? {
          error: `With its blocks the message is ${length} Slack blocks long, nested blocks included, and Slack takes at most ${SLACK_MAX_BLOCKS}. Shorten the blocks, or move part of them to a second message.`,
        }
      : null;
  }

  async function sendAgentPost<T>(
    channelId: string,
    post: AgentPost,
    send: (blocks: SlackBlock[]) => Promise<T>,
  ): Promise<T> {
    try {
      return await send(post.blocks);
    } catch (err) {
      const refusal = post.cardBlocks ? slackBlocksRefusal(err) : null;
      if (!refusal) throw err;
      getLogger().warn(
        { channelId, code: slackErrorCode(err) },
        "slack.card.refused",
      );
      throw refusal;
    }
  }

  async function stageFile(
    gw: SlackGateway,
    teamId: SlackWorkspace,
    attachment: ChannelAttachment,
  ): Promise<
    | { reserved: SlackReservedFile; bytesSent: Promise<string | null> }
    | { error: string }
  > {
    let reserved: SlackReservedFile;
    try {
      reserved = await gw.reserveFile({
        filename: attachment.filename,
        length:
          "file" in attachment
            ? attachment.file.sizeBytes
            : attachment.data.length,
        teamId,
      });
    } catch (err) {
      return { error: formatError(err) };
    }
    const bytesSent = gw
      .sendFileBytes({
        reserved,
        file:
          "file" in attachment
            ? () =>
                fileStreams(attachment.file.agentId).open(attachment.file.path)
            : attachment.data,
        filename: attachment.filename,
        teamId,
      })
      .then(
        () => null,
        (err: unknown) => formatError(err),
      );
    return { reserved, bytesSent };
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: a file that replaces another in an edited post
   * is uploaded without a channel, so no message shows it until the edit
   * attaches it; Slack refuses to attach a file whose upload was not
   * completed.
   */
  async function uploadUnshared(
    gw: SlackGateway,
    teamId: SlackWorkspace,
    attachment: ChannelAttachment,
  ): Promise<{ fileId: string } | { error: string }> {
    const staged = await stageFile(gw, teamId, attachment);
    if ("error" in staged) return staged;
    const bytesError = await staged.bytesSent;
    if (bytesError !== null) return { error: bytesError };
    const { fileId } = staged.reserved;
    try {
      await gw.shareFile({
        fileId,
        filename: attachment.filename,
        ...(attachment.title !== undefined ? { title: attachment.title } : {}),
        teamId,
      });
    } catch (err) {
      return { error: formatError(err) };
    }
    return { fileId };
  }

  function slackRefusalCode(err: unknown): string | null {
    const data = (err as { data?: { error?: unknown } } | null)?.data;
    return typeof data?.error === "string" ? data.error : null;
  }

  async function dropFiles(
    gw: SlackGateway,
    teamId: SlackWorkspace,
    fileIds: string[],
  ): Promise<void> {
    for (const fileId of fileIds)
      await gw
        .deleteFile(fileId, teamId)
        .catch((err: unknown) =>
          getLogger().warn(
            { fileId, code: slackErrorCode(err) },
            "slack.post_edit.file_left: a replaced file stays in the workspace",
          ),
        );
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: Slack shares a file without naming the message
   * it made, so its send time is read back from the file once Slack has
   * recorded the share. Sharing cannot carry metadata either, so a post an
   * Agent made with its own tool gets its mark by an edit right after.
   */
  async function sharedPostTs(
    gw: SlackGateway,
    target: { id: string; teamId: SlackWorkspace },
    fileId: string,
    share: FileShare,
  ): Promise<string | undefined> {
    let ts: string | null = null;
    for (let attempt = 1; attempt <= FILE_SHARE_TS_ATTEMPTS; attempt++) {
      ts = await gw
        .fileShareTs(fileId, target.id, target.teamId)
        .catch(() => null);
      if (ts || attempt === FILE_SHARE_TS_ATTEMPTS) break;
      await sleep(FILE_SHARE_TS_POLL_MS);
    }
    if (!ts) {
      getLogger().warn(
        { channelId: target.id, fileId },
        "slack.file_post.ts_unknown: Slack named no message for the share",
      );
      return undefined;
    }
    if (!share.byAgent) return ts;
    await gw
      .updateMessage({
        channel: target.id,
        ts,
        teamId: target.teamId,
        text: share.text,
        blocks: share.blocks,
        metadata: agentPostMetadata([], true),
      })
      .catch((err: unknown) =>
        getLogger().warn(
          { channelId: target.id, ts, code: slackErrorCode(err) },
          "slack.file_post.mark_failed: the post cannot be edited later",
        ),
      );
    return ts;
  }

  type FileShare = { blocks: SlackBlock[]; text: string; byAgent: boolean };

  async function shareStagedFile(
    gw: SlackGateway,
    target: { id: string; teamId: SlackWorkspace },
    attachment: ChannelAttachment,
    threadTs: string | undefined,
    persona: Pick<SlackPostMessage, "username" | "iconUrl">,
    share: FileShare,
  ): Promise<{ ts?: string } | { error: string; code?: string }> {
    const staged = await stageFile(gw, target.teamId, attachment);
    if ("error" in staged) return staged;
    const bytesError = await staged.bytesSent;
    if (bytesError !== null) return { error: bytesError };
    try {
      await gw.shareFile({
        fileId: staged.reserved.fileId,
        filename: attachment.filename,
        ...(attachment.title !== undefined ? { title: attachment.title } : {}),
        ...persona,
        channelId: target.id,
        ...(threadTs ? { threadTs } : {}),
        blocks: share.blocks,
        teamId: target.teamId,
      });
    } catch (err) {
      const code = slackErrorCode(err);
      return { error: formatError(err), ...(code ? { code } : {}) };
    }
    const ts = await sharedPostTs(gw, target, staged.reserved.fileId, share);
    return ts ? { ts } : {};
  }

  async function postWithAttachment(
    gw: SlackGateway,
    target: { id: string; teamId: SlackWorkspace },
    attachment: ChannelAttachment | undefined,
    threadTs: string | undefined,
    persona: Pick<SlackPostMessage, "username" | "iconUrl">,
    post: (fileIds: string[]) => Promise<{ ts: string } | null>,
    fileShare: FileShare | null,
  ): Promise<{ uploadError: string | null; ts?: string }> {
    const posted = async (fileIds: string[]) => {
      const message = await post(fileIds);
      return message ? { ts: message.ts } : {};
    };
    if (!attachment) return { uploadError: null, ...(await posted([])) };
    if (fileShare) {
      const shared = await shareStagedFile(
        gw,
        target,
        attachment,
        threadTs,
        persona,
        fileShare,
      );
      if (!("error" in shared)) return { uploadError: null, ...shared };
      getLogger().warn(
        { channelId: target.id, code: shared.code },
        "slack.file_post.failed: posting the text and the file apart",
      );
    }
    const staged = await stageFile(gw, target.teamId, attachment);
    if ("error" in staged)
      return { uploadError: staged.error, ...(await posted([])) };
    const message = await posted([staged.reserved.fileId]).catch(
      async (err: unknown) => {
        await staged.bytesSent;
        await dropFiles(gw, target.teamId, [staged.reserved.fileId]);
        throw err;
      },
    );
    const bytesError = await staged.bytesSent;
    if (bytesError !== null) return { uploadError: bytesError, ...message };
    try {
      await gw.shareFile({
        fileId: staged.reserved.fileId,
        filename: attachment.filename,
        ...(attachment.title !== undefined ? { title: attachment.title } : {}),
        ...persona,
        channelId: target.id,
        ...(threadTs ? { threadTs } : {}),
        teamId: target.teamId,
      });
      return { uploadError: null, ...message };
    } catch (err) {
      return { uploadError: formatError(err), ...message };
    }
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: reads back the post an Agent asks to change,
   * and answers only when that Agent made it with one of its own tools. The
   * bot posts for every Agent, so Slack would let any of them change any of
   * the bot's posts. The Agent Footer names the author, and it is read from
   * the block that ends the post, where the platform puts it: an Agent's card
   * can show a link to another Agent's page earlier in the post. The platform
   * also posts in an Agent's name, with its footer, so the post must carry
   * the mark of an Agent's own tool as well. A post by another Agent, a
   * platform notice and a person's message are each refused with their own
   * reason. A reply is read through its own send
   * time as a thread, which Slack answers with that one message, and a
   * top-level post through the channel; a read Slack refuses counts as no
   * post found.
   */
  async function readOwnPost(
    gw: SlackGateway,
    instanceName: string,
    target: { id: string; teamId: SlackWorkspace },
    ts: string,
  ): Promise<{ post: SlackMessage & { ts: string } } | { error: string }> {
    const read = (threadTs?: string) =>
      gw.getMessage({
        channel: target.id,
        ts,
        ...(threadTs ? { threadTs } : {}),
        teamId: target.teamId,
      });
    const post =
      (await read(ts).catch(() => null)) ?? (await read().catch(() => null));
    if (!post)
      return {
        error:
          "No post with that ts in that chat. Pass the chatId and ts that " +
          "reply, post or start_thread returned for the post.",
      };
    const author = agentAuthor(closingBlock(post))?.agentId;
    if (author !== undefined && author !== instanceName)
      return {
        error:
          "Another agent wrote that post. You can change only your own posts.",
      };
    if (author === undefined || !madeByAgent(post))
      return {
        error:
          "That message is not one of your posts. You can change only a " +
          "post you made with reply, post or start_thread.",
      };
    return { post };
  }

  type PendingPostDelete = {
    agentId: string;
    userId: string;
    channel: string;
    replyChannel: string;
    teamId: SlackWorkspace;
    post: SlackMessage & { ts: string };
    fileIds: string[];
    expiresAt: number;
  };

  const pendingPostDeletes = new Map<string, PendingPostDelete>();

  async function authorizePostDelete(
    userId: string,
    agentId: string,
    channel: string,
  ): Promise<{ ok: true; invoker: string } | { ok: false; text: string }> {
    const invoker = await identityLinks.resolve("slack", userId);
    const owner = invoker ? await getInstanceOwner(agentId) : null;
    if (invoker && invoker === owner) return { ok: true, invoker };
    channelDeny("slack", {
      actor: invoker,
      agentId,
      reason: invoker ? "not-owner" : "unlinked",
      detail: {
        slackUserId: userId,
        channelId: channel,
        action: "post-delete",
      },
    });
    return {
      ok: false,
      text: invoker
        ? "Only this agent's owner can delete its posts."
        : `Link your account first: run \`/${brandShort} login\`, then run \`/${brandShort} delete\` again.`,
    };
  }

  async function handleDeleteCommand(
    command: SlackSlashCommand,
    ack: SlackAck,
  ): Promise<void> {
    const gw = gateway;
    if (!gw) {
      await ack({
        text: "Slack isn't connected right now. Try again shortly.",
      });
      return;
    }
    const after = command.text.trim().replace(/^\S+\s*/, "");
    const linkText = /^\S+/.exec(after)?.[0] ?? "";
    const link = parseAgentPostLink(linkText);
    if (!link) {
      await ack({
        text:
          `Usage: \`/${brandShort} delete <message link> [reason]\`. Get the ` +
          `link from the post's "Copy link" action.`,
      });
      return;
    }
    const reason = after.slice(linkText.length).trim() || null;
    const post = await gw
      .getMessage({ ...link, teamId: command.teamId })
      .catch(() => null);
    if (!post) {
      await ack({
        text:
          "I can't find that message. Check the link points at a message in " +
          "this workspace, and that I am in that conversation.",
      });
      return;
    }
    const agentId = agentAuthor(post)?.agentId;
    if (!agentId) {
      await ack({
        text: "That message is not an agent post, so there is nothing for me to delete.",
      });
      return;
    }
    const auth = await authorizePostDelete(
      command.userId,
      agentId,
      link.channel,
    );
    if (!auth.ok) {
      await ack({ text: auth.text });
      return;
    }
    const now = Date.now();
    for (const [id, pending] of pendingPostDeletes)
      if (pending.expiresAt < now) pendingPostDeletes.delete(id);
    const pendingId = randomUUID();
    pendingPostDeletes.set(pendingId, {
      agentId,
      userId: command.userId,
      channel: link.channel,
      replyChannel: command.channelId,
      teamId: command.teamId,
      post,
      fileIds: deletePostFileIds(post),
      expiresAt: now + PENDING_POST_DELETE_TTL_MS,
    });
    try {
      await gw.openModal({
        triggerId: command.triggerId,
        teamId: command.teamId,
        view: deletePostModal(
          { pendingId, channel: command.channelId },
          reason,
        ),
      });
      await ack();
    } catch (err) {
      pendingPostDeletes.delete(pendingId);
      getLogger().warn(
        { agentId, code: slackErrorCode(err) },
        "slack.post_delete.modal_failed",
      );
      await ack({
        text: `Couldn't open the confirmation. Run \`/${brandShort} delete\` again.`,
      });
    }
  }

  async function handleViewSubmission(
    event: SlackViewSubmission,
  ): Promise<void> {
    const gw = gateway;
    if (event.callbackId !== DELETE_POST_CONFIRM || !gw) return;
    const parsed = parseDeletePostModal(event.privateMetadata, event.inputs);
    if (!parsed) return;
    const { metadata, reason } = parsed;
    const pending = pendingPostDeletes.get(metadata.pendingId);
    if (pending && pending.userId !== event.userId) return;
    pendingPostDeletes.delete(metadata.pendingId);
    const channel = pending?.replyChannel ?? metadata.channel;
    const reply = (text: string) =>
      gw
        .postEphemeral({
          channel,
          user: event.userId,
          text,
          teamId: pending?.teamId ?? event.teamId,
        })
        .catch(() => {});
    if (!pending || pending.expiresAt < Date.now()) {
      await reply(
        `That confirmation expired. Run \`/${brandShort} delete\` again.`,
      );
      return;
    }
    const auth = await authorizePostDelete(
      event.userId,
      pending.agentId,
      pending.channel,
    );
    if (!auth.ok) {
      await reply(auth.text);
      return;
    }
    await reply(await deleteAgentPost(gw, pending, auth.invoker, reason));
  }

  async function deleteAgentPost(
    gw: SlackGateway,
    pending: PendingPostDelete,
    invoker: string,
    reason: string | null,
  ): Promise<string> {
    const { agentId, channel, teamId, post, fileIds } = pending;
    let deleted: boolean;
    try {
      deleted = await gw.deleteMessage(channel, post.ts, teamId);
    } catch {
      return `Couldn't delete the post. Run \`/${brandShort} delete\` again to retry.`;
    }
    let fileFailed = false;
    for (const fileId of fileIds) {
      try {
        await gw.deleteFile(fileId, teamId);
      } catch {
        fileFailed = true;
      }
    }
    if (!deleted)
      return fileFailed
        ? "This post was already deleted, but an attachment could not be."
        : "This post was already deleted.";
    securityLog("info", "channel.post_deleted", {
      category: "channel",
      actor: invoker,
      actorKind: "user",
      surface: "slack",
      agentId,
      result: fileFailed ? "failure" : "success",
      detail: { channelId: channel, ts: post.ts, fileIds },
    });
    const told = await tellAgentPostDeleted({
      agentId,
      channel,
      post,
      withFiles: fileIds.length > 0 && !fileFailed,
      reason,
    });
    if (fileFailed)
      return "The post was deleted, but an attachment could not be.";
    return told ? "Post deleted. The agent will be told." : "Post deleted.";
  }

  async function tellAgentPostDeleted(args: {
    agentId: string;
    channel: string;
    post: SlackMessage & { ts: string };
    withFiles: boolean;
    reason: string | null;
  }): Promise<boolean> {
    const { agentId, channel, post } = args;
    const sessionId = footerSessionId(post);
    const { threadTs } = post;
    if (!sessionId || !threadTs) return false;
    const agent = await agents()
      .get(agentId)
      .catch(() => null);
    if (!agent || agent.stopRequested) return false;
    void withSessionTurnLock(
      agentId,
      slackThreadKey(channel, threadTs),
      async () => {
        await agents().ensureReady(agentId);
        await makeAcpClient(agentId).sendPrompt(
          postDeletedNotice({
            text: post.text ?? null,
            withFiles: args.withFiles,
            reason: args.reason,
          }),
          { resumeSessionId: sessionId },
        );
      },
    ).catch((err: unknown) => {
      getLogger().warn(
        { agentId, sessionId, code: slackErrorCode(err) },
        "slack.post_deleted.notice_failed",
      );
    });
    return true;
  }

  async function ephemeral(
    channel: string,
    user: string,
    threadTs: string | undefined,
    text: string,
    teamId: SlackWorkspace,
  ) {
    if (!gateway) {
      process.stderr.write(
        `[slack] ephemeral skipped (app not started): ${text}\n`,
      );
      return;
    }
    try {
      await gateway.postEphemeral({ channel, user, threadTs, text, teamId });
    } catch (err) {
      const code = slackErrorCode(err);
      process.stderr.write(
        `[slack] postEphemeral failed${code ? ` (${code})` : ""}\n`,
      );
    }
  }

  async function findThreadSession(
    acp: AcpClient,
    threadKey: string,
    legacyKey?: string,
  ) {
    const sessions = await acp.listSessions().catch((err) => {
      process.stderr.write(
        `[slack] listSessions failed: ${formatError(err)}\n`,
      );
      return [];
    });
    return (
      sessions.find((s) => s.platform?.threadTs === threadKey) ??
      (legacyKey
        ? (sessions.find((s) => s.platform?.threadTs === legacyKey) ?? null)
        : null)
    );
  }

  const sessionTurnLocks = new Map<string, Promise<void>>();

  const turnRecovery = createTurnRecovery({
    turnStatus: (agentId, sessionId) =>
      makeAcpClient(agentId).turnStatus(sessionId),
    podGone: async (agentId) => {
      const agent = await agents().get(agentId);
      return (
        agent === null ||
        agent.state === "hibernated" ||
        agent.state === "hibernating" ||
        agent.state === "over_budget" ||
        agent.state === "error"
      );
    },
  });

  async function withSessionTurnLock<T>(
    instanceName: string,
    threadKey: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const key = `${instanceName} ${threadKey}`;
    const prev = sessionTurnLocks.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    sessionTurnLocks.set(key, tail);
    void tail.then(() => {
      if (sessionTurnLocks.get(key) === tail) sessionTurnLocks.delete(key);
    });
    return run;
  }

  const readRestarts = (agentId: string) =>
    readPodRestarts(agentId).catch(() => null);

  async function restartedOutOfMemorySince(
    instanceName: string,
    baseline: PodRestartState | undefined,
  ): Promise<boolean> {
    if (baseline === undefined) return false;
    const current = await readRestarts(instanceName);
    return current !== null && isNewOutOfMemoryRestart(baseline, current);
  }

  async function runUndeliveredNudge(args: {
    instanceName: string;
    sessionId: string;
    threadKey: string;
    threadTs: string;
    verdictRefs: TurnRef[];
    anchorRef: TurnRef;
    isDelivered: () => boolean;
    isCancelled: () => boolean;
    sawFailure: boolean;
    restartsAtStart?: PodRestartState;
    externalActorId?: string;
    followUps?: readonly UnansweredFollowUp[];
  }): Promise<void> {
    const { instanceName, sessionId, threadKey, threadTs } = args;
    const disposition = () =>
      args.verdictRefs
        .map((ref) =>
          [
            ref.posted === true,
            ref.declined === true,
            ref.handedOff === true,
            ref.replyText?.length ?? 0,
          ].join(":"),
        )
        .join(" ");
    let answered: boolean | undefined;
    try {
      if (
        await bridgeClosed(
          instanceName,
          args.anchorRef.teamId,
          args.anchorRef.channel,
        )
      ) {
        getLogger().info(
          { agentId: instanceName, channelId: args.anchorRef.channel },
          "slack.turn.recovery_skipped: the conversation was released",
        );
        return;
      }
      await withSessionTurnLock(instanceName, threadKey, async () => {
        if (args.isDelivered() || args.isCancelled()) return;
        const outOfMemory = await restartedOutOfMemorySince(
          instanceName,
          args.restartsAtStart,
        );
        await agents().ensureReady(instanceName);
        if (args.isDelivered() || args.isCancelled()) return;
        /* UNIT_BOUNDARY_DESCRIPTION: the wake can outlive the conversation, so
         * the release is judged again after it, right before the nudge. */
        if (
          await bridgeClosed(
            instanceName,
            args.anchorRef.teamId,
            args.anchorRef.channel,
          )
        ) {
          getLogger().info(
            { agentId: instanceName, channelId: args.anchorRef.channel },
            "slack.turn.recovery_skipped: the conversation was released",
          );
          return;
        }
        const before = disposition();
        const nudgeStartedAt = Date.now();
        const stopper = new AbortController();
        /* UNIT_BOUNDARY_DESCRIPTION: the nudge can hold a request for the
         * owner only when the owner gets cards in this workspace, so only
         * then is it a turn that Stop and "Don't wait" end; for any other
         * owner a Stop during the nudge does nothing, as before. */
        const ownerGetsCards =
          deps.ownerRequestReach !== undefined &&
          (await deps
            .ownerRequestReach(instanceName, args.anchorRef.teamId)
            .catch((): OwnerRequestReach => "off")) === "ok";
        const releaseStoppable = ownerGetsCards
          ? holdStoppableTurn(args.anchorRef.channel, args.anchorRef.threadTs, {
              instanceName,
              startedBy: (slackUserId) =>
                args.verdictRefs.some((ref) => ref.slackUserId === slackUserId),
              sessionIds: new Set([sessionId]),
              stop: async () => stopper.abort(),
              release: () =>
                releaseAddressedTurn(args.verdictRefs, nudgeStartedAt, [
                  sessionId,
                ]),
            })
          : () => {};
        beginTurn(instanceName, args.anchorRef);
        try {
          await makeAcpClient(instanceName).sendPrompt(
            undeliveredNudge(threadTs, {
              sawFailure: args.sawFailure,
              outOfMemory,
              ...(args.followUps && { followUps: args.followUps }),
            }),
            { resumeSessionId: sessionId, signal: stopper.signal },
          );
        } finally {
          releaseStoppable();
          endTurn(instanceName, args.anchorRef);
          answered = disposition() !== before;
          if (!answered) {
            getLogger().info(
              { agentId: instanceName, sessionId, threadTs },
              "slack.turn.recovery_unanswered: the agent was nudged but still posted nothing",
            );
          }
        }
      });
    } finally {
      if (answered !== undefined) {
        emit({
          type: EventType.ChannelTurnRelayed,
          channel: "slack",
          agentId: instanceName,
          actorSub: null,
          ...(args.externalActorId
            ? { externalActorId: args.externalActorId }
            : {}),
          outcome: answered ? "success" : "failure",
          reason: "recovery-nudge",
        });
      }
    }
  }

  function answeredRef(ref: TurnRef, end: WatchedTurnEnd): boolean {
    return end === "interrupted"
      ? ref.declined === true || ref.handedOff === true
      : ref.posted === true || ref.declined === true || ref.handedOff === true;
  }

  function newestSteeredPerTarget(refs: TurnRef[]): TurnRef[] {
    const newest = new Map<string, TurnRef>();
    for (const ref of refs) if (ref.steered) newest.set(ref.threadTs, ref);
    return [...newest.values()];
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: a turn is answered when its agent replied,
   * declined, handed off or reacted. A message steered into the turn joins it
   * after the agent may already have replied, so a turn carrying steered
   * messages is answered only when, for each reply target, its newest steered
   * message got its own reply, decline, hand-off or reaction.
   */
  function deliveredBy(refs: TurnRef[], end: WatchedTurnEnd): boolean {
    const steered = newestSteeredPerTarget(refs);
    return steered.length === 0
      ? refs.some((ref) => answeredRef(ref, end))
      : steered.every((ref) => answeredRef(ref, end));
  }

  function unansweredFollowUps(refs: TurnRef[]): TurnRef[] {
    const open = new Set(
      newestSteeredPerTarget(refs)
        .filter((ref) => !answeredRef(ref, "clean"))
        .map((ref) => ref.threadTs),
    );
    return refs.filter(
      (ref) =>
        ref.steered === true &&
        open.has(ref.threadTs) &&
        !answeredRef(ref, "clean"),
    );
  }

  function watchUndeliveredTurn(turn: {
    instanceName: string;
    sessionId: string;
    threadKey: string;
    threadTs: string;
    refs: TurnRef[];
    anchorRef: TurnRef;
    sawFailure: boolean;
    restartsAtStart?: PodRestartState;
    externalActorId?: string;
    endedAs?: WatchedTurnEnd;
    followUps?: readonly UnansweredFollowUp[];
  }): void {
    const { instanceName, sessionId, refs, endedAs, ...nudge } = turn;
    if (!serving) {
      getLogger().info(
        { agentId: instanceName, sessionId, threadTs: nudge.threadTs },
        "slack.turn.recovery_skipped: the replica is standing down; the undelivered turn is not nudged from it",
      );
      return;
    }
    holdWatchedRefs(instanceName, refs);
    turnRecovery.watch(
      {
        instanceName,
        sessionId,
        isDelivered: (end) => deliveredBy(refs, end),
        onDone: () => releaseWatchedRefs(instanceName, refs),
        recover: (end, isCancelled) =>
          runUndeliveredNudge({
            ...nudge,
            isCancelled,
            instanceName,
            sessionId,
            verdictRefs: refs,
            isDelivered: () => deliveredBy(refs, end),
          }),
      },
      ...(endedAs !== undefined ? [{ endedAs }] : []),
    );
  }

  async function runSessionTurn(args: {
    instanceName: string;
    threadKey: string;
    channelId: string;
    teamId: SlackWorkspace;
    title: string;
    buildResumePrompt: () => Promise<BuiltPrompt>;
    buildFreshPrompt: () => Promise<BuiltPrompt>;
    onWaking?: () => void;
    onReady?: () => void;
    onImagesDropped?: () => void;
    onUpdate?: (update: PromptUpdate) => void;
    onSession?: (sessionId: string, promptId?: string) => void;
    onGhostTurn?: () => void;
    legacyThreadKey?: string;
    signal?: AbortSignal;
    holdPermission?: PermissionHolder;
  }): Promise<string> {
    const freshSessionMeta = async () => ({
      type: SessionType.ChannelSlack,
      threadTs: args.threadKey,
      title: args.title,
      ...pairFields(
        await channelPair?.(args.instanceName, {
          type: "slack",
          id: args.channelId,
        }),
      ),
    });
    return withSessionTurnLock(args.instanceName, args.threadKey, async () => {
      await agents().ensureReady(args.instanceName, {
        onWaking: args.onWaking,
      });
      /* UNIT_BOUNDARY_DESCRIPTION: waking an Agent can take minutes, and the DM
       * may have been released meanwhile, so the permission to prompt is
       * checked again here rather than trusting the one the enqueue gave. */
      const closed = await bridgeClosed(
        args.instanceName,
        args.teamId,
        args.channelId,
      );
      if (closed) {
        args.signal?.throwIfAborted?.();
        throw new ReleasedConversationError(closed.error);
      }
      args.onReady?.();
      const acp = makeAcpClient(args.instanceName);
      const existing = await findThreadSession(
        acp,
        args.threadKey,
        args.legacyThreadKey,
      );
      const sendOpts = {
        channelRules,
        onImagesDropped: args.onImagesDropped,
        onUpdate: args.onUpdate,
        onSession: args.onSession,
        signal: args.signal,
        ...(args.holdPermission && { holdPermission: args.holdPermission }),
      };
      const send = async (
        built: BuiltPrompt,
        opts: Parameters<typeof acp.sendPrompt>[1],
      ) => {
        args.signal?.throwIfAborted();
        try {
          const answer = await acp.sendPrompt(built.prompt, opts);
          built.commit();
          return answer;
        } catch (err) {
          if (
            err instanceof AcpModelRefusedError ||
            err instanceof AcpModelCallFailedError
          )
            built.commit();
          throw err;
        }
      };
      if (existing) {
        const resume = await args.buildResumePrompt();
        try {
          return await send(resume, {
            resumeSessionId: existing.sessionId,
            ...sendOpts,
          });
        } catch (err) {
          if (!(err instanceof AcpSessionLoadError)) throw err;
          args.onGhostTurn?.();
          return send(await args.buildFreshPrompt(), {
            platformMeta: await freshSessionMeta(),
            ...sendOpts,
          });
        }
      }
      return send(await args.buildFreshPrompt(), {
        platformMeta: await freshSessionMeta(),
        ...sendOpts,
      });
    });
  }

  type SlackTurnArgs = {
    instanceName: string;
    channel: string;
    teamId: SlackWorkspace;
    title: string;
    images: FetchedImage[];
    files: FetchedFile[];
    droppedFiles?: string[];
    externalActorId?: string;
    roster?: RosterEntry[];
    held?: SupersedableTurn;
  } & (
    | {
        mode: "addressed";
        threadTs: string;
        messages: AddressedMessage[];
        actorSub: string | null;
        slackUserId: string;
        ambient: boolean;
        ambiguousName?: string | null;
        postOnlyName?: string | null;
        forwardedFrom?: string;
        whisper?: SlackTurnWhisper;
        siblingRefs?: () => TurnRef[];
        onSession?: (sessionId: string, promptId?: string) => void;
        steersSettled?: () => Promise<void>;
      }
    | {
        mode: "ambient";
        threadKey: string;
        legacyThreadKey?: string;
        replyThreadTs: string;
        eventTs: string;
        hasThread: boolean;
        messages: Array<{
          text: string;
          eventTs: string;
          slackUserId?: string;
        }>;
        externalActorId: string;
        readers?: RosterEntry[];
        answeredAlready?: AmbientPeerReply[];
        earlierTurn?: string;
      }
  );

  function relayOwnerTurn(
    ctx: Omit<Extract<SlackTurnArgs, { mode: "addressed" }>, "mode">,
  ) {
    return inBackgroundSpan(
      "channel.turn",
      { "platform.channel": "slack", "platform.channel.ambient": false },
      async () => {
        await runSlackTurn({ mode: "addressed", ...ctx });
      },
    );
  }

  async function runSlackTurn(args: SlackTurnArgs): Promise<{
    posted: boolean;
    replyText: string | null;
    replies: string[];
  }> {
    if (!gateway) return { posted: false, replyText: null, replies: [] };
    const gw = gateway;
    const { instanceName } = args;

    const {
      addressed,
      threadKey,
      legacyThreadKey,
      contextThreadTs,
      replyThreadTs,
      eventTs,
      hasThread,
      turnRefs,
      externalActorId,
    } = match(args)
      .with({ mode: "addressed" }, (ctx) => {
        const refs: TurnRef[] = ctx.messages.map((m) => ({
          channel: ctx.channel,
          teamId: ctx.teamId,
          threadTs: m.inThread ? ctx.threadTs : m.eventTs,
          eventTs: m.eventTs,
          forwarded: ctx.forwardedFrom !== undefined,
          text: m.text,
          slackUserId: m.slackUserId,
          hasThread: m.inThread,
          hadAttachments: ctx.images.length > 0 || ctx.files.length > 0,
          ...(ctx.whisper ? { whisper: ctx.whisper } : {}),
          addressed: m.sender?.kind === "person",
        }));
        return {
          addressed: ctx,
          threadKey: slackThreadKey(ctx.channel, ctx.threadTs),
          legacyThreadKey: ctx.threadTs as string | undefined,
          contextThreadTs: ctx.threadTs,
          replyThreadTs: refs.at(-1)!.threadTs,
          eventTs: ctx.messages.at(-1)!.eventTs,
          hasThread: ctx.messages[0]!.inThread,
          turnRefs: refs,
          externalActorId: ctx.externalActorId
            ? ctx.externalActorId
            : undefined,
        };
      })
      .with({ mode: "ambient" }, (a) => ({
        addressed: null,
        threadKey: a.threadKey,
        legacyThreadKey: a.legacyThreadKey,
        contextThreadTs: a.replyThreadTs,
        replyThreadTs: a.replyThreadTs,
        eventTs: a.eventTs,
        hasThread: a.hasThread,
        turnRefs: a.messages.map((m): TurnRef => ({
          channel: a.channel,
          teamId: a.teamId,
          threadTs: a.hasThread ? a.replyThreadTs : m.eventTs,
          eventTs: m.eventTs,
          text: m.text,
          slackUserId: m.slackUserId ?? a.externalActorId,
          hasThread: a.hasThread,
          hadAttachments: a.images.length > 0 || a.files.length > 0,
          ambient: true,
        })),
        externalActorId: a.externalActorId as string | undefined,
      }))
      .exhaustive();

    const batched = args.messages.length > 1;
    const batchTs = args.messages.map((m) => m.eventTs);
    const deliveredUpTo = args.messages.reduce(
      (newest, m) => laterTs(newest, m.eventTs),
      eventTs,
    );
    const steeredTs = (): string[] =>
      (addressed?.siblingRefs?.() ?? []).map((ref) => ref.eventTs);
    const droppedNote = renderWithheldNote(
      (args.droppedFiles ?? []).map((name) => ({
        name,
        kind: "file" as const,
        reason:
          "too many attachments arrived at once for it to be included. " +
          "Send it again on its own.",
      })),
    );
    const text =
      (batched
        ? args.messages.map((m) => `[ts ${m.eventTs}] ${m.text}`).join("\n")
        : args.messages[0]!.text) + droppedNote;

    const turnStartedAt = Date.now();
    const seenSessionIds = new Set<string>();
    const verdictRefs = () => [
      ...turnRefs,
      ...(addressed?.siblingRefs?.() ?? []),
    ];
    const turnSessionId = () =>
      turnRefs.find((ref) => ref.sessionId !== undefined)?.sessionId;
    const watchTurn = (
      sessionId: string,
      refs: TurnRef[],
      sawFailure: boolean,
      ending:
        { endedAs: WatchedTurnEnd } | { restartsAtStart?: PodRestartState },
      followUps: TurnRef[] = [],
    ) =>
      watchUndeliveredTurn({
        instanceName,
        sessionId,
        threadKey,
        threadTs: followUps.at(-1)?.threadTs ?? replyThreadTs,
        refs,
        anchorRef: followUps.at(-1) ?? turnRefs.at(-1)!,
        sawFailure,
        ...(followUps.length > 0 && { followUps }),
        ...(externalActorId ? { externalActorId } : {}),
        ...ending,
      });

    const presenter = addressed
      ? createTurnPresenter(gw, {
          channel: args.channel,
          threadTs: replyThreadTs,
          teamId: args.teamId,
          instanceName,
          admit: async () =>
            (await bridgeClosed(instanceName, args.teamId, args.channel)) ===
            null,
        })
      : null;
    presenter?.setThinking();
    const postNotice = async (body: string) =>
      gw.postMessage({
        channel: args.channel,
        teamId: args.teamId,
        threadTs: replyThreadTs,
        text: body,
        ...((await restrictedAgent(instanceName)) ? RESTRICTED_UNFURL : {}),
      });

    const isDirectMessage = isDirectMessageId(args.channel);
    const [turnContext, agentName, owner, readsHistory] = await Promise.all([
      turnContractContext(gw, args.channel, eventTs, args.teamId, { batched }),
      resolveAgentDisplayName(instanceName),
      resolveChannelOwner(instanceName, args.teamId),
      readsChannelHistoryIn(instanceName, args.channel, args.roster),
    ]);
    const { botUserId, ...contractContext } = turnContext;
    const ownerRequests =
      deps.ownerRequestReach && turnRefs.some((ref) => ref.addressed)
        ? await deps
            .ownerRequestReach(instanceName, args.teamId)
            .catch((): OwnerRequestReach => "off")
        : null;
    const contract = slackTurnContract({
      replyThreadTs,
      eventTs,
      batch: {
        count: args.messages.length,
        inThread: hasThread,
        separateTargets: separateReplyTargets(turnRefs),
      },
      identity: { brand, botUserId, agentName },
      reach: {
        isDirectMessage,
        ambient: addressed ? addressed.ambient : true,
        channelHistory: readsHistory ? { chatId: args.channel } : null,
      },
      roster: rosterCopy(args.roster, instanceName),
      owner,
      ownerRequests,
      ...contractContext,
    });
    const guidance = await match(args)
      .with({ mode: "addressed" }, async (ctx) => {
        const earlierTurn =
          hasThread && !ctx.whisper
            ? await waitForSupersededTurns(
                instanceName,
                ctx.channel,
                ctx.threadTs,
              )
            : "";
        return [
          addressedGuidance({
            isDirectMessage,
            botUserId,
            forwardedFrom: ctx.forwardedFrom,
            ambiguousName: ctx.ambiguousName ?? null,
            postOnlyName: ctx.postOnlyName ?? null,
            ...(ctx.whisper ? { whisper: ctx.whisper } : {}),
          }),
          ...(earlierTurn ? [earlierTurn] : []),
        ].join("\n\n");
      })
      .with({ mode: "ambient" }, (a) =>
        [
          ambientGuidance(
            rosterCopy(a.readers ?? a.roster, instanceName),
            a.answeredAlready ?? [],
            hasThread,
          ),
          ...(a.earlierTurn ? [a.earlierTurn] : []),
        ].join("\n\n"),
      )
      .exhaustive();

    const ephemeralToSender = addressed
      ? (body: string) =>
          ephemeral(
            args.channel,
            addressed.slackUserId,
            hasThread ? contextThreadTs : undefined,
            body,
            args.teamId,
          )
      : null;
    let delivery: Promise<TurnDelivery>;
    const deliverFiles = () =>
      (delivery ??= deliverTurnFiles({
        agentId: instanceName,
        conversation: threadKey,
        files: args.files,
        ...(ephemeralToSender
          ? {
              onWithheld: (f) =>
                ephemeralToSender(
                  `Couldn't use attached file '${f.name}': ${f.reason}`,
                ),
            }
          : {}),
      }));

    let ghostTurn = false;
    let restartsAtStart: Promise<PodRestartState | null> | undefined;
    const stopper = addressed ? new AbortController() : null;
    const stopped = () => stopper?.signal.aborted === true;
    /* UNIT_BOUNDARY_DESCRIPTION: a harness's permission prompt on this turn
     * waits for the agent's owner in Slack while the turn is still addressed,
     * so not after "Don't wait", and while the owner can get cards in this
     * workspace; any other prompt keeps the relay's refusal. Stop ends the
     * wait, and so does "Don't wait" for this turn's Session; a closed
     * connection ends it too, but leaves the prompt to the runtime's own
     * wait, so the owner can still answer it. */
    const holdOwnerPrompt = deps.holdOwnerPrompt;
    const holdPermission: PermissionHolder | undefined =
      addressed && holdOwnerPrompt && stopper
        ? async ({ params, rpcId, signal }) => {
            const asked = verdictRefs().find((ref) => ref.addressed === true);
            if (!asked || !params.sessionId || stopped()) return null;
            const decidedAt = Date.now();
            const [ownerSub, reach] = await Promise.all([
              getInstanceOwner(instanceName).catch(() => null),
              deps.ownerRequestReach
                ? deps
                    .ownerRequestReach(instanceName, args.teamId)
                    .catch((): OwnerRequestReach => "off")
                : Promise.resolve<OwnerRequestReach>("off"),
            ]);
            if (!ownerSub || reach !== "ok") return null;
            return holdOwnerPrompt({
              agentId: instanceName,
              ownerSub,
              sessionId: params.sessionId,
              rpcId,
              toolCall: params.toolCall,
              options: params.options,
              slackTurn: {
                teamId: args.teamId,
                channelId: args.channel,
                threadTs: replyThreadTs,
                startedBy: asked.slackUserId ?? null,
              },
              signal,
              stop: stopper.signal,
              decidedAt,
            });
          }
        : undefined;
    const onUpdate =
      presenter || args.held
        ? (update: PromptUpdate) => {
            presenter?.onUpdate(update);
            if (update.kind === "tool") args.held?.turn.noteTool(update.title);
          }
        : undefined;
    const signal = stopper ? stopper.signal : args.held?.signal;
    const promptCtx = {
      instanceName,
      channel: args.channel,
      teamId: args.teamId,
      threadTs: contextThreadTs,
      eventTs,
      hasThread,
      threadKey,
      batchTs,
      deliveredUpTo,
      steeredTs,
    };
    const runTurn = () =>
      runSessionTurn({
        instanceName,
        threadKey,
        channelId: args.channel,
        teamId: args.teamId,
        title: args.title,
        ...(legacyThreadKey ? { legacyThreadKey } : {}),
        ...(holdPermission && { holdPermission }),
        ...(addressed && ephemeralToSender
          ? {
              onReady: () => {
                restartsAtStart = readRestarts(instanceName);
              },
              /* UNIT_BOUNDARY_DESCRIPTION: a wake shows only in the working
               * status, which clears when the turn ends. Slack cannot delete
               * an ephemeral notice the app posted, so a "Waking…" notice
               * would stay in the thread after the reply. */
              onWaking: () => presenter?.setWaking(),
              onImagesDropped: () =>
                ephemeralToSender(
                  "This agent can't process images yet — answering text only.",
                ),
            }
          : {}),
        ...(onUpdate ? { onUpdate } : {}),
        ...(signal ? { signal } : {}),
        buildResumePrompt: async () => {
          const delivered = await deliverFiles();
          const caught = await buildCatchUp(gw, promptCtx);
          return {
            prompt: framePrompt({
              contract,
              guidance,
              ...caught.frame,
              text: text + delivered.withheldNote,
              images: args.images,
              files: delivered.files,
            }),
            commit: caught.commit,
          };
        },
        buildFreshPrompt: () =>
          buildThreadPrompt(
            gw,
            { ...promptCtx, text, images: args.images },
            contract,
            { guidance, deliver: deliverFiles },
          ),
        onSession: (sessionId, promptId) => {
          seenSessionIds.add(sessionId);
          for (const ref of turnRefs) ref.sessionId = sessionId;
          addressed?.onSession?.(sessionId, promptId);
        },
        onGhostTurn: () => {
          ghostTurn = true;
        },
      });

    let outcome: TurnOutcome = "failure";
    let failureReason: string | undefined;
    let failureTemplateId: string | undefined;
    let superseded = false;
    const isSuperseded = () =>
      addressed ? superseded : args.held?.signal.aborted === true;
    const releaseStoppable =
      addressed && stopper && presenter
        ? holdStoppableTurn(args.channel, replyThreadTs, {
            instanceName,
            startedBy: (slackUserId) =>
              verdictRefs().some((ref) => ref.slackUserId === slackUserId),
            sessionIds: seenSessionIds,
            stop: async () => {
              stopper.abort();
              await presenter.clearStatus();
            },
            release: () =>
              releaseAddressedTurn(
                verdictRefs(),
                turnStartedAt,
                seenSessionIds,
              ),
          })
        : null;
    const onSuperseded =
      addressed && stopper && presenter
        ? () => {
            superseded = true;
            stopper.abort();
            void presenter.clearStatus();
          }
        : null;
    if (onSuperseded) {
      if (args.held?.signal.aborted) onSuperseded();
      args.held?.signal.addEventListener("abort", onSuperseded, { once: true });
    }
    try {
      for (const ref of turnRefs) beginTurn(instanceName, ref);
      try {
        await runWhileAgentStarts(
          runTurn,
          addressed
            ? {
                ...wakeWait,
                onStillStarting: async () => {
                  await postNotice(
                    "The agent is still starting — this can take a few more " +
                      "minutes. It'll answer as soon as it's up.",
                  );
                },
              }
            : wakeWait,
        );
      } finally {
        if (addressed?.steersSettled) await addressed.steersSettled();
      }
      outcome = "success";
    } catch (err) {
      const wasSuperseded = isSuperseded();
      if (wasSuperseded)
        noteCarriedByThread(
          instanceName,
          threadKey,
          verdictRefs().map((ref) => ref.eventTs),
        );
      if (addressed) {
        if (err instanceof ReleasedConversationError) {
          /* UNIT_BOUNDARY_DESCRIPTION: the Bridge released the conversation while
           * the Agent was still getting ready; there is nobody left to tell, and
           * posting a failure notice into a closed DM is exactly the delivery a
           * revoke forbids. */
          outcome = "success";
          getLogger().info(
            { agentId: instanceName, channelId: args.channel },
            "slack.turn.released_before_prompt",
          );
          return { posted: false, replyText: null, replies: [] };
        }
        if (stopped()) {
          outcome = "success";
          getLogger().info(
            { agentId: instanceName, code: slackErrorCode(err) },
            "slack.turn.stopped_with_error",
          );
          return { posted: false, replyText: null, replies: [] };
        }
      } else if (wasSuperseded) {
        outcome = "success";
        getLogger().info(
          { agentId: instanceName, code: slackErrorCode(err) },
          "slack.ambient_turn.superseded",
        );
        return { posted: false, replyText: null, replies: [] };
      }
      const failure = classifyTurnFailure(err);
      failureReason = failure.reason;
      getLogger().warn(
        {
          agentId: instanceName,
          reason: failureReason,
          code: slackErrorCode(err),
        },
        addressed ? "slack.turn.failed" : "slack.ambient_turn.failed",
      );
      const outage =
        failure.kind === "provider-unavailable"
          ? await lookUpProviderOutage(providerOutage, instanceName, {
              type: "slack",
              id: args.channel,
            })
          : null;
      failureTemplateId = outage?.templateId ?? undefined;
      if (addressed) {
        let failurePosted = false;
        if (
          !turnRefs.some((ref) => ref.posted || ref.declined || ref.handedOff)
        ) {
          const restrictedTurn = await restrictedAgent(instanceName);
          const copy = match(failure)
            .with({ kind: "plain" }, ({ copy }) =>
              copy({
                uiBaseUrl,
                agentId: instanceName,
                threads: true,
                withoutErrorText: restrictedTurn,
              }),
            )
            .with({ kind: "spend" }, ({ block }) =>
              spendHoldUserCopy(
                block,
                "This agent",
                brand.name,
                slackResetTime(new Date()),
              ),
            )
            .with({ kind: "provider-unavailable" }, () =>
              slackProviderOutageCopy(outage, brand.name),
            )
            .exhaustive();
          await postNotice(`${copy}${renderTurnFiles(addressed)}`);
          failurePosted = true;
        }
        const sessionId = turnSessionId();
        if (err instanceof AcpTurnAbandonedError && sessionId !== undefined) {
          watchTurn(sessionId, verdictRefs(), failurePosted, {
            restartsAtStart: (await restartsAtStart) ?? undefined,
          });
        }
      }
    } finally {
      releaseStoppable?.();
      if (onSuperseded)
        args.held?.signal.removeEventListener("abort", onSuperseded);
      if (addressed) args.held?.turn.noteReplies(turnReplies(verdictRefs()));
      for (const ref of turnRefs) {
        endTurn(instanceName, ref, {
          harnessMayStillRun: mayLeaveHarnessRunning(ghostTurn, failureReason),
        });
      }
      if (outcome === "success") {
        for (const sid of seenSessionIds)
          turnRecovery.dismiss(instanceName, sid);
      }
      if (addressed) {
        const settledRefs = verdictRefs();
        const nudgeSessionId = turnSessionId();
        if (
          failureReason === undefined &&
          !ghostTurn &&
          !stopped() &&
          !deliveredBy(settledRefs, "clean")
        ) {
          const followUps = settledRefs.some((ref) => ref.posted)
            ? unansweredFollowUps(settledRefs)
            : [];
          getLogger().warn(
            {
              agentId: instanceName,
              channelId: args.channel,
              threadTs: replyThreadTs,
              eventTs,
              unansweredFollowUps: followUps.length,
            },
            followUps.length > 0
              ? "slack.turn.unanswered: the agent replied, but messages steered into the turn after it got no answer"
              : "slack.turn.unanswered: the agent finished an addressed turn without " +
                  "posting a reply or a reaction",
          );
          if (nudgeSessionId !== undefined)
            watchTurn(
              nudgeSessionId,
              settledRefs,
              false,
              { endedAs: "clean" },
              followUps,
            );
        }
        await presenter?.clearStatus();
      } else {
        args.held?.turn.noteReplies(turnReplies(turnRefs));
      }
      annotateSpan({
        "platform.channel.outcome": outcome,
        ...(failureReason !== undefined && {
          "platform.channel.failure_reason": failureReason,
        }),
      });
      emit({
        type: EventType.ChannelTurnRelayed,
        channel: "slack",
        agentId: instanceName,
        actorSub: addressed ? addressed.actorSub : null,
        ...(externalActorId !== undefined ? { externalActorId } : {}),
        outcome,
        ...(failureReason !== undefined
          ? { reason: failureReason }
          : isSuperseded()
            ? { reason: "superseded" }
            : stopped()
              ? { reason: "stopped" }
              : {}),
        ...(failureTemplateId !== undefined
          ? { templateId: failureTemplateId }
          : {}),
        ...(!addressed ? { ambient: true } : {}),
      });
    }
    if (addressed) return { posted: false, replyText: null, replies: [] };
    const spoken = turnRefs
      .map((ref) => ref.replyText)
      .filter((said): said is string => said !== undefined)
      .join("\n");
    return {
      posted: turnRefs.some((ref) => ref.messaged === true),
      replyText: spoken === "" ? null : spoken,
      replies: turnReplies(turnRefs),
    };
  }

  async function readSlackContext(
    gw: SlackGateway,
    ctx: {
      instanceName: string;
      channel: string;
      teamId: SlackWorkspace;
      threadTs: string;
      hasThread: boolean;
      batchTs: string[];
    },
    catchUp: CatchUpSelection | null,
  ) {
    const bot = {
      userId: await gw.getBotUserId(ctx.teamId).catch(() => null),
      label: botHistoryLabel(brand),
    };
    const read = await getContextMessages({
      gateway: gw,
      channel: ctx.channel,
      teamId: ctx.teamId,
      threadTs: ctx.hasThread ? ctx.threadTs : undefined,
      readingAgentId: ctx.instanceName,
      carried: ctx.batchTs,
      bot,
      resolveAgentName,
      catchUp,
    });
    return { ...read, bot };
  }

  async function buildThreadPrompt(
    gw: SlackGateway,
    ctx: {
      instanceName: string;
      channel: string;
      threadTs: string;
      eventTs: string;
      text: string;
      hasThread: boolean;
      threadKey: string;
      batchTs: string[];
      deliveredUpTo: string;
      steeredTs: () => string[];
      teamId: SlackWorkspace;
      images: FetchedImage[];
    },
    contract: string,
    opts?: { guidance?: string; deliver?: () => Promise<TurnDelivery> },
  ): Promise<BuiltPrompt> {
    const edits = messageEdits.readBy(ctx.channel, {
      agentId: ctx.instanceName,
      session: ctx.threadKey,
      threadTs: ctx.hasThread ? ctx.threadTs : null,
      since: null,
      carried: [],
    });
    const {
      bot,
      lines,
      hasAgentAuthored,
      hasCompanionAgent,
      hasUnattributedBot,
      hasThreadMarker,
      hasAttachmentMarker,
      offeredThreads: offeredHere,
      readNewestTs,
      readHasMore,
      threadWindow,
    } = await readSlackContext(gw, ctx, null);
    noteOfferedThreads(ctx.instanceName, ctx.channel, offeredHere);
    noteTurnThread(ctx);
    const preamble = historyPreamble(
      ctx.hasThread
        ? "thread"
        : isDirectMessageId(ctx.channel)
          ? "direct-message"
          : "channel",
      {
        hasThreadMarker,
        hasAttachmentMarker,
        windowed: threadWindow.windowed,
      },
    );
    const attribution =
      hasAgentAuthored || hasUnattributedBot || hasCompanionAgent
        ? historyLegend(await hasScope(gw, ctx.teamId, "users:read"), {
            botLabel: hasUnattributedBot ? bot.label : null,
            hasCompanionAgent,
          })
        : null;
    const legend = attribution ? `${preamble} ${attribution}` : preamble;
    const delivered = await opts?.deliver?.();
    return {
      prompt: framePrompt({
        contract,
        guidance: opts?.guidance,
        context: lines,
        contextLegend: legend,
        text: ctx.text + (delivered?.withheldNote ?? ""),
        images: ctx.images,
        files: delivered?.files ?? [],
      }),
      commit: () => {
        commitSeenBoundary({
          instanceName: ctx.instanceName,
          threadKey: ctx.threadKey,
          read: {
            hasMore:
              ctx.hasThread || isAmbientThreadKey(ctx.threadKey)
                ? readHasMore
                : false,
            newestReadTs: readNewestTs,
          },
          deliveredUpTo: ctx.deliveredUpTo,
          steeredTs: ctx.steeredTs,
        });
        edits.settle();
      },
    };
  }

  async function catchUpSince(
    gw: SlackGateway,
    ctx: {
      instanceName: string;
      channel: string;
      conversationTs: string | undefined;
      threadKey: string;
      teamId: SlackWorkspace;
    },
  ): Promise<string> {
    const remembered = readThreadSeen(ctx.instanceName, ctx.threadKey);
    if (remembered) return remembered;
    const tail =
      ctx.conversationTs !== undefined
        ? (
            await gw.getThreadReplies({
              channel: ctx.channel,
              teamId: ctx.teamId,
              threadTs: ctx.conversationTs,
              limit: THREAD_LOOKBACK,
            })
          ).messages
        : (
            await gw.getChannelHistory({
              channel: ctx.channel,
              teamId: ctx.teamId,
              limit: CHANNEL_LOOKBACK,
            })
          ).messages;
    const own = lastOwnPostTs(
      tail.map((message) => ({
        ts: message.ts,
        authorAgentId: agentAuthor(message)?.agentId ?? null,
        message,
      })),
      ctx.instanceName,
    );
    const floor = ((Date.now() - CATCH_UP_WINDOW_MS) / 1000).toFixed(6);
    if (own === null) return floor;
    return ctx.conversationTs !== undefined ? own : laterTs(own, floor);
  }

  async function buildCatchUp(
    gw: SlackGateway,
    ctx: {
      instanceName: string;
      channel: string;
      threadTs: string;
      eventTs: string;
      hasThread: boolean;
      threadKey: string;
      deliveredUpTo: string;
      steeredTs: () => string[];
      teamId: SlackWorkspace;
      batchTs: string[];
    },
  ): Promise<CatchUpFrame> {
    const { threadKey } = ctx;
    const conversationTs = ctx.hasThread ? ctx.threadTs : undefined;
    noteTurnThread(ctx);
    try {
      const since = await catchUpSince(gw, {
        instanceName: ctx.instanceName,
        channel: ctx.channel,
        conversationTs,
        threadKey,
        teamId: ctx.teamId,
      });
      const edits = messageEdits.readBy(ctx.channel, {
        agentId: ctx.instanceName,
        session: threadKey,
        threadTs: conversationTs ?? null,
        since,
        carried: ctx.batchTs,
      });
      const {
        bot,
        lines,
        hasCompanionAgent,
        hasUnattributedBot,
        hasThreadMarker,
        hasAttachmentMarker,
        offeredThreads: offeredHere,
        readNewestTs,
        readHasMore,
      } = await readSlackContext(gw, ctx, {
        readingAgentId: ctx.instanceName,
        since,
        until: ctx.deliveredUpTo,
        carried: [
          ...ctx.batchTs,
          ...readSeenAbove(ctx.instanceName, threadKey),
        ],
      });
      const changedLines = await labelChangedMessages(
        gw,
        ctx.instanceName,
        ctx.teamId,
        edits.owed,
        bot,
      );
      const changedFrame =
        changedLines.length > 0 ? { changed: changedLines } : {};
      const commit = () => {
        commitSeenBoundary({
          instanceName: ctx.instanceName,
          threadKey,
          read: { hasMore: readHasMore, newestReadTs: readNewestTs },
          deliveredUpTo: ctx.deliveredUpTo,
          steeredTs: ctx.steeredTs,
        });
        edits.settle();
      };
      if (lines.length === 0) return { frame: changedFrame, commit };
      noteOfferedThreads(ctx.instanceName, ctx.channel, offeredHere);
      return {
        frame: {
          ...changedFrame,
          context: lines,
          contextLegend: catchUpLegend(
            await hasScope(gw, ctx.teamId, "users:read"),
            {
              botLabel: hasUnattributedBot ? bot.label : null,
              someOmitted: readHasMore,
              ...(conversationTs !== undefined
                ? { threadTs: conversationTs }
                : {}),
              hasThreadMarker,
              hasAttachmentMarker,
              hasCompanionAgent,
            },
          ),
        },
        commit,
      };
    } catch (err) {
      getLogger().warn(
        {
          agentId: ctx.instanceName,
          channelId: ctx.channel,
          threadTs: ctx.threadTs,
          code: slackErrorCode(err),
        },
        "slack.catchup.failed",
      );
      return { frame: {}, commit: NO_COMMIT };
    }
  }

  function rosterNames(roster: RosterEntry[]): string {
    return roster.map((entry) => `\`${entry.name}\``).join(", ");
  }

  /* UNIT_BOUNDARY_DESCRIPTION: a sign-in link that only ever completes for the
   * Slack person and conversation it was minted for: the state the callback
   * consumes carries both, and the page it lands on binds nothing else. */
  async function authorizeUrl(
    intent: "bind" | "onboard",
    slackUserId: string,
    channelId: string,
    teamId: SlackWorkspace,
  ): Promise<string> {
    const { state, codeVerifier, codeChallenge } = generatePkce();
    await pendingOAuthFlows.set(state, {
      slackUserId,
      channelId,
      teamId,
      codeVerifier,
      intent,
      createdAt: Date.now(),
    });
    return buildAuthorizeUrl(oauthConfig, state, codeChallenge);
  }

  async function mintBindInvitation(
    slackUserId: string,
    channelId: string,
    teamId: SlackWorkspace,
  ): Promise<string> {
    const roster = await resolveRoster(channelId);
    const bindUrl = await authorizeUrl("bind", slackUserId, channelId, teamId);
    const alreadyHere =
      roster.length > 0
        ? ` Already connected here: ${rosterNames(roster)} — a new agent joins them rather than replacing them.`
        : "";
    return isDirectMessageId(channelId)
      ? `<${bindUrl}|Connect one of your agents to this DM>. You'll talk to it here privately, under the agent's own connected accounts and API tokens.${alreadyHere}`
      : `<${bindUrl}|Connect an agent to this channel>. Everyone here will be able to drive it under the agent's own connected accounts and API tokens.${alreadyHere}`;
  }

  async function botIsAbsentFromGroupDm(
    command: SlackSlashCommand,
  ): Promise<boolean> {
    if (!gateway || !isGroupDirectMessageName(command.channelName))
      return false;
    const asked = gateway.getConversationInfo(
      command.channelId,
      command.teamId,
    );
    const timedOut = new Promise<"unknown">((resolve) =>
      setTimeout(() => resolve("unknown"), MEMBERSHIP_CHECK_BUDGET_MS).unref(),
    );
    const answer = await Promise.race([
      asked.then(
        (lookup) =>
          match(lookup)
            .with({ kind: "found" }, () => "present" as const)
            .with(
              { kind: "not-found" },
              { kind: "no-credential" },
              () => "absent" as const,
            )
            .exhaustive(),
        () => "unknown" as const,
      ),
      timedOut,
    ]);
    return answer === "absent";
  }

  /* UNIT_BOUNDARY_DESCRIPTION: a channel the bot is not in takes no bind:
   * an agent bound there could neither hear a mention nor post, and the
   * person would learn it only when nothing happens. Slack answers a private
   * channel the bot is not in as not found, which counts as absent; an
   * answer that does not come in time lets the bind go on, as before. */
  async function botIsAbsentFromChannel(
    command: SlackSlashCommand,
  ): Promise<boolean> {
    if (
      !gateway ||
      isDirectMessageId(command.channelId) ||
      isGroupDirectMessageName(command.channelName)
    )
      return false;
    const asked = gateway.getConversationInfo(
      command.channelId,
      command.teamId,
    );
    const timedOut = new Promise<"unknown">((resolve) =>
      setTimeout(() => resolve("unknown"), MEMBERSHIP_CHECK_BUDGET_MS).unref(),
    );
    const answer = await Promise.race([
      asked.then(
        (lookup) =>
          match(lookup)
            .with({ kind: "found" }, (found) =>
              found.isMember ? ("present" as const) : ("absent" as const),
            )
            .with({ kind: "not-found" }, () => "absent" as const)
            .with({ kind: "no-credential" }, () => "unknown" as const)
            .exhaustive(),
        () => "unknown" as const,
      ),
      timedOut,
    ]);
    return answer === "absent";
  }

  /* UNIT_BOUNDARY_DESCRIPTION: names the app by its own Slack user, which Slack renders as the name it has in that workspace: another install's app, or a renamed one, may share the brand's name. Without the id it says "this app". */
  async function channelWithoutBotCopy(
    teamId: SlackWorkspace,
  ): Promise<string> {
    const botUserId = await gateway?.getBotUserId(teamId).catch(() => null);
    const invite = botUserId
      ? `Invite me with /invite <@${botUserId}>`
      : "Invite this app to the channel";
    return (
      `I'm not in this channel yet, so an agent connected here couldn't hear a mention or post. ` +
      `${invite}, then run \`/${brandShort} bind\` again.`
    );
  }

  function groupDmUnreachableCopy(): string {
    return (
      `I can't be added to this group DM: Slack only lets an app into a group DM that was started with it. ` +
      `Start a new group DM that includes @${brand.name}, or move this conversation to a private channel and invite me there, then run \`/${brandShort} bind\` again.`
    );
  }

  async function handleDontWait(event: SlackMessageAction) {
    let target: { channelId?: unknown; threadTs?: unknown; teamId?: unknown };
    try {
      target = JSON.parse(event.value) as typeof target;
    } catch {
      return;
    }
    if (
      typeof target.channelId !== "string" ||
      typeof target.threadTs !== "string"
    )
      return;
    const channel = target.channelId;
    const threadTs = target.threadTs;
    const running = [...(stoppableTurns.get(`${channel} ${threadTs}`) ?? [])];
    if (running.length === 0) {
      await ephemeral(
        event.channelId,
        event.userId,
        threadTs,
        "This turn is no longer running.",
        event.teamId,
      );
      await ownerRequestCards
        ?.threadIdle({
          teamId:
            typeof target.teamId === "string" ? target.teamId : event.teamId,
          channelId: channel,
          threadTs,
        })
        .catch((err: unknown) =>
          getLogger().warn(
            { channelId: channel, code: slackErrorCode(err) },
            "owner_request.idle_line_failed",
          ),
        );
      return;
    }
    const invoker = await identityLinks
      .resolve("slack", event.userId)
      .catch(() => null);
    const owners = new Map<string, string | null>();
    const ownerOf = async (agentId: string) => {
      if (!owners.has(agentId))
        owners.set(agentId, await getInstanceOwner(agentId).catch(() => null));
      return owners.get(agentId) ?? null;
    };
    const allowed: StoppableTurn[] = [];
    for (const turn of running)
      if (
        turn.startedBy(event.userId) ||
        (invoker !== null && invoker === (await ownerOf(turn.instanceName)))
      )
        allowed.push(turn);
    if (allowed.length === 0) {
      await ephemeral(
        event.channelId,
        event.userId,
        threadTs,
        "Only the person who asked can choose not to wait.",
        event.teamId,
      );
      return;
    }
    for (const turn of allowed) {
      const released = await turn.release?.();
      if (!released) continue;
      await deps.ownerRequests
        ?.releaseTurnWaits(turn.instanceName, {
          turnStartedAt: released.turnStartedAt,
          sessionIds: released.sessionIds,
        })
        .catch((err: unknown) =>
          getLogger().warn(
            { agentId: turn.instanceName, code: slackErrorCode(err) },
            "owner_request.release_failed",
          ),
        );
      const owner = await ownerOf(turn.instanceName);
      if (owner)
        await ownerRequestCards
          ?.released({
            agentId: turn.instanceName,
            ownerSub: owner,
            channelId: channel,
            threadTs,
            askers: released.askers,
          })
          .catch(() => {});
      getLogger().info(
        {
          agentId: turn.instanceName,
          channelId: channel,
          pressedBy: turn.startedBy(event.userId) ? "starter" : "owner",
        },
        "owner_request.released",
      );
    }
  }

  async function handleSessionStopped(event: SlackSessionStoppedEvent) {
    const gw = gateway;
    if (!gw) return;
    const { channel, threadTs, teamId, user } = event;
    for (const ts of event.streamingMessageTs) {
      await gw
        .stopStream({ channel, ts, teamId })
        .catch((err) =>
          getLogger().debug(
            { channelId: channel, ts, code: slackErrorCode(err) },
            "slack.stop.stream_stop_failed",
          ),
        );
    }
    const running = [...(stoppableTurns.get(`${channel} ${threadTs}`) ?? [])];
    if (running.length === 0) {
      await gw
        .setStatus({ channel, threadTs, teamId, status: "" })
        .catch((err) =>
          getLogger().debug(
            { channelId: channel, threadTs, code: slackErrorCode(err) },
            "slack.stop.status_clear_failed",
          ),
        );
      return;
    }
    const invoker = await identityLinks
      .resolve("slack", user)
      .catch(() => null);
    const mayStop = async (turn: StoppableTurn) =>
      turn.startedBy(user) ||
      (invoker !== null &&
        invoker ===
          (await getInstanceOwner(turn.instanceName).catch(() => null)));
    const allowed: StoppableTurn[] = [];
    for (const turn of running) if (await mayStop(turn)) allowed.push(turn);
    const agentName = await resolveAgentName(
      (allowed[0] ?? running[0]!).instanceName,
    );
    if (allowed.length === 0) {
      channelDeny("slack", {
        actor: invoker,
        agentId: running[0]!.instanceName,
        reason: "not-starter-or-owner",
        detail: { slackUserId: user, channelId: channel, trigger: "stop" },
      });
      await ephemeral(
        channel,
        user,
        threadTs,
        `Only the person who asked, or \`${agentName}\`'s owner, can stop it.`,
        teamId,
      );
      return;
    }
    for (const turn of allowed) {
      securityLog("info", "channel.authz", {
        category: "channel",
        actor: invoker,
        actorKind: invoker ? "user" : "external",
        surface: "slack",
        agentId: turn.instanceName,
        decision: "allow",
        detail: {
          basis: turn.startedBy(user) ? "starter" : "owner",
          trigger: "stop",
          slackUserId: user,
          channelId: channel,
        },
      });
      await turn.stop();
      for (const sid of turn.sessionIds)
        turnRecovery.dismiss(turn.instanceName, sid);
      if (ownerRequestCards)
        try {
          const owner = await getInstanceOwner(turn.instanceName);
          if (owner)
            await ownerRequestCards.stopped({
              agentId: turn.instanceName,
              ownerSub: owner,
              teamId,
              channelId: channel,
              threadTs,
            });
        } catch (err) {
          getLogger().warn(
            { agentId: turn.instanceName, code: slackErrorCode(err) },
            "owner_request.stop_mark_failed",
          );
        }
    }
    await ephemeral(
      channel,
      user,
      threadTs,
      `Stopped \`${agentName}\`.`,
      teamId,
    );
  }

  async function handleBotJoinedChannel(event: SlackBotJoinedChannelEvent) {
    if (!gateway || !event.inviter) return;
    await gateway.postEphemeral({
      channel: event.channel,
      user: event.inviter,
      text: await mintBindInvitation(
        event.inviter,
        event.channel,
        event.teamId,
      ),
      teamId: event.teamId,
    });
  }

  async function pickRosterAgent(
    channelId: string,
    nameArg: string,
    exampleFor: (name: string) => string,
    postOnly: RosterEntry[] = [],
  ): Promise<
    | { ok: true; entry: RosterEntry; roster: RosterEntry[] }
    | { ok: false; text: string }
  > {
    const reachable = await resolveRoster(channelId);
    const roster = [...reachable, ...postOnly];
    if (roster.length === 0)
      return { ok: false, text: "This channel isn't connected to an agent." };

    if (!nameArg) {
      const only = reachable.length === 1 ? reachable : roster;
      if (only.length === 1) return { ok: true, entry: only[0]!, roster };
      return {
        ok: false,
        text:
          `${roster.length} agents are connected here: ${rosterNames(roster)}. ` +
          `Name the one you mean — \`${exampleFor(roster[0]!.name)}\`.`,
      };
    }

    const { matches } = matchRosterName(roster, nameArg);
    if (matches.length === 0)
      return {
        ok: false,
        text:
          `No agent called \`${nameArg}\` is connected here. ` +
          `Connected: ${rosterNames(roster)}.`,
      };
    if (matches.length > 1)
      return {
        ok: false,
        text:
          `More than one agent connected here is called \`${nameArg}\`, so I ` +
          "can't tell which you mean. Use the platform UI, where each is " +
          "listed separately.",
      };
    return { ok: true, entry: matches[0]!, roster };
  }

  async function handleCommand(
    command: SlackSlashCommand,
    ack: SlackAck,
    respond: SlackRespond,
  ) {
    const reply = { ack, respond, receivedAt: Date.now() };
    const subcommand = command.text.trim().toLowerCase();
    const [verb = ""] = subcommand.split(/\s+/).filter(Boolean);
    const rest = command.text
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(1)
      .join(" ");

    await match(verb)
      .with("", async () => {
        await openCommandMenu(command, reply);
      })
      .with("login", async () => {
        const existing = await identityLinks.resolve("slack", command.userId);
        if (existing) {
          await ack({
            text: `You are already linked. Use \`/${brandShort} logout\` to unlink first.`,
          });
          return;
        }

        const { state, codeVerifier, codeChallenge } = generatePkce();
        await pendingOAuthFlows.set(state, {
          slackUserId: command.userId,
          channelId: command.channelId,
          teamId: command.teamId,
          codeVerifier,
          intent: "login",
          createdAt: Date.now(),
        });

        const loginUrl = buildAuthorizeUrl(oauthConfig, state, codeChallenge);
        await ack({
          text: `<${loginUrl}|Click here to link your Keycloak account>`,
        });
      })
      .with("logout", async () => {
        const existing = await identityLinks.resolve("slack", command.userId);
        if (!existing) {
          await ack({ text: "You don't have a linked account." });
          return;
        }

        await identityLinks.unlink("slack", command.userId);
        await ownerRequestCards
          ?.unlinked({ ownerSub: existing, teamId: command.teamId })
          .catch((err: unknown) =>
            getLogger().warn(
              { code: slackErrorCode(err) },
              "owner_request.unlink_failed",
            ),
          );
        await ack({ text: "Account unlinked." });
      })
      .with("bind", async () => {
        if (await botIsAbsentFromGroupDm(command)) {
          getLogger().info(
            { channelId: command.channelId, teamId: command.teamId },
            "slack.bind.refused_group_dm_without_bot",
          );
          await ack({ text: groupDmUnreachableCopy() });
          return;
        }
        if (await botIsAbsentFromChannel(command)) {
          getLogger().info(
            { channelId: command.channelId, teamId: command.teamId },
            "slack.bind.refused_channel_without_bot",
          );
          await ack({ text: await channelWithoutBotCopy(command.teamId) });
          return;
        }
        await ack({
          text: await mintBindInvitation(
            command.userId,
            command.channelId,
            command.teamId,
          ),
        });
      })
      .with("unbind", async () => {
        /* UNIT_BOUNDARY_DESCRIPTION: A DM the Bridge paired is released from
         * its record, not from the roster: the record is what names the
         * destination and whom to authorize, and it survives the binding the
         * earlier attempt already deleted — which is what lets the command the
         * person is told to run again actually finish the job. */
        let pending: {
          agentId: string;
          ownerSub: string;
          state: "active" | "revoking";
        }[];
        try {
          pending =
            (await dmBridges?.pendingInChat({
              teamId: command.teamId,
              slackChannelId: command.channelId,
            })) ?? [];
        } catch (err) {
          getLogger().warn(
            { code: slackErrorCode(err) },
            "slack.unbind.bridge_unreadable",
          );
          await ack({
            text: "Couldn't read this conversation's state just now, so nothing was changed. Try again in a moment.",
          });
          return;
        }
        if (pending.length > 0) {
          const bridged = await releaseBridgedDm(command, ack, pending, rest);
          if (bridged !== null) {
            if (bridged) await ack({ text: bridged });
            return;
          }
        }

        const postOnly = await postOnlyEntries(command.channelId);
        const picked = await pickRosterAgent(
          command.channelId,
          rest,
          (name) => `/${brandShort} unbind ${name}`,
          postOnly,
        );
        if (!picked.ok) {
          await ack({ text: picked.text });
          return;
        }
        const binding = picked.entry;
        let agentOwner: string | null = null;

        const invoker = await authorizeActor(command, ack, {
          agentId: binding.instanceName,
          subcommand: "unbind",
          allowed: async (invoker) => {
            agentOwner = await getInstanceOwner(binding.instanceName);
            return invoker === binding.owner || invoker === agentOwner;
          },
          denyReason: "not-binder-or-owner",
          denyCopy:
            "Only the person who connected this channel, or the agent's owner, can disconnect it.",
        });
        if (!invoker) return;

        await unbindSlackChannel(binding.instanceName, command.channelId);
        securityLog("info", "channel.chat_unbound", {
          category: "authz-list",
          actor: invoker,
          actorKind: "user",
          surface: "slack",
          agentId: binding.instanceName,
          result: "success",
          detail: { slackUserId: command.userId, channelId: command.channelId },
        });
        emit({
          type: EventType.SlackDisconnected,
          agentId: binding.instanceName,
          slackChannelId: command.channelId,
          ownerSub: agentOwner ?? binding.owner,
        });
        const posters = new Set(postOnly.map((entry) => entry.instanceName));
        const remaining = picked.roster.filter(
          (entry) =>
            entry.instanceName !== binding.instanceName &&
            !posters.has(entry.instanceName),
        );
        const stillPosting = postOnly.filter(
          (entry) => entry.instanceName !== binding.instanceName,
        );
        await ack({
          text:
            (remaining.length === 0
              ? `\`${binding.name}\` disconnected. Run \`/${brandShort} bind\` to connect an agent again.`
              : `\`${binding.name}\` disconnected. Still connected here: ${rosterNames(remaining)}.` +
                (binding.isDefault
                  ? ` It was this channel's default agent, so mentions with no name now reach no one until an agent's owner runs \`/${brandShort} default <agent>\`.`
                  : "")) +
            (stillPosting.length > 0
              ? ` Post-only here: ${rosterNames(stillPosting)}.`
              : ""),
        });
      })
      .with("ambient", async () => {
        await handleSwitchCommand(AMBIENT_SWITCH, rest, command, ack);
      })
      .with("history", async () => {
        await handleSwitchCommand(HISTORY_SWITCH, rest, command, ack);
      })
      .with("ignore", async () => {
        await handleIgnoreCommand(rest, command, ack);
      })
      .with("unignore", async () => {
        await handleUnignoreCommand(rest, command, ack);
      })
      .with("approvals", async () => {
        if (ownerRequestsMode() === "off") await ack({ text: usageText() });
        else await handleApprovalsCommand(rest, command, reply);
      })
      .with("delete", async () => {
        await handleDeleteCommand(command, ack);
      })
      .with("default", async () => {
        await handleDefaultCommand(rest, command, reply);
      })
      .with("who", async () => {
        await handleWhoCommand(command, reply);
      })
      .with("whisper", async () => {
        const { action, nameArg } = parseSwitchArgs(rest);
        if (action && parseWhisperRequest(rest).message === null)
          await handleWhisperSwitchCommand(action, nameArg, command, ack);
        else
          await handleWhisperCommand(command, ack, respond, reply.receivedAt);
      })
      .with(P.string, async () => {
        await ack({ text: usageText() });
      })
      .exhaustive();
  }

  function ownerRequestsMode(): OwnerRequestsOptIn["mode"] {
    return (deps.ownerRequestsOptIn ?? OWNER_REQUESTS_OFF).mode;
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the `/platform` usage line. It names
   * `approvals` only while the install leaves owner requests in Slack to
   * each person or turns them on, so with the feature's mode `off` the
   * command reads as it did before the feature. */
  function usageText(): string {
    const approvals =
      ownerRequestsMode() === "off"
        ? ""
        : ` \`/${brandShort} approvals [off|on]\`,`;
    return `Usage: \`/${brandShort} who\`, \`/${brandShort} bind\`, \`/${brandShort} unbind [agent]\`, \`/${brandShort} default [agent]\`, \`/${brandShort} ambient [agent] on|off\`, \`/${brandShort} history [agent] on|off\`, \`/${brandShort} ignore [message link]\`, \`/${brandShort} unignore <app>\`, \`/${brandShort} whisper [agent] ["message"]\`, \`/${brandShort} whisper [agent] on|off\`,${approvals} or \`/${brandShort} delete <message link> [reason]\`. The agent name is needed only where more than one is connected here.`;
  }

  async function commandMenuState(
    channelId: string,
    slackUserId: string,
  ): Promise<CommandMenuState> {
    const [roster, invoker, ignored] = await Promise.all([
      resolveRoster(channelId),
      identityLinks.resolve("slack", slackUserId),
      ignoredApps.list(channelId),
    ]);
    const shown = [
      ...roster.filter((entry) => entry.isDefault),
      ...roster.filter((entry) => !entry.isDefault),
    ].slice(0, MAX_AGENTS_SHOWN);
    const hidden = roster.filter((entry) => !shown.includes(entry));
    const ownerOf = (entry: RosterEntry) =>
      getInstanceOwner(entry.instanceName).catch(() => null);
    const mayManageEntry = async (entry: RosterEntry): Promise<boolean> =>
      invoker !== null &&
      (invoker === entry.owner || invoker === (await ownerOf(entry)));
    const agents = await Promise.all(
      shown.map(async (entry) => {
        const [agentOwner, ownerTag, identity, takes] = await Promise.all([
          ownerOf(entry),
          ownerMention(entry).catch(() => null),
          resolveAgentIdentity(entry.instanceName),
          takesWhispers(entry.instanceName),
        ]);
        return {
          name: entry.name,
          role: roleLine(identity.description),
          ownerTag,
          isDefault: entry.isDefault,
          ambient: entry.ambient,
          history: entry.history,
          whispers:
            takes === null
              ? ("unknown" as const)
              : takes
                ? ("on" as const)
                : ("off" as const),
          mayManage:
            invoker !== null &&
            (invoker === entry.owner || invoker === agentOwner),
          isOwner: invoker !== null && invoker === agentOwner,
          sharesName: matchRosterName(roster, entry.name).matches.length > 1,
        };
      }),
    );
    return {
      linked: invoker !== null,
      ownerRequestsOn:
        invoker !== null &&
        (await (deps.ownerRequestsOptIn ?? OWNER_REQUESTS_OFF)
          .isOn(invoker)
          .catch(() => false)),
      agents,
      hiddenAgents: hidden.length,
      ignoredApps: ignored.map((app) => ({
        label: appLabel(app),
        commandName: app.name || app.botId,
      })),
      mayChangeIgnoredApps:
        agents.some((agent) => agent.mayManage) ||
        (await Promise.all(hidden.map(mayManageEntry))).some(Boolean),
    };
  }

  function commandMenuCopy() {
    return { brandName: brand.name, brandShort };
  }

  async function commandMenuMessage(
    channelId: string,
    slackUserId: string,
    screen: (
      state: CommandMenuState,
      copy: { brandName: string; brandShort: string },
    ) => SlackMessageReplacement = commandMenu,
  ): Promise<SlackMessageReplacement> {
    try {
      return screen(
        await commandMenuState(channelId, slackUserId),
        commandMenuCopy(),
      );
    } catch (err) {
      getLogger().warn(
        { channelId, code: slackErrorCode(err) },
        "slack.command_menu.state_unread",
      );
      return commandMenuNotice(
        "Couldn't read this conversation's agents just now. Try again in a moment.",
      );
    }
  }

  async function approvalsListFor(
    slackUserId: string,
  ): Promise<SlackMessageReplacement> {
    const link = await identityLinks.resolveLink("slack", slackUserId);
    if (!link || !ownerRequestCards)
      return commandMenuResult(
        `Link your account first: run \`/${brandShort} login\`.`,
      );
    if (link.source !== "oauth") return commandMenuResult(signInForList());
    return ownerRequestCards.list(link.keycloakSub);
  }

  function signInForList(): string {
    return `Run \`/${brandShort} login\` once. Then run \`/${brandShort} approvals\` again.`;
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: `approvals` answers the caller alone, in any
   * conversation: a list of every request that waits for them as the owner,
   * the same set the web's approvals list shows, with each request's buttons
   * or form where its type has a card. `approvals on` and `approvals off`
   * write the caller's own switch of the experimental feature that gives them
   * request cards, unless the install turns the feature on for everyone,
   * which the reply then says; with the feature's mode `off` the command is
   * not there, as before the feature. A caller whose link here came from an
   * email pairing is told to sign in once: the list then shows nothing, since
   * it carries what the requests send, and only a signed-in link gets cards
   * and answers. A caller with no linked account is told how to link one.
   */
  async function handleApprovalsCommand(
    rest: string,
    command: SlackSlashCommand,
    reply: CommandReply,
  ): Promise<void> {
    const action = rest.trim().toLowerCase();
    if (action !== "" && action !== "off" && action !== "on") {
      await reply.ack({
        text: `Usage: \`/${brandShort} approvals\`, \`/${brandShort} approvals on\` or \`/${brandShort} approvals off\`.`,
      });
      return;
    }
    const link = await identityLinks.resolveLink("slack", command.userId);
    if (!link || !ownerRequestCards) {
      await reply.ack({
        text: `Link your account first: run \`/${brandShort} login\`.`,
      });
      return;
    }
    if (action === "" && link.source !== "oauth") {
      await reply.ack({ text: signInForList() });
      return;
    }
    const ownerSub = link.keycloakSub;
    const optIn = deps.ownerRequestsOptIn ?? OWNER_REQUESTS_OFF;
    const signIn =
      link.source === "oauth"
        ? ""
        : ` Run \`/${brandShort} login\` once first. Your Slack account here was linked by email, so until you sign in, no card comes to you here, \`/${brandShort} approvals\` shows nothing here, and your answers here do not count.`;
    const afterSignIn =
      link.source === "oauth" ? "" : ` once you run \`/${brandShort} login\``;
    await reply.ack();
    try {
      if (action === "") {
        const list = await ownerRequestCards.list(ownerSub);
        await reply.respond(list.text, list.blocks);
        return;
      }
      if (optIn.mode === "on") {
        await reply.respond(
          action === "on"
            ? `Cards are on for everyone on this install. When one of your agents needs your answer, you get a card in your DM with the app.${signIn}`
            : `The operator turned cards on for everyone on this install. You cannot turn them off here.`,
        );
        return;
      }
      if (action === "off") {
        await ownerRequestCards.cardsOff(ownerSub);
        await reply.respond(
          `Cards are off. Requests wait for you in the app, and \`/${brandShort} approvals\` ${afterSignIn ? `lists them${afterSignIn}` : "still lists them"}. A card whose request still waits stays until the request ends. Run \`/${brandShort} approvals on\` to turn cards back on.`,
        );
        return;
      }
      await ownerRequestCards.cardsOn(ownerSub);
      await reply.respond(
        `Cards are on. When one of your agents needs your answer, you get a card in your DM with the app. Answer it there with its buttons. Run \`/${brandShort} approvals off\` to stop the cards.${signIn}`,
      );
    } catch (err) {
      getLogger().warn(
        { action, code: slackErrorCode(err) },
        "owner_request.command_failed",
      );
      await reply
        .respond("That didn't work. Try again in a moment.")
        .catch(() => {});
    }
  }

  async function refreshApprovalsList(
    event: SlackMessageAction,
    replace: SlackReplaceMessage,
  ): Promise<void> {
    const list = await approvalsListFor(event.userId);
    try {
      await replace(list);
    } catch (err) {
      getLogger().warn(
        { channelId: event.channelId, code: slackErrorCode(err) },
        "owner_request.list_refresh_failed",
      );
      const gw = await ensureGateway();
      await gw
        ?.postEphemeral({
          channel: event.channelId,
          user: event.userId,
          ...list,
          teamId: event.teamId,
        })
        .catch((postErr: unknown) =>
          getLogger().warn(
            { channelId: event.channelId, code: slackErrorCode(postErr) },
            "owner_request.list_post_failed",
          ),
        );
    }
  }

  async function openCommandMenu(
    command: SlackSlashCommand,
    reply: CommandReply,
  ): Promise<void> {
    await reply.ack();
    const menu = await commandMenuMessage(command.channelId, command.userId);
    try {
      await reply.respond(menu.text, menu.blocks);
    } catch (err) {
      getLogger().warn(
        { channelId: command.channelId, code: slackErrorCode(err) },
        "slack.command_menu.open_failed",
      );
      await reply.respond(usageText()).catch(() => {});
    }
  }

  async function runMenuCommand(
    event: SlackMessageAction,
    text: string,
    deliver: (reply: string | null, blocks?: SlackBlock[]) => Promise<void>,
    run: (
      command: SlackSlashCommand,
      ack: SlackAck,
      respond: SlackRespond,
    ) => Promise<void> = handleCommand,
  ): Promise<void> {
    let delivered = false;
    const once = async (reply: string | null, blocks?: SlackBlock[]) => {
      if (delivered) return;
      delivered = true;
      await deliver(reply, blocks);
    };
    try {
      await run(
        {
          text,
          userId: event.userId,
          channelId: event.channelId,
          teamId: event.teamId,
          triggerId: "",
          ...(event.channelName ? { channelName: event.channelName } : {}),
        },
        async (response) => {
          if (response) await once(response.text, response.blocks);
        },
        once,
      );
    } catch (err) {
      getLogger().warn(
        { channelId: event.channelId, code: slackErrorCode(err) },
        "slack.command_menu.action_failed",
      );
      await once("That didn't work. Try again in a moment.");
    }
    await once(null);
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: An interaction with an element of an Agent's
   * post behaves as a message in that post's thread, addressed to the Agent
   * that made the post: a click on a choice button, or a change of a select,
   * a checkbox or another field. The Agent comes from the element's
   * identifier, which only the platform writes, never from the post's
   * content. The interaction enters the same inbound path as a typed
   * message, so the binding check, the gates, thread ownership, burst
   * gathering and steering all apply to it. It has no message of its own:
   * its time stands in for one, so catch-up reads up to that moment. The
   * platform never changes the post: what it shows after an answer is the
   * Agent's to decide, with an edit. So the person who clicked a button is
   * told privately once the click is passed on, and the same click by the
   * same person, with the same field values, is not passed on again for a
   * minute or until the Agent changes the post. A field that reports each
   * change, such as one that sends every keystroke, is passed on once it has
   * been quiet, with its last value, so typing does not start a turn per
   * character.
   */
  const passedClicks = createTtlMap<string, Map<string, number>>({
    ttlMs: PASSED_CLICK_TTL_MS,
  });

  const clicksInFlight = new Set<string>();

  const fieldChangesWaiting = new Map<string, ReturnType<typeof setTimeout>>();

  async function passInteractionOn(
    event: SlackMessageAction,
    post: SlackClickedPost,
    instanceName: string,
    what: string,
    onDelivered: () => void,
  ): Promise<void> {
    const fields = channelFieldValues(post.fields, instanceName);
    const held =
      Object.keys(fields).length > 0
        ? ` The post's fields hold ${JSON.stringify(fields)}.`
        : "";
    await handleInbound(
      {
        user: event.userId,
        sender: { kind: "person", user: event.userId },
        channel: event.channelId,
        ts: post.clickedAt,
        threadTs: post.threadTs ?? post.ts,
        text: `${what}${held} This is not a typed message, so it has no message of its own: to react, name your post's ts. Slack does not check a form, so an empty field comes as null. The post stays as it is until you change it with edit_post.`,
        teamId: event.teamId,
      },
      {
        directMessage: isDirectMessageId(event.channelId),
        click: { instanceName, onDelivered },
      },
    );
  }

  async function handleButtonClick(
    event: SlackMessageAction,
    post: SlackClickedPost,
    instanceName: string,
  ): Promise<void> {
    if (!gateway) return;
    const gw = gateway;
    const label = post.label ?? "";
    const tell = (text: string) =>
      gw
        .postEphemeral({
          channel: event.channelId,
          user: event.userId,
          teamId: event.teamId,
          ...(post.threadTs ? { threadTs: post.threadTs } : {}),
          text,
        })
        .catch((err: unknown) =>
          getLogger().warn(
            { channelId: event.channelId, code: slackErrorCode(err) },
            "slack.interaction.notice_failed",
          ),
        );
    const postKey = messageKey(event.channelId, post.ts);
    const fields = channelFieldValues(post.fields, instanceName);
    const click = `${event.userId} ${event.actionId} ${JSON.stringify(fields)}`;
    const inFlight = `${postKey} ${click}`;
    if (clicksInFlight.has(inFlight)) return;
    const now = Date.now();
    if ((passedClicks.get(postKey)?.get(click) ?? 0) > now) {
      await tell(
        `Your click on "${label}" was already passed on. Wait for the answer.`,
      );
      return;
    }
    clicksInFlight.add(inFlight);
    const value = event.value ? ` Its value is "${event.value}".` : "";
    let delivered = false;
    try {
      await passInteractionOn(
        event,
        post,
        instanceName,
        `[button click] The button "${label}" on your post (ts ${post.ts}) was clicked.${value}`,
        () => {
          if (delivered) return;
          delivered = true;
          const stillHeld = [...(passedClicks.get(postKey) ?? [])].filter(
            ([, until]) => until > now,
          );
          passedClicks.set(
            postKey,
            new Map([...stillHeld, [click, now + PASSED_CLICK_TTL_MS]]),
          );
          clicksInFlight.delete(inFlight);
          void resolveAgentName(instanceName)
            .catch(() => instanceName)
            .then((name) =>
              tell(`Your click on "${label}" was passed to ${name}.`),
            );
        },
      );
    } finally {
      clicksInFlight.delete(inFlight);
    }
  }

  function handleFieldChange(
    event: SlackMessageAction,
    post: SlackClickedPost,
    instanceName: string,
    name: string,
  ): void {
    const pass = () =>
      passInteractionOn(
        event,
        post,
        instanceName,
        `[field change] The "${name}" field (${post.elementType}) on your post (ts ${post.ts}) changed to ${JSON.stringify(channelFieldValue(post.changed))}.`,
        () => {},
      ).catch((err: unknown) =>
        getLogger().warn(
          { channelId: event.channelId, code: slackErrorCode(err) },
          "slack.interaction.field_change_failed",
        ),
      );
    if (fieldChangeQuietMs <= 0) {
      void pass();
      return;
    }
    const key = `${messageKey(event.channelId, post.ts)} ${event.userId} ${event.actionId}`;
    clearTimeout(fieldChangesWaiting.get(key));
    const timer = setTimeout(() => {
      fieldChangesWaiting.delete(key);
      void pass();
    }, fieldChangeQuietMs);
    timer.unref();
    fieldChangesWaiting.set(key, timer);
  }

  async function handleAgentInteraction(
    event: SlackMessageAction,
    action: AgentAction,
  ): Promise<void> {
    const post = event.post;
    if (!post) return;
    await match(action)
      .with({ kind: "button" }, ({ agentId }) =>
        handleButtonClick(event, post, agentId),
      )
      .with({ kind: "field" }, ({ agentId, name }) =>
        handleFieldChange(event, post, agentId, name),
      )
      .exhaustive();
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the web app's pages a Slack answer may send a
   * person to, built on the one base URL the server knows, so nothing an agent
   * holds has to name an address. */
  function webPages(): SlackWebLinks {
    return slackWebLinks(uiBaseUrl);
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the app's own Home tab setting is this page's
   * off-switch — an install without the tab refuses every publish — so the
   * first refusal per workspace is noted and the rest are dropped, rather than
   * one line per open. */
  const homeOff = new Set<SlackWorkspace>();

  /* UNIT_BOUNDARY_DESCRIPTION: one person's Home renders are drawn one at a
   * time, in the order they were asked for, and a newer ask replaces one still
   * waiting — the conversation it names included, so a page always judges the
   * DM of the open it drew for and not the DM of an earlier one. A slow read can
   * otherwise land after a newer open and put the old page back on the person's
   * screen. */
  const homeRenders = new Map<
    string,
    { wanted: number; running: boolean; channel: string | undefined }
  >();

  function paintHome(
    teamId: SlackWorkspace,
    slackUserId: string,
    channel?: string,
  ): Promise<void> {
    const key = `${teamId}|${slackUserId}`;
    const state = homeRenders.get(key) ?? {
      wanted: 0,
      running: false,
      channel: undefined,
    };
    homeRenders.set(key, state);
    state.wanted += 1;
    state.channel = channel;
    if (state.running) return Promise.resolve();
    state.running = true;
    return (async () => {
      try {
        while (state.wanted > 0) {
          state.wanted = 0;
          await drawHome(teamId, slackUserId, state.channel);
        }
      } finally {
        state.running = false;
        if (state.wanted === 0) homeRenders.delete(key);
      }
    })();
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the DM a Get started button signs in to: the one
   * Slack named on the open when it is an IM, else the one its own
   * `conversations.open` returns. A linked viewer needs neither. */
  async function getStartedChannel(
    gw: SlackGateway,
    teamId: SlackWorkspace,
    slackUserId: string,
    channel: string | undefined,
  ): Promise<string> {
    if (channel && isDirectMessageId(channel)) return channel;
    const opened = await gw.openDirectMessage(slackUserId, teamId);
    if (!isDirectMessageId(opened))
      throw new Error("Slack returned no direct message with that person");
    return opened;
  }

  /* UNIT_BOUNDARY_DESCRIPTION: what the Home tab of one person shows, drawn on
   * every open: the welcome that offers the same sign-in the DM does, or their
   * agents, the web-app pages and the control that closes the DM this workspace
   * reads as linked. The account is the one this workspace's link names — never
   * a link proven elsewhere — and a lookup or link that failed draws the page
   * that claims nothing rather than leaving the last account's list on the
   * screen. */
  async function drawHome(
    teamId: SlackWorkspace,
    slackUserId: string,
    channel?: string,
  ): Promise<void> {
    const gw = await ensureGateway();
    if (!gw || !slackUserId) return;
    const pages = webPages();
    const app = {
      brandName: brand.name,
      agentsUrl: pages.agents,
      settingsUrl: pages.settings,
      connectionsUrl: pages.connections,
    };
    /* UNIT_BOUNDARY_DESCRIPTION: only the DM Slack names on the open is judged:
     * the page costs a linked person no conversation of its own, so one client
     * that omits the DM gets the page without the control.
     */
    const dmChannelId =
      channel !== undefined && isDirectMessageId(channel) ? channel : undefined;
    /* UNIT_BOUNDARY_DESCRIPTION: whether Disconnect may be offered is the one
     * optional read of the page, so an answer it cannot get hides that button
     * alone: the agent list the identity read already authorized still stands.
     */
    const canDisconnect = async (): Promise<boolean> => {
      if (dmChannelId === undefined || dmBridges?.homeDisconnect === undefined)
        return false;
      try {
        return await dmBridges.homeDisconnect.connected(teamId, dmChannelId);
      } catch (err) {
        getLogger().warn(
          { teamId, userId: slackUserId, code: slackErrorCode(err) },
          "slack.home.disconnect_unavailable: drawn without the control",
        );
        return false;
      }
    };
    let view: ChannelBlock;
    try {
      const ownerSub = await slackOwnerIn(teamId, slackUserId);
      view = ownerSub
        ? slackHomeView({
            ...app,
            linked: {
              agents: (await ownedAgentNames(ownerSub)).map((agent) => ({
                name: agent.name,
                url: agentPageUrl(webBase, agent.id, "setup"),
              })),
              canDisconnect: await canDisconnect(),
            },
          })
        : slackHomeView({
            ...app,
            linked: null,
            getStartedUrl: await authorizeUrl(
              "onboard",
              slackUserId,
              await getStartedChannel(gw, teamId, slackUserId, channel),
              teamId,
            ),
            /* UNIT_BOUNDARY_DESCRIPTION: a DM this person closed still holding a
             * binding gets the control back, so the repeat is a press and not a
             * support request: the mark is their own and deletes no link. */
            canDisconnect:
              (await canDisconnect()) &&
              dmBridges?.homeDisconnect !== undefined &&
              (await dmBridges.homeDisconnect
                .closed(teamId, slackUserId)
                .catch(() => false)),
          });
    } catch (err) {
      getLogger().warn(
        { teamId, userId: slackUserId, code: slackErrorCode(err) },
        "slack.home.unavailable: showing the page that claims nothing",
      );
      view = slackHomeUnavailableView({ brandName: brand.name });
    }
    try {
      await gw.publishHome({ teamId, userId: slackUserId, view });
    } catch (err) {
      if (slackErrorCode(err) === "not_enabled") {
        if (!homeOff.has(teamId)) {
          homeOff.add(teamId);
          getLogger().debug(
            { teamId },
            "slack.home.off_in_slack_app: views.publish answered not_enabled",
          );
        }
        return;
      }
      getLogger().warn(
        { teamId, code: slackErrorCode(err) },
        "slack.home.publish_failed",
      );
    }
  }

  /* UNIT_BOUNDARY_DESCRIPTION: Disconnect, pressed on the Home tab. The click
   * proves which Slack person pressed it in which workspace and nothing more, so
   * the account is the one this workspace's link names, the conversation is
   * opened for that person and must be their own 1:1 DM, and only then does
   * anything go. A refusal changes nothing, and the page is drawn again either
   * way because Slack keeps what it last showed. */
  async function handleHomeAction(event: SlackHomeAction): Promise<void> {
    const cleanupOnly = event.actionId === HOME_CLEANUP_ACTION;
    if (event.actionId !== HOME_DISCONNECT_ACTION && !cleanupOnly) return;
    const disconnect = dmBridges?.homeDisconnect;
    const gw = disconnect ? await ensureGateway() : null;
    if (!disconnect || !gw) return;
    /* UNIT_BOUNDARY_DESCRIPTION: the conversation the page is drawn against
     * afterwards, set only once the 1:1 check accepted it: a DM this click could
     * not verify is never reused to decide what that person's page offers. */
    let verified: string | undefined;
    let opened = false;
    try {
      const ownerSub = await slackOwnerIn(event.teamId, event.userId);
      opened = true;
      const dmChannelId = await gw.openDirectMessage(
        event.userId,
        event.teamId,
      );
      const info = await gw.getConversationInfo(dmChannelId, event.teamId);
      if (
        info.kind !== "found" ||
        acceptDirectMessage(info, event.userId) !== null
      )
        throw new Error("not the 1:1 DM with that person");
      verified = dmChannelId;
      /* UNIT_BOUNDARY_DESCRIPTION: the cleanup control promises no unlink, so it
       * never carries one — even when a sign-in landed between the page and the
       * click — and it needs the person's own earlier press, which the transaction
       * checks again. */
      if (cleanupOnly && ownerSub !== null)
        throw new Error("the cleanup control never unlinks");
      if (
        ownerSub === null &&
        !(await disconnect.closed(event.teamId, event.userId))
      )
        throw new Error("no link in this workspace");
      const drawings = await disconnect.disconnect({
        teamId: event.teamId,
        slackUserId: event.userId,
        dmChannelId,
        ownerSub: cleanupOnly ? null : ownerSub,
      });
      getLogger().info(
        { teamId: event.teamId, dmChannelId, cleanupOnly },
        "slack.home.disconnected",
      );
      /* UNIT_BOUNDARY_DESCRIPTION: the drawings this DM held were detached in that
       * same transaction, so this is Slack's copy alone: it is redacted where it
       * stands, and a failed edit leaves no destination a later refresh could use.
       * The requests behind them still wait in the app. */
      if (ownerRequestCards)
        await ownerRequestCards
          .redactDrawings(drawings)
          .catch((err: unknown) =>
            getLogger().warn(
              { teamId: event.teamId, code: slackErrorCode(err) },
              "slack.home.cards_redact_failed",
            ),
          );
    } catch (err) {
      securityLog("warn", "slack.home.disconnect_refused", {
        category: "channel",
        actor: null,
        actorKind: "user",
        surface: "slack",
        decision: "deny",
        reason: "disconnect-refused",
        detail: { teamId: event.teamId, code: slackErrorCode(err) },
      });
    }
    /* UNIT_BOUNDARY_DESCRIPTION: the page is drawn again only for a DM this click
     * verified, or when it named none; a conversation the check rejected is never
     * handed back as the page's own. */
    if (verified !== undefined || !opened)
      await paintHome(event.teamId, event.userId, verified);
  }

  async function handleMessageAction(
    event: SlackMessageAction,
    replace: SlackReplaceMessage,
    reply: SlackPrivateReply,
  ): Promise<void> {
    if (event.actionId === OWNER_REQUEST_OPEN_ACTION) return;
    if (event.actionId === OWNER_REQUEST_RELEASE_ACTION) {
      if (!event.ephemeral) await handleDontWait(event);
      return;
    }
    const ownerAnswer = answerOfAction(event.actionId);
    if (ownerAnswer !== null) {
      const target = buttonTargetOfValue(event.value);
      if (!target) return;
      await ownerRequestCards?.answer({
        target,
        answer: ownerAnswer,
        slackUserId: event.userId,
        teamId: event.teamId,
        reply,
      });
      if (event.ephemeral) await refreshApprovalsList(event, replace);
      return;
    }
    const agentAction = agentActionOf(event.actionId);
    if (agentAction !== null) {
      if (!event.ephemeral) await handleAgentInteraction(event, agentAction);
      return;
    }
    if (!event.ephemeral || !isCommandMenuAction(event.actionId)) return;
    const action = parseCommandMenuAction(event.value);
    if (!action) return;
    const show = async (message: SlackMessageReplacement | null) => {
      try {
        await replace(message);
      } catch (err) {
        getLogger().warn(
          { channelId: event.channelId, code: slackErrorCode(err) },
          "slack.command_menu.update_failed",
        );
      }
    };
    const showResult = (reply: string | null, blocks?: SlackBlock[]) =>
      show(
        reply === null
          ? null
          : blocks
            ? { text: reply, blocks }
            : commandMenuResult(reply),
      );
    await match(action)
      .with({ kind: "home" }, async () =>
        show(await commandMenuMessage(event.channelId, event.userId)),
      )
      .with({ kind: "close" }, () => show(null))
      .with({ kind: "approvals" }, async () =>
        show(await approvalsListFor(event.userId)),
      )
      .with({ kind: "ignored-apps" }, async () =>
        show(
          await commandMenuMessage(
            event.channelId,
            event.userId,
            ignoredAppsMenu,
          ),
        ),
      )
      .with({ kind: "whisper" }, ({ agentName }) =>
        runMenuCommand(
          event,
          `whisper ${agentName}`,
          showResult,
          handleWhisperCommand,
        ),
      )
      .with({ kind: "confirm-disconnect" }, ({ agentName }) =>
        show(confirmDisconnect(agentName)),
      )
      .with({ kind: "delete-help" }, ({ agentName }) =>
        showResult(
          `To delete one of \`${agentName}\`'s posts, run \`/${brandShort} delete <message link>\`. Get the link from the post's "Copy link" action.`,
        ),
      )
      .with({ kind: "run" }, ({ command }) =>
        runMenuCommand(event, command, showResult),
      )
      .exhaustive();
  }

  function pickWhisperTarget(
    roster: RosterEntry[],
    name: string,
    usage: string,
  ): { ok: true; entry: RosterEntry } | { ok: false; text: string } {
    const example = `\`${usage} ${roster[0]!.name} "your message"\``;
    if (!name) {
      const fallback =
        defaultOf(roster) ?? (roster.length === 1 ? roster[0]! : null);
      return fallback
        ? { ok: true, entry: fallback }
        : {
            ok: false,
            text:
              "This conversation has no default agent, so name the one you " +
              `mean — ${example}. Connected here: ${rosterNames(roster)}.`,
          };
    }
    const { matches } = matchRosterName(roster, name);
    if (matches.length === 1) return { ok: true, entry: matches[0]! };
    if (matches.length > 1)
      return {
        ok: false,
        text:
          `More than one agent connected here is called \`${name}\`, so I ` +
          "can't tell which you mean.",
      };
    return {
      ok: false,
      text:
        `No agent called \`${name}\` is connected here. Connected: ` +
        `${rosterNames(roster)}. To whisper a message, put it in quotes — ` +
        `${example}.`,
    };
  }

  async function handleWhisperCommand(
    command: SlackSlashCommand,
    ack: SlackAck,
    respond: SlackRespond,
    receivedAt = Date.now(),
  ) {
    if (!gateway) return;
    const opening = openWhisper(gateway, command);
    await ackWhenReady(
      { ack, respond, receivedAt },
      opening.then((opened) => opened.reply),
      "Couldn't open the whisper. Try again in a moment.",
    );
    const opened = await opening.catch(() => null);
    await opened?.turn?.();
  }

  async function openWhisper(
    gw: SlackGateway,
    command: SlackSlashCommand,
  ): Promise<{ reply: CommandAnswer; turn?: () => Promise<void> }> {
    const usage = `/${brandShort} whisper`;
    const request = parseWhisperRequest(
      command.text.trim().replace(/^\S+/, ""),
    );
    const roster = await resolveRoster(command.channelId);
    if (roster.length === 0) {
      return {
        reply: {
          text: "No agent is connected to this conversation, so there is no one here to whisper to.",
        },
      };
    }
    const picked = pickWhisperTarget(roster, request.name, usage);
    if (!picked.ok) return { reply: { text: picked.text } };
    const target = picked.entry;
    const takes = await takesWhispers(target.instanceName);
    if (takes === null) {
      return {
        reply: {
          text: `Couldn't check whether \`${target.name}\` takes whispers. Try again in a moment.`,
        },
      };
    }
    if (!takes) {
      channelDeny("slack", {
        actor: null,
        agentId: target.instanceName,
        reason: "whisper-off",
        detail: { slackUserId: command.userId, channelId: command.channelId },
      });
      return { reply: { text: whisperOffText(target.name) } };
    }

    let checksMembership = false;
    if (!isDirectMessageId(command.channelId)) {
      try {
        checksMembership = (
          await gw.listSharedChannels(command.userId, command.teamId)
        ).includes(command.channelId);
      } catch (err) {
        getLogger().warn(
          { channelId: command.channelId, code: slackErrorCode(err) },
          "slack.whisper.membership_unknown",
        );
        return {
          reply: {
            text: "Couldn't confirm you're a member of this conversation, so no whisper was opened. Try again in a moment.",
          },
        };
      }
    }

    let dm = "";
    let rootTs: string | null = null;
    try {
      dm = await gw.openDirectMessage(command.userId, command.teamId);
      /* UNIT_BOUNDARY_DESCRIPTION: the root is a post into that DM, so the DM's
       * closure is judged before it is written rather than after. */
      const closed = await bridgeClosed(
        target.instanceName,
        command.teamId,
        dm,
      );
      if (closed) return { reply: { text: closed.error } };
      const root = await gw.postMessage({
        channel: dm,
        teamId: command.teamId,
        text:
          `You're whispering with \`${target.name}\` from <#${command.channelId}>. ` +
          `Reply in this thread to talk to it. Nobody in <#${command.channelId}> ` +
          "sees this conversation, and the agent keeps what you say here out " +
          "of it. Like every conversation with an agent, its owner can read it.",
        metadata: whisperSessionMetadata({
          agentId: target.instanceName,
          origin: command.channelId,
          originWorkspace: command.teamId,
          user: command.userId,
          checksMembership,
        }),
      });
      rootTs = root?.ts ?? null;
    } catch (err) {
      getLogger().warn(
        { agentId: target.instanceName, code: slackErrorCode(err) },
        "slack.whisper.open_failed",
      );
    }
    if (!rootTs) {
      return {
        reply: {
          text: "Couldn't open a direct message with you to whisper in. Try again in a moment.",
        },
      };
    }

    securityLog("info", "channel.whisper_opened", {
      category: "channel",
      actor: null,
      actorKind: "external",
      surface: "slack",
      agentId: target.instanceName,
      result: "success",
      detail: {
        slackUserId: command.userId,
        channelId: command.channelId,
        whisperChannelId: dm,
      },
    });
    let questionTs: string | null = null;
    if (request.message !== null) {
      try {
        const question = await gw.postMessage({
          channel: dm,
          teamId: command.teamId,
          threadTs: rootTs,
          text: whisperQuestionText(request.message),
        });
        questionTs = question?.ts ?? null;
      } catch (err) {
        getLogger().warn(
          { agentId: target.instanceName, code: slackErrorCode(err) },
          "slack.whisper.question_failed",
        );
      }
    }
    const link = await gw
      .getPermalink(dm, rootTs, command.teamId)
      .catch(() => null);
    const questionLost = request.message !== null && questionTs === null;
    const reply = whisperOpenedReply(
      target.name,
      link,
      questionLost
        ? " Your message couldn't be passed on, so send it again in that thread."
        : "",
    );
    if (request.message === null || questionTs === null) return { reply };
    const turn = {
      entry: target,
      origin: command.channelId,
      whisperer: command.userId,
      channelId: dm,
      teamId: command.teamId,
      threadTs: rootTs,
      message: {
        text: request.message,
        eventTs: questionTs,
        images: [],
        files: [],
        release: () => {},
      },
    };
    return { reply, turn: () => enqueueWhisper(turn) };
  }

  async function enqueueWhisper(args: {
    entry: RosterEntry;
    origin: string;
    whisperer: string;
    channelId: string;
    teamId: SlackWorkspace;
    threadTs: string;
    message: Pick<
      AddressedPending,
      "text" | "eventTs" | "images" | "files" | "release"
    >;
  }) {
    const sender: SlackSender = { kind: "person", user: args.whisperer };
    await enqueueAddressed(
      {
        channelId: args.channelId,
        teamId: args.teamId,
        threadTs: args.threadTs,
        oneThread: true,
        instanceName: args.entry.instanceName,
        speakerLabel: false,
        directMessage: true,
        whisper: {
          whisperer: args.whisperer,
          origin: args.origin,
          command: `/${brandShort} whisper`,
        },
      },
      args.whisperer,
      {
        ...args.message,
        slackUserId: args.whisperer,
        sender,
        speaker: await speakerOf(sender),
        inThread: true,
        turn: { owner: args.entry.owner, teamId: args.teamId, ambient: false },
      },
    );
  }

  const whisperRoots = new Map<
    string,
    { session: WhisperSession | null; expiresAt: number }
  >();

  async function resolveWhisperSession(
    gw: SlackGateway,
    channel: string,
    threadTs: string,
    teamId: SlackWorkspace,
  ): Promise<WhisperSession | null> {
    const key = `${teamId}/${channel}/${threadTs}`;
    const now = Date.now();
    const cached = whisperRoots.get(key);
    if (cached && cached.expiresAt > now) return cached.session;
    if (whisperRoots.size > 5_000) {
      for (const [stale, entry] of whisperRoots) {
        if (entry.expiresAt <= now) whisperRoots.delete(stale);
      }
    }
    const [root, botUserId] = await Promise.all([
      gw.getMessage({ channel, ts: threadTs, teamId }),
      gw.getBotUserId(teamId),
    ]);
    const session = root ? parseWhisperSession(root, botUserId) : null;
    whisperRoots.set(key, { session, expiresAt: now + WHISPER_ROOT_TTL_MS });
    return session;
  }

  async function relayWhisperThread(
    event: SlackMentionEvent,
    session: WhisperSession,
    slackUserId: string,
  ) {
    if (!gateway || session.user !== slackUserId) return;
    const gw = gateway;
    const threadTs = event.threadTs ?? event.ts;
    const ended = (why: string) =>
      ephemeral(
        event.channel,
        slackUserId,
        threadTs,
        `This whisper has ended — ${why}. Run \`/${brandShort} whisper\` in a conversation an agent is connected to, to start another.`,
        event.teamId,
      );
    const deny = (reason: string) =>
      channelDeny("slack", {
        actor: null,
        agentId: session.agentId,
        reason,
        detail: {
          slackUserId,
          channelId: session.origin,
          whisperChannelId: event.channel,
        },
      });

    const entry = (await resolveRoster(session.origin)).find(
      (candidate) => candidate.instanceName === session.agentId,
    );
    if (!entry) {
      deny("whisper-unbound");
      await ended(`its agent is no longer connected to <#${session.origin}>`);
      return;
    }
    const takes = await takesWhispers(entry.instanceName);
    if (takes === null) {
      await ephemeral(
        event.channel,
        slackUserId,
        threadTs,
        "Couldn't check whether this agent still takes whispers, so this message wasn't passed on. Send it again in a moment.",
        event.teamId,
      );
      return;
    }
    if (!takes) {
      deny("whisper-off");
      await ephemeral(
        event.channel,
        slackUserId,
        threadTs,
        whispersOffEndedText(session.origin),
        event.teamId,
      );
      return;
    }
    if (session.checksMembership) {
      let member: boolean;
      try {
        member = (
          await gw.listSharedChannels(
            slackUserId,
            session.originWorkspace ?? event.teamId,
          )
        ).includes(session.origin);
      } catch (err) {
        getLogger().warn(
          { agentId: entry.instanceName, code: slackErrorCode(err) },
          "slack.whisper.membership_unknown",
        );
        await ephemeral(
          event.channel,
          slackUserId,
          threadTs,
          `Couldn't confirm you're still in <#${session.origin}>, so this message wasn't passed on. Send it again in a moment.`,
          event.teamId,
        );
        return;
      }
      if (!member) {
        deny("whisper-not-member");
        await ended(`you're no longer in <#${session.origin}>`);
        return;
      }
    }

    const closed = await bridgeClosed(
      entry.instanceName,
      event.teamId,
      event.channel,
    );
    if (closed) {
      await ephemeral(
        event.channel,
        slackUserId,
        threadTs,
        closed.error,
        event.teamId,
      );
      return;
    }
    const fetched = await fetchTurnAttachments(event, slackUserId);
    if (fetched === null) return;
    await enqueueWhisper({
      entry,
      origin: session.origin,
      whisperer: slackUserId,
      channelId: event.channel,
      teamId: event.teamId,
      threadTs,
      message: {
        text: event.text + fetched.withheldNote,
        eventTs: event.ts,
        images: fetched.images,
        files: fetched.files,
        release: fetched.release,
      },
    });
  }

  function rosterRoll(roster: RosterEntry[]): string {
    return roster
      .map(
        (entry) =>
          `• \`${entry.name}\`${entry.isDefault ? " — default" : ""}${
            entry.ambient ? " (reads along)" : ""
          }`,
      )
      .join("\n");
  }

  async function ownerMention(entry: RosterEntry): Promise<string | null> {
    const owner =
      (await getInstanceOwner(entry.instanceName).catch(() => null)) ??
      entry.owner;
    const slackUserId = await ownerSlackUserId(
      entry.instanceName,
      owner,
      entry.teamId,
    );
    if (slackUserId) return `<@${slackUserId}>`;
    const name = await ownerName(entry.instanceName, owner);
    return name ? escapeMrkdwn(name) : null;
  }

  async function ownedRosterRoll(connected: RosterEntry[]): Promise<string> {
    const roster = [
      ...connected.filter((entry) => entry.isDefault),
      ...connected.filter((entry) => !entry.isDefault),
    ];
    const teamId = roster[0]?.teamId;
    const [owners, identities, botUserId] = await Promise.all([
      Promise.all(roster.map(ownerMention)),
      Promise.all(
        roster.map((entry) => resolveAgentIdentity(entry.instanceName)),
      ),
      teamId ? gateway?.getBotUserId(teamId).catch(() => null) : null,
    ]);
    const tag = botUserId ? `<@${botUserId}>` : `@${brand.name}`;
    return roster
      .map((entry, i) => {
        const owner = owners[i] ? `, owned by ${owners[i]}` : "";
        const named = `${tag} ${escapeMrkdwn(entry.name)} &lt;message&gt;`;
        const role = roleLine(identities[i]!.description);
        return (
          `• \`${entry.name}\`${owner}${entry.isDefault ? ", the default" : ""}. ` +
          (entry.ambient
            ? "Reads every message here. "
            : "Reads only messages that tag it. ") +
          (entry.history ? "Can read this conversation's history. " : "") +
          (entry.isDefault
            ? `Reach it with ${tag} &lt;message&gt; or ${named}.`
            : `Reach it with ${named}.`) +
          (role ? `\n      _${role}_` : "")
        );
      })
      .join("\n");
  }

  async function postOnlyRoll(
    posters: Pick<SlackBindingInfo, "instanceName" | "owner" | "teamId">[],
  ): Promise<string> {
    const lines = await Promise.all(
      posters.map(async (poster) => {
        const name = await resolveAgentName(poster.instanceName);
        const owner = await ownerMention({
          ...poster,
          name,
          ambient: false,
          history: false,
          isDefault: false,
        });
        return `• \`${name}\`${owner ? `, owned by ${owner}` : ""}. Its owner removes it with \`/${brandShort} unbind ${name}\`.`;
      }),
    );
    return lines.join("\n");
  }

  function roleLine(description: string): string {
    const chars = [
      ...description.replace(/\s+/g, " ").trim().replaceAll("_", "ˍ"),
    ];
    return escapeMrkdwn(
      chars.length > ROLE_LINE_MAX
        ? `${chars.slice(0, ROLE_LINE_MAX - 1).join("")}…`
        : chars.join(""),
    );
  }

  async function ackWhenReady(
    reply: CommandReply,
    pending: Promise<string | CommandAnswer>,
    failText = "Could not list the agents here. Try again.",
  ): Promise<void> {
    const answer = pending
      .then((ready) => (typeof ready === "string" ? { text: ready } : ready))
      .catch((err: unknown): CommandAnswer => {
        getLogger().warn(
          { code: slackErrorCode(err) },
          "slack.command.reply_failed",
        );
        return { text: failText };
      });
    const left = reply.receivedAt + ROSTER_ACK_BUDGET_MS - Date.now();
    const ready = await Promise.race([
      answer,
      sleep(Math.max(0, left), null, { ref: false }),
    ]);
    if (ready !== null) {
      await reply.ack(ready);
      return;
    }
    await reply.ack();
    try {
      const late = await answer;
      await reply.respond(late.text, late.blocks);
    } catch (err) {
      getLogger().warn(
        { code: slackErrorCode(err) },
        "slack.command.late_reply_failed",
      );
    }
  }

  async function handleWhoCommand(
    command: SlackSlashCommand,
    reply: CommandReply,
  ) {
    const [roster, posters] = await Promise.all([
      resolveRoster(command.channelId),
      channelRegistry.resolveSlackPostOnly?.(command.channelId) ?? [],
    ]);
    if (roster.length === 0 && posters.length === 0) {
      await reply.ack({
        text: `No agent is connected here. Run \`/${brandShort} bind\` to connect one of yours.`,
      });
      return;
    }
    await ackWhenReady(
      reply,
      Promise.all([
        roster.length > 0 ? ownedRosterRoll(roster) : null,
        posters.length > 0 ? postOnlyRoll(posters) : null,
      ]).then(([roll, postOnly]) =>
        [
          roll
            ? `Connected here:\n${roll}`
            : `No agent here can be talked to. Run \`/${brandShort} bind\` to connect one of yours.`,
          ...(postOnly
            ? [
                `Post-only here. These agents may post in this conversation. They read nothing here, and nobody here can talk to them:\n${postOnly}`,
              ]
            : []),
        ].join("\n\n"),
      ),
    );
  }

  async function handleDefaultCommand(
    rest: string,
    command: SlackSlashCommand,
    reply: CommandReply,
  ) {
    const { ack } = reply;
    const roster = await resolveRoster(command.channelId);
    if (roster.length === 0) {
      await ack({ text: "This channel isn't connected to an agent." });
      return;
    }

    if (!rest) {
      const current = roster.find((entry) => entry.isDefault);
      await ackWhenReady(
        reply,
        ownedRosterRoll(roster).then(
          (roll) =>
            (current
              ? `\`${current.name}\` is this channel's default agent — a mention with a message that names no agent reaches it.`
              : "This channel has no default agent set.") +
            `\n\nConnected here:\n${roll}\n\nRun \`/${brandShort} default <agent>\` to change it; only that agent's owner can.`,
        ),
      );
      return;
    }

    const { matches } = matchRosterName(roster, rest);
    if (matches.length === 0) {
      await ack({
        text: `No agent called \`${rest}\` is connected here.\n\nConnected:\n${rosterRoll(roster)}`,
      });
      return;
    }
    if (matches.length > 1) {
      await ack({
        text: `More than one agent connected here is called \`${rest}\`, so I can't tell which you mean.`,
      });
      return;
    }
    const target = matches[0]!;

    if (target.isDefault) {
      await ack({
        text: `\`${target.name}\` is already this channel's default agent.`,
      });
      return;
    }

    const invoker = await identityLinks.resolve("slack", command.userId);
    if (!invoker) {
      await ack({
        text: `Link your account first — run \`/${brandShort} login\`, then \`/${brandShort} default ${target.name}\` again.`,
      });
      return;
    }

    const agentOwner = await getInstanceOwner(target.instanceName);
    if (invoker !== target.owner && invoker !== agentOwner) {
      channelDeny("slack", {
        actor: invoker,
        agentId: target.instanceName,
        reason: "not-agent-owner",
        detail: {
          slackUserId: command.userId,
          channelId: command.channelId,
        },
      });
      await ack({
        text: `Only \`${target.name}\`'s owner can make it the default agent — being the default sends it every unnamed mention, so the load lands on them.`,
      });
      return;
    }

    const previous = roster.find((entry) => entry.isDefault);
    const changed = await setSlackDefault(
      target.instanceName,
      command.channelId,
    );
    if (!changed) {
      await ack({
        text: `Couldn't set \`${target.name}\` as the default — it may have just been disconnected.`,
      });
      return;
    }

    securityLog("info", "channel.default_changed", {
      category: "authz-list",
      actor: invoker,
      actorKind: "user",
      surface: "slack",
      agentId: target.instanceName,
      result: "success",
      detail: {
        slackUserId: command.userId,
        channelId: command.channelId,
        ...(previous ? { previousAgentId: previous.instanceName } : {}),
      },
    });

    await ack({
      text:
        `\`${target.name}\` is now this channel's default agent — mentions with a message that names no agent reach it` +
        (previous ? `, not \`${previous.name}\`` : "") +
        `. Every agent here stays reachable by name.`,
    });
  }

  const isBinderOrOwner = async (
    binding: RosterEntry,
    invoker: string,
  ): Promise<boolean> => {
    const owner = await getInstanceOwner(binding.instanceName);
    return invoker === binding.owner || invoker === owner;
  };

  function anyRosterOwner(roster: RosterEntry[]) {
    return async (invoker: string): Promise<boolean> => {
      for (const entry of roster) {
        if (entry.owner === invoker) return true;
        if ((await getInstanceOwner(entry.instanceName)) === invoker)
          return true;
      }
      return false;
    };
  }

  async function authorizeActor(
    command: SlackSlashCommand,
    ack: SlackAck,
    opts: {
      agentId: string | null;
      subcommand: string;
      allowed: (invoker: string) => Promise<boolean>;
      denyReason: string;
      denyCopy: string;
    },
  ): Promise<string | null> {
    const invoker = await identityLinks.resolve("slack", command.userId);
    const detail = {
      slackUserId: command.userId,
      channelId: command.channelId,
    };
    if (!invoker) {
      channelDeny("slack", {
        actor: null,
        agentId: opts.agentId,
        reason: "unlinked",
        detail,
      });
      await ack({
        text: `Link your account first — run \`/${brandShort} login\`, then \`/${brandShort} ${opts.subcommand}\` again.`,
      });
      return null;
    }
    if (await opts.allowed(invoker)) return invoker;
    channelDeny("slack", {
      actor: invoker,
      agentId: opts.agentId,
      reason: opts.denyReason,
      detail,
    });
    await ack({ text: opts.denyCopy });
    return null;
  }

  function appLabel(app: SlackIgnoredApp): string {
    return `\`${app.name || app.botId}\``;
  }

  function ignoredListCopy(ignored: SlackIgnoredApp[]): string {
    return ignored.length === 0
      ? `The agents here hear every app and webhook. To ignore one, run \`/${brandShort} ignore <link to one of its posts>\`.`
      : `The agents here ignore posts from ${ignored.map(appLabel).join(", ")}. Run \`/${brandShort} unignore <app>\` to hear one again.`;
  }

  async function resolveLinkedApp(
    linkText: string,
    teamId: SlackWorkspace,
  ): Promise<{ ok: true; app: SlackIgnoredApp } | { ok: false; text: string }> {
    const link = parseAgentPostLink(linkText);
    if (!link)
      return {
        ok: false,
        text: `That isn't a message link. Use the post's "Copy link" action.`,
      };
    const post = gateway
      ? await gateway.getMessage({ ...link, teamId }).catch(() => null)
      : null;
    if (!post)
      return {
        ok: false,
        text: "I can't find that message. Check the link points at a message in this workspace, and that I am in that conversation.",
      };
    if (agentAuthor(post))
      return {
        ok: false,
        text: "That is an agent's post. Posts by agents always reach the other agents here; only apps and webhooks can be ignored.",
      };
    if (!post.botId)
      return {
        ok: false,
        text: "That message is from a person. Only apps and webhooks can be ignored.",
      };
    return { ok: true, app: { botId: post.botId, name: post.botName ?? "" } };
  }

  async function handleIgnoreCommand(
    rest: string,
    command: SlackSlashCommand,
    ack: SlackAck,
  ) {
    const roster = await resolveRoster(command.channelId);
    if (roster.length === 0) {
      await ack({
        text: `No agent is connected here, so there is nothing to ignore apps for. Run \`/${brandShort} bind\` to connect one.`,
      });
      return;
    }
    const linkText = /^\S+/.exec(rest)?.[0] ?? "";
    if (!linkText) {
      await ack({
        text: ignoredListCopy(await ignoredApps.list(command.channelId)),
      });
      return;
    }
    const resolved = await resolveLinkedApp(linkText, command.teamId);
    if (!resolved.ok) {
      await ack({ text: resolved.text });
      return;
    }
    const invoker = await authorizeActor(command, ack, {
      agentId: roster[0]?.instanceName ?? null,
      subcommand: "ignore <message link>",
      allowed: anyRosterOwner(roster),
      denyReason: "not-binder-or-owner-here",
      denyCopy:
        "Only someone who connected an agent here, or owns one connected here, can change which apps the agents here ignore.",
    });
    if (!invoker) return;
    const added = await ignoredApps.ignore(
      command.channelId,
      resolved.app,
      invoker,
    );
    if (added)
      securityLog("info", "channel.app_ignored", {
        category: "authz-list",
        actor: invoker,
        actorKind: "user",
        surface: "slack",
        agentId: roster[0]!.instanceName,
        result: "success",
        detail: {
          slackUserId: command.userId,
          channelId: command.channelId,
          botId: resolved.app.botId,
        },
      });
    await ack({
      text: added
        ? `The agents here now ignore posts from ${appLabel(resolved.app)}. Run \`/${brandShort} unignore ${resolved.app.name || resolved.app.botId}\` to hear it again.`
        : `The agents here already ignore ${appLabel(resolved.app)}.`,
    });
  }

  async function handleUnignoreCommand(
    rest: string,
    command: SlackSlashCommand,
    ack: SlackAck,
  ) {
    const roster = await resolveRoster(command.channelId);
    const ignored = await ignoredApps.list(command.channelId);
    const wanted = rest.trim();
    if (!wanted || roster.length === 0) {
      await ack({ text: ignoredListCopy(ignored) });
      return;
    }
    let app: SlackIgnoredApp;
    if (parseAgentPostLink(wanted)) {
      const resolved = await resolveLinkedApp(wanted, command.teamId);
      if (!resolved.ok) {
        await ack({ text: resolved.text });
        return;
      }
      app = resolved.app;
    } else {
      const name = wanted.toLowerCase();
      const matches = ignored.filter(
        (entry) => (entry.name || entry.botId).toLowerCase() === name,
      );
      if (matches.length !== 1) {
        await ack({
          text:
            (matches.length === 0
              ? `No ignored app here is called \`${wanted}\`. `
              : `More than one ignored app here is called \`${wanted}\`; run \`/${brandShort} unignore <link to one of its posts>\` instead. `) +
            ignoredListCopy(ignored),
        });
        return;
      }
      app = matches[0]!;
    }
    const invoker = await authorizeActor(command, ack, {
      agentId: roster[0]?.instanceName ?? null,
      subcommand: `unignore ${wanted}`,
      allowed: anyRosterOwner(roster),
      denyReason: "not-binder-or-owner-here",
      denyCopy:
        "Only someone who connected an agent here, or owns one connected here, can change which apps the agents here ignore.",
    });
    if (!invoker) return;
    const removed = await ignoredApps.unignore(command.channelId, app.botId);
    if (removed)
      securityLog("info", "channel.app_unignored", {
        category: "authz-list",
        actor: invoker,
        actorKind: "user",
        surface: "slack",
        agentId: roster[0]!.instanceName,
        result: "success",
        detail: {
          slackUserId: command.userId,
          channelId: command.channelId,
          botId: app.botId,
        },
      });
    await ack({
      text: removed
        ? `The agents here hear ${appLabel(app)} again.`
        : `The agents here don't ignore ${appLabel(app)}.`,
    });
  }

  function whisperOffText(name: string): string {
    return (
      `Whispers to \`${name}\` are turned off. ` +
      "Mention it in the conversation instead."
    );
  }

  function whispersOffEndedText(origin: string): string {
    return (
      "This whisper has ended: the agent's owner turned whispers off. " +
      `To keep talking to it, mention it in <#${origin}>.`
    );
  }

  async function noticeWhispersTurnedOff(
    instanceName: string,
    where: {
      channel: string;
      teamId: SlackWorkspace;
      whisperer: string;
      origin: string;
      threadTs: string | undefined;
    },
  ) {
    if ((await takesWhispers(instanceName)) !== false) return;
    await ephemeral(
      where.channel,
      where.whisperer,
      where.threadTs,
      whispersOffEndedText(where.origin),
      where.teamId,
    );
  }

  /* UNIT_BOUNDARY_DESCRIPTION: a Restricted Agent takes no whispers: a
   * whisper lets anyone in a conversation drive it and read its answer, which
   * only its owner may. */
  async function takesWhispers(instanceName: string): Promise<boolean | null> {
    try {
      if (await isRestricted(instanceName)) return false;
      const agent = await agents().get(instanceName);
      return agent !== null && agent.spec.whispersOff !== true;
    } catch (err) {
      getLogger().warn(
        { agentId: instanceName, code: slackErrorCode(err) },
        "slack.whisper.setting_unread",
      );
      return null;
    }
  }

  async function handleWhisperSwitchCommand(
    action: "on" | "off",
    nameArg: string,
    command: SlackSlashCommand,
    ack: SlackAck,
  ) {
    const usage = `/${brandShort} whisper <agent> ${action}`;
    const invoker = await identityLinks.resolve("slack", command.userId);
    if (!invoker) {
      channelDeny("slack", {
        actor: null,
        reason: "unlinked",
        detail: { slackUserId: command.userId, channelId: command.channelId },
      });
      await ack({
        text: `Link your account first: run \`/${brandShort} login\`, then \`${usage}\` again.`,
      });
      return;
    }

    const owned = agentsFor(invoker);
    let candidates: Agent[];
    try {
      const mine = await owned.list();
      if (nameArg) {
        candidates = mine.filter((agent) => sameAgentName(agent.name, nameArg));
      } else {
        const here = new Set(
          (await resolveRoster(command.channelId)).map((e) => e.instanceName),
        );
        candidates = mine.filter((agent) => here.has(agent.id));
      }
    } catch (err) {
      getLogger().warn(
        { code: slackErrorCode(err) },
        "slack.whisper.switch_lookup_failed",
      );
      await ack({
        text: "Couldn't look up your agents. Try again in a moment.",
      });
      return;
    }
    if (candidates.length !== 1) {
      const names = candidates.map((agent) => `\`${agent.name}\``).join(", ");
      await ack({
        text:
          candidates.length > 1
            ? `More than one of your agents matches: ${names}. Name one, or use the platform UI.`
            : nameArg
              ? `You have no agent called \`${nameArg}\`. Only an agent's owner can change its whispers.`
              : `Name one of your agents: \`${usage}\`.`,
      });
      return;
    }
    const target = candidates[0]!;

    const enable = action === "on";
    if (enable === (target.spec.whispersOff !== true)) {
      await ack({
        text: `Whispers to \`${target.name}\` are already ${action}.`,
      });
      return;
    }

    let updated: Agent | null;
    try {
      updated = await owned.update({ id: target.id, whisper: enable });
    } catch (err) {
      getLogger().warn(
        { agentId: target.id, code: slackErrorCode(err) },
        "slack.whisper.switch_failed",
      );
      updated = null;
    }
    if (!updated) {
      await ack({
        text: `Couldn't change whispers for \`${target.name}\`. Try again in a moment.`,
      });
      return;
    }
    securityLog("info", "channel.whisper_toggled", {
      category: "authz-list",
      actor: invoker,
      actorKind: "user",
      surface: "slack",
      agentId: target.id,
      result: "success",
      detail: {
        slackUserId: command.userId,
        channelId: command.channelId,
        whisper: enable,
      },
    });

    await ack({
      text: enable
        ? `Whispers to \`${target.name}\` turned on. Anyone in a conversation it is connected to can talk to it privately with \`/${brandShort} whisper\`, and you can read every whisper in its sessions. Run \`/${brandShort} whisper ${target.name} off\` to turn them off again.`
        : `Whispers to \`${target.name}\` turned off in every conversation it is connected to. Open whisper threads with it end at their next message.`,
    });
  }

  interface BindingSwitch {
    verb: "ambient" | "history";
    title: string;
    perAgentNote: string;
    isOn: (entry: RosterEntry) => boolean;
    state: (on: boolean) => string;
    set: (
      agentId: string,
      slackChannelId: string,
      on: boolean,
    ) => Promise<void>;
    auditEvent: string;
    denyCopy: string;
    turnedOn: (agentName: string) => string;
    turnedOff: (agentName: string) => string;
    warnsPendingTerms: boolean;
  }

  const AMBIENT_SWITCH: BindingSwitch = {
    verb: "ambient",
    title: "Ambient mode",
    perAgentNote: "Ambient is set per agent",
    isOn: (entry) => entry.ambient,
    state: (on) =>
      on
        ? "on — it reads along and may chime in without being mentioned"
        : "off — it only responds to mentions",
    set: setSlackChannelAmbient,
    auditEvent: "channel.ambient_toggled",
    denyCopy:
      "Only the person who connected this channel, or the agent's owner, can change ambient mode.",
    turnedOn: (name) =>
      `Ambient mode turned on — \`${name}\` now reads along in this channel and may chime in without being mentioned when it can clearly help. It still answers mentions as usual; run \`/${brandShort} ambient ${name} off\` to make it mentions-only again.`,
    turnedOff: (name) =>
      `Ambient mode turned off — \`${name}\` now only responds when mentioned.`,
    warnsPendingTerms: true,
  };

  const HISTORY_SWITCH: BindingSwitch = {
    verb: "history",
    title: "Channel history",
    perAgentNote: "Channel history is set per agent",
    isOn: (entry) => entry.history,
    state: (on) =>
      on
        ? "on — it can read this conversation's older messages and its threads when an answer needs them"
        : "off — it sees only the newest messages it is handed here",
    set: setSlackChannelHistory,
    auditEvent: "channel.history_toggled",
    denyCopy:
      "Only the person who connected this channel, or the agent's owner, can change channel history.",
    turnedOn: (name) =>
      `Channel history turned on — from its next session, \`${name}\` can read this conversation's older messages and its threads when an answer needs them. What it reads lands in its sessions, which its owner can see. Run \`/${brandShort} history ${name} off\` to turn it off.`,
    turnedOff: (name) =>
      `Channel history turned off — \`${name}\` now sees only the newest messages it is handed here.`,
    warnsPendingTerms: false,
  };

  async function handleSwitchCommand(
    spec: BindingSwitch,
    rest: string,
    command: SlackSlashCommand,
    ack: SlackAck,
  ) {
    const { action, nameArg } = parseSwitchArgs(rest);
    const subcommand = action ? `${spec.verb} ${action}` : spec.verb;

    const picked = await pickRosterAgent(
      command.channelId,
      nameArg,
      (name) =>
        `/${brandShort} ${spec.verb} ${name}${action ? ` ${action}` : ""}`,
    );
    if (!picked.ok) {
      await ack({ text: picked.text });
      return;
    }
    const binding = picked.entry;

    const isOn = spec.isOn(binding);
    if (!action) {
      const others = picked.roster.filter(
        (entry) => entry.instanceName !== binding.instanceName,
      );
      const othersNote =
        others.length > 0
          ? ` ${spec.perAgentNote}; the others here are ${others
              .map((e) => `\`${e.name}\` (${spec.isOn(e) ? "on" : "off"})`)
              .join(", ")}.`
          : "";
      await ack({
        text:
          `${spec.title} for \`${binding.name}\` is ${spec.state(isOn)}. Use \`/${brandShort} ${spec.verb} ${binding.name} on\` or \`/${brandShort} ${spec.verb} ${binding.name} off\` to change it.` +
          othersNote,
      });
      return;
    }
    const enable = action === "on";

    const invoker = await authorizeActor(command, ack, {
      agentId: binding.instanceName,
      subcommand,
      allowed: (invoker) => isBinderOrOwner(binding, invoker),
      denyReason: "not-binder-or-owner",
      denyCopy: spec.denyCopy,
    });
    if (!invoker) return;

    if (enable === isOn) {
      await ack({
        text: `${spec.title} is already ${enable ? "on" : "off"}.`,
      });
      return;
    }

    await spec.set(binding.instanceName, command.channelId, enable);
    securityLog("info", spec.auditEvent, {
      category: "authz-list",
      actor: invoker,
      actorKind: "user",
      surface: "slack",
      agentId: binding.instanceName,
      result: "success",
      detail: {
        slackUserId: command.userId,
        channelId: command.channelId,
        [spec.verb]: enable,
      },
    });

    const termsPending =
      spec.warnsPendingTerms &&
      enable &&
      !(await isTermsAccepted(binding.owner))
        ? ` Heads-up: the person who connected this channel hasn't accepted the Terms of Use at ${uiBaseUrl} yet, so the agent stays silent until they do.`
        : "";
    await ack({
      text: enable
        ? `${spec.turnedOn(binding.name)}${termsPending}`
        : spec.turnedOff(binding.name),
    });
  }

  async function fetchTurnAttachments(
    event: SlackMentionEvent,
    slackUserId: string,
  ): Promise<TurnAttachments | null> {
    if (!gateway) return null;
    const { images, files, later, failures, release } =
      await fetchSlackAttachments(
        gateway,
        event.files,
        slackUserId,
        heldBudget,
        event.teamId,
      );
    for (const f of failures) {
      await ephemeral(
        event.channel,
        slackUserId,
        event.threadTs,
        `Couldn't use attached ${f.plural ? `${f.kind}s` : f.kind} '${f.name}': ${f.reason}`,
        event.teamId,
      );
    }
    return {
      images,
      files,
      withheldNote: renderWithheldNote(failures) + renderLargeFilesNote(later),
      release,
    };
  }

  async function fetchLargeFile(
    gw: SlackGateway,
    agentId: string,
    { file, uploader }: SlackFileInfo,
    target: SlackBoundConversation,
  ): Promise<AttachmentResult | { error: string }> {
    const name = attachmentName(file);
    try {
      const opened = await gw.openFile(file, target.teamId);
      if (!opened) {
        const reason = await withheldCopy(
          gw,
          target.teamId,
          { kind: "web_page" },
          "file",
        );
        return { error: `couldn't fetch ${name}: ${reason}` };
      }
      const path = await fileStreams(agentId).receive(
        inboundFilePath({
          conversation: target.id,
          name,
          unique: randomUUID().slice(0, 8),
        }),
        opened,
      );
      securityLog("info", "channel.file.delivered", {
        category: "channel",
        actor: uploader ?? "unknown",
        actorKind: "external",
        surface: "slack",
        agentId,
        result: "success",
        target: path,
        detail: { file: name, bytes: file.size },
      });
      return {
        path,
        name,
        size: file.size,
        ...(file.mimetype ? { contentType: file.mimetype } : {}),
        conversationId: target.id,
      };
    } catch (err) {
      return { error: `couldn't fetch ${name}: ${formatError(err)}` };
    }
  }

  async function deliverTurnFiles(opts: {
    agentId: string;
    conversation: string;
    files: FetchedFile[];
    onWithheld?: (failure: FetchedFailure) => Promise<void>;
  }): Promise<TurnDelivery> {
    if (opts.files.length === 0) return { files: [], withheldNote: "" };
    const delivered: DeliveredFile[] = [];
    const failures: FetchedFailure[] = [];
    try {
      const store = workspaceFiles(opts.agentId);
      for (const f of opts.files) {
        try {
          const path = await store.write({
            path: inboundFilePath({
              conversation: opts.conversation,
              name: f.name,
              unique: randomUUID().slice(0, 8),
            }),
            bytes: f.bytes,
            ...(f.contentType ? { contentType: f.contentType } : {}),
          });
          delivered.push({
            name: f.name,
            path,
            size: f.bytes.length,
            ...(f.contentType ? { contentType: f.contentType } : {}),
          });
          securityLog("info", "channel.file.delivered", {
            category: "channel",
            actor: f.uploader,
            actorKind: "external",
            surface: "slack",
            agentId: opts.agentId,
            result: "success",
            target: path,
            detail: { file: f.name, bytes: f.bytes.length },
          });
        } catch (err) {
          getLogger().warn(
            {
              agentId: opts.agentId,
              file: f.name,
              bytes: f.bytes.length,
              code: slackErrorCode(err),
            },
            "slack.file.undelivered",
          );
          failures.push({
            name: f.name,
            kind: "file",
            reason: `the agent couldn't be handed it (${formatError(err)}). Try resending.`,
          });
        }
      }
    } catch (err) {
      getLogger().warn(
        { agentId: opts.agentId, code: slackErrorCode(err) },
        "slack.file_delivery.failed",
      );
      for (const f of opts.files) {
        if (delivered.some((d) => d.name === f.name)) continue;
        failures.push({
          name: f.name,
          kind: "file",
          reason: `the agent couldn't be handed it (${formatError(err)}). Try resending.`,
        });
      }
    }
    for (const f of failures) await opts.onWithheld?.(f);
    return { files: delivered, withheldNote: renderWithheldNote(failures) };
  }

  /* UNIT_BOUNDARY_DESCRIPTION: a DM nothing answers yet first tries the DM
   * Bridge, which answers a person it can prove at once; anyone else gets a
   * sign-in button, and what they wrote waits for the assistant that sign-in
   * connects. A channel or group gets the ordinary bind link as a button. */
  async function answerUnboundConversation(
    signedEvent: SlackMentionEvent,
    event: SlackMentionEvent,
    directMessage: boolean,
    slackUserId: string,
  ): Promise<void> {
    if (!gateway || !slackUserId) return;
    const gw = gateway;
    const reply = (text: string, button?: { label: string; url: string }) =>
      gw.postEphemeral({
        channel: event.channel,
        user: slackUserId,
        teamId: event.teamId,
        text,
        ...(button ? { blocks: linkButtonReply({ text, ...button }) } : {}),
      });
    if (directMessage || isDirectMessageId(event.channel)) {
      const key = pendingDmKey(event.teamId, event.channel);
      const answered = await onePerDm(key, async () => {
        if ((await resolveRoster(event.channel)).length > 0) return true;
        if (await pairedOnInbound(event, slackUserId)) return true;
        try {
          const kept = (await pendingDmMessages.peek(key)) ?? [];
          await pendingDmMessages.set(
            key,
            [...kept, signedEvent].slice(-PENDING_DM_MAX),
          );
        } catch (err) {
          getLogger().warn(
            { channelId: event.channel, code: slackErrorCode(err) },
            "slack.onboarding.stash_failed",
          );
        }
        return false;
      });
      if (answered) {
        await handleInbound(signedEvent, { directMessage: true }, true);
        return;
      }
      await reply(
        `This conversation isn't connected to an agent yet. Get started to sign in to ${brand.name}: your assistant then joins this DM and answers your message.`,
        {
          label: "Get started",
          url: await authorizeUrl(
            "onboard",
            slackUserId,
            event.channel,
            event.teamId,
          ),
        },
      );
      return;
    }
    const where = event.channelType === "mpim" ? "group" : "channel";
    /* UNIT_BOUNDARY_DESCRIPTION: a conversation whose only agents post here
     * still answers a mention, saying who is here and why nobody can talk to
     * them, rather than reading as empty: the person who just connected one
     * learns it worked and what it does. */
    const posters = await postOnlyEntries(event.channel).catch(() => []);
    if (posters.length > 0) {
      await reply(await postOnlyHereCopy(posters, where), {
        label: "Connect an agent",
        url: await authorizeUrl(
          "bind",
          slackUserId,
          event.channel,
          event.teamId,
        ),
      });
      return;
    }
    const text = `No agent is connected to this ${where} yet. Connect one of your agents, then @-mention it here.`;
    await reply(text, {
      label: "Connect an agent",
      url: await authorizeUrl("bind", slackUserId, event.channel, event.teamId),
    });
  }

  /* UNIT_BOUNDARY_DESCRIPTION: an unbound DM's pairing, its stash and the
   * welcome that drains it run one at a time per DM on the leader's worker, so
   * two quick messages neither drop each other from the stash nor pair twice. */
  const dmQueues = new Map<string, Promise<unknown>>();
  function onePerDm<T>(key: string, run: () => Promise<T>): Promise<T> {
    const next = (dmQueues.get(key) ?? Promise.resolve()).then(run, run);
    const settled = next.catch(() => undefined);
    dmQueues.set(key, settled);
    void settled.then(() => {
      if (dmQueues.get(key) === settled) dmQueues.delete(key);
    });
    return next;
  }

  function pendingDmKey(teamId: SlackWorkspace, dmChannelId: string): string {
    return `${teamId}:${dmChannelId}`;
  }

  async function pairedOnInbound(
    event: SlackMentionEvent,
    slackUserId: string,
  ): Promise<boolean> {
    if (!dmPairing || !gateway) return false;
    try {
      const email =
        (await gateway.getUserInfo(slackUserId, event.teamId))?.email ?? null;
      const paired = await dmPairing({
        teamId: event.teamId,
        dmChannelId: event.channel,
        slackUserId,
        email,
      });
      return paired !== null;
    } catch (err) {
      getLogger().warn(
        { channelId: event.channel, code: slackErrorCode(err) },
        "slack.dm_pairing.failed",
      );
      return false;
    }
  }

  function noDefaultAgentCopy(
    roster: RosterEntry[],
    ambiguousName: string | null,
  ): string {
    const names = roster.map((entry) => `\`${entry.name}\``).join(", ");
    return (
      (ambiguousName
        ? `More than one agent here is called \`${ambiguousName}\`, and this channel has no default agent to fall back to. `
        : "This channel has no default agent, so a mention with no name doesn't reach anyone. ") +
      `Start your mention with the agent you want: ${names}. ` +
      `An agent's owner can make it the default with \`/${brandShort} default <agent>\`.`
    );
  }

  type OwnedPending = PendingMessage & {
    channelId: string;
    threadTs: string;
    teamId: SlackWorkspace;
    reroute: () => Promise<void>;
    /* UNIT_BOUNDARY_DESCRIPTION: set when a final admission check drops this
     * message, so the steer's bookkeeping covers only what was admitted. */
    droppedByRelease?: boolean;
  };

  const ownedQueues = new Map<string, ConversationQueue<OwnedPending>>();

  function ownedQueueKey(instanceName: string, sessionId: string): string {
    return `${instanceName}|${sessionId}`;
  }

  function ownedRefOf(msg: OwnedPending, sessionId: string): TurnRef {
    return {
      channel: msg.channelId,
      threadTs: msg.threadTs,
      eventTs: msg.eventTs,
      teamId: msg.teamId,
      sessionId,
      text: msg.text,
      slackUserId: msg.slackUserId,
      hasThread: true,
      hadAttachments: msg.images.length > 0 || msg.files.length > 0,
    };
  }

  type EditSettles = Array<() => void>;

  function ownedThreadReader(channel: string, threadTs: string): string {
    return `owned ${channel} ${threadTs}`;
  }

  async function ownedBatches(
    gw: SlackGateway,
    instanceName: string,
    queued: OwnedPending[],
    settles?: EditSettles,
  ): Promise<OwnedThreadBatch[]> {
    const byThread = new Map<string, OwnedPending[]>();
    for (const msg of queued) {
      const key = `${msg.channelId} ${msg.threadTs}`;
      byThread.set(key, [...(byThread.get(key) ?? []), msg]);
    }
    return Promise.all(
      [...byThread.values()].map(async (messages) => {
        const first = messages[0]!;
        const owned = await ownedThreads
          .find(first.channelId, first.threadTs)
          .catch(() => null);
        const edits =
          owned && settles
            ? messageEdits.readBy(first.channelId, {
                agentId: instanceName,
                session: ownedThreadReader(first.channelId, first.threadTs),
                threadTs: first.threadTs,
                since: owned.deliveredUpTo,
                carried: messages.map((m) => m.eventTs),
              })
            : null;
        if (edits) settles?.push(edits.settle);
        return {
          channel: first.channelId,
          threadTs: first.threadTs,
          firstLine: owned?.firstLine ?? "",
          messages: messages.map((m) => ({
            ts: m.eventTs,
            speaker: m.speaker,
            text: m.text,
            ...(m.edited ? { edited: true } : {}),
          })),
          changed: await labelChangedMessages(
            gw,
            instanceName,
            first.teamId,
            edits?.owed ?? [],
          ),
          missed: owned
            ? await missedInOwnedThread(gw, instanceName, owned, messages)
            : [],
        };
      }),
    );
  }

  async function missedInOwnedThread(
    gw: SlackGateway,
    instanceName: string,
    owned: SlackOwnedThread,
    carried: OwnedPending[],
  ): Promise<string[]> {
    const oldest = carried.reduce(
      (min, m) => (isAfterTs(min, m.eventTs) ? m.eventTs : min),
      carried[0]!.eventTs,
    );
    try {
      const read = await gw.getThreadReplies({
        channel: owned.channelId,
        threadTs: owned.threadTs,
        teamId: owned.teamId,
        limit: THREAD_LOOKBACK,
        oldest: owned.deliveredUpTo,
      });
      const carriedTs = new Set(carried.map((m) => m.eventTs));
      const entries = read.messages
        .filter(
          (message) =>
            message.ts !== undefined &&
            message.ts !== owned.threadTs &&
            !carriedTs.has(message.ts) &&
            isAfterTs(message.ts, owned.deliveredUpTo) &&
            isAfterTs(oldest, message.ts),
        )
        .map((message) => ({ message, footer: agentAuthor(message) }))
        .filter((e) => e.footer?.agentId !== instanceName);
      if (entries.length === 0) return [];
      const names = await resolveAuthorNames(entries, resolveAgentName);
      return labelMessages(
        entries,
        names,
        instanceName,
        {
          userId: await gw.getBotUserId(owned.teamId).catch(() => null),
          label: botHistoryLabel(brand),
        },
        { showThreadMarkers: false },
      );
    } catch (err) {
      getLogger().warn(
        {
          agentId: instanceName,
          channelId: owned.channelId,
          threadTs: owned.threadTs,
          code: slackErrorCode(err),
        },
        "slack.owned_thread.catchup_failed",
      );
      return [];
    }
  }

  async function markOwnedDelivered(
    batch: Array<Pick<OwnedPending, "channelId" | "threadTs" | "eventTs">>,
  ): Promise<void> {
    const newest = new Map<string, (typeof batch)[number]>();
    for (const msg of batch) {
      const key = `${msg.channelId} ${msg.threadTs}`;
      const seen = newest.get(key);
      if (!seen || isAfterTs(msg.eventTs, seen.eventTs)) newest.set(key, msg);
    }
    for (const msg of newest.values()) {
      await ownedThreads
        .markDelivered(msg.channelId, msg.threadTs, msg.eventTs)
        .catch((err) =>
          getLogger().warn(
            {
              channelId: msg.channelId,
              threadTs: msg.threadTs,
              code: slackErrorCode(err),
            },
            "slack.owned_thread.boundary_unsaved",
          ),
        );
    }
  }

  async function ownedTurnPrompt(
    gw: SlackGateway,
    instanceName: string,
    batch: OwnedPending[],
    settles: EditSettles,
  ): Promise<string | ContentBlock[]> {
    const batches = await ownedBatches(gw, instanceName, batch, settles);
    const owner = await resolveChannelOwner(instanceName, batch[0]!.teamId);
    const files = await deliverTurnFiles({
      agentId: instanceName,
      conversation: slackThreadKey(batch[0]!.channelId, batch[0]!.threadTs),
      files: batch.flatMap((m) => m.files),
    });
    return framePrompt({
      contract: ownedThreadGuidance({
        owner,
        steered: false,
        several: batches.length > 1,
      }),
      text: ownedThreadMessages(batches) + files.withheldNote,
      images: batch.flatMap((m) => m.images),
      files: files.files,
    });
  }

  async function ownedSteerText(
    gw: SlackGateway,
    instanceName: string,
    batch: OwnedPending[],
  ): Promise<string> {
    const batches = await ownedBatches(gw, instanceName, batch);
    return [
      ownedThreadGuidance({
        owner: await resolveChannelOwner(instanceName, batch[0]!.teamId),
        steered: true,
        several: batches.length > 1,
      }),
      ownedThreadMessages(batches),
    ].join("\n\n");
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: the session that owned the thread is gone, so
   * the thread has no owner any more and the message takes the road it would
   * have taken had nobody owned the thread.
   */
  async function releaseOwnedThread(
    instanceName: string,
    sessionId: string,
    batch: OwnedPending[],
  ): Promise<void> {
    getLogger().info(
      { agentId: instanceName, sessionId },
      "slack.owned_thread.session_gone: the session that started the thread no longer exists; its threads are released",
    );
    await ownedThreads.forgetSession(instanceName, sessionId).catch(() => {});
    for (const msg of batch) {
      msg.release();
      forgetReception(msg.channelId, msg.eventTs, instanceName);
      await msg.reroute();
    }
  }

  function createOwnedQueue(
    key: string,
    instanceName: string,
    sessionId: string,
  ): ConversationQueue<OwnedPending> {
    const steeredRefs: TurnRef[] = [];
    return createConversationQueue<OwnedPending>({
      settleMs,
      canSteer: (msg) => !carriesAttachments(msg),
      runTurn: async (queued, onSession, steersSettled) => {
        const gw = gateway;
        if (!gw) return;
        /* UNIT_BOUNDARY_DESCRIPTION: one queue per Session mixes the Session's
         * threads, so each message is judged by its own destination — a revoked
         * DM's message is dropped without dropping an unrelated thread's. */
        const batch: OwnedPending[] = [];
        for (const message of queued) {
          if (
            isDirectMessageId(message.channelId) &&
            (await bridgeClosed(
              instanceName,
              message.teamId,
              message.channelId,
            ))
          ) {
            message.release();
            continue;
          }
          batch.push(message);
        }
        const first = batch[0];
        if (!first) return;
        const owner = await getInstanceOwner(instanceName);
        if (!owner || !(await isTermsAccepted(owner))) return;
        const held = await spendHold?.(instanceName, {
          kind: "ambient",
          channel: "slack",
        });
        if (held) {
          getLogger().info(
            { agentId: instanceName, sessionId, reason: held },
            "slack.owned_thread.skipped_spend",
          );
          return;
        }
        const refs = batch.map((m) => ownedRefOf(m, sessionId));
        for (const ref of refs) beginTurn(instanceName, ref);
        const settles: EditSettles = [];
        let outcome: TurnOutcome = "failure";
        let failureReason: string | undefined;
        let gone = false;
        let delivered: OwnedPending[] = [];
        try {
          await runWhileAgentStarts(async () => {
            await agents().ensureReady(instanceName);
            const acp = makeAcpClient(instanceName);
            const sessions = await acp.listSessions();
            if (!sessions.some((s) => s.sessionId === sessionId)) {
              gone = true;
              return;
            }
            /* UNIT_BOUNDARY_DESCRIPTION: the DM may have been revoked while the
             * machinery woke or waited, so every message is judged again here
             * by its own destination — the unrelated threads of this batch
             * still run. */
            const admitted = await admittedOwned(
              instanceName,
              sessionId,
              batch,
            );
            delivered = admitted;
            for (const message of batch)
              if (!admitted.includes(message)) message.release();
            if (admitted.length === 0) return;
            const prompt = await ownedTurnPrompt(
              gw,
              instanceName,
              admitted,
              settles,
            );
            await acp.sendPrompt(prompt, {
              resumeSessionId: sessionId,
              surface: MESSAGE_SURFACE,
              channelRules,
              onSession,
            });
          }, wakeWait);
          if (gone) {
            outcome = "success";
            await releaseOwnedThread(instanceName, sessionId, batch);
            return;
          }
          outcome = "success";
          for (const settle of settles) settle();
          await steersSettled();
          await markOwnedDelivered([
            ...delivered,
            ...steeredRefs.map((ref) => ({
              channelId: ref.channel,
              threadTs: ref.threadTs,
              eventTs: ref.eventTs,
            })),
          ]);
        } catch (err) {
          failureReason = classifyTurnFailure(err).reason;
          getLogger().warn(
            {
              agentId: instanceName,
              sessionId,
              reason: failureReason,
              code: slackErrorCode(err),
            },
            "slack.owned_thread.turn_failed",
          );
        } finally {
          await steersSettled();
          for (const ref of refs) endTurn(instanceName, ref);
          emit({
            type: EventType.ChannelTurnRelayed,
            channel: "slack",
            agentId: instanceName,
            actorSub: null,
            externalActorId: batch.at(-1)!.slackUserId,
            outcome,
            ...(failureReason !== undefined ? { reason: failureReason } : {}),
            ambient: true,
          });
        }
      },
      steer: async (target, batch, request) => {
        const gw = gateway;
        if (!gw) return "refused";
        const admitted = await admittedOwned(instanceName, sessionId, batch);
        if (admitted.length === 0) return "refused";
        return steerChannelTurn(
          makeAcpClient(instanceName),
          target,
          await ownedSteerText(gw, instanceName, admitted),
          { ...request, channelRules },
          {
            surface: "slack",
            fields: { agentId: instanceName, sessionId },
          },
        );
      },
      onSteered: (batch) => {
        for (const msg of batch) {
          if (msg.droppedByRelease) {
            msg.release();
            continue;
          }
          const ref = { ...ownedRefOf(msg, sessionId), steered: true };
          beginTurn(instanceName, ref);
          steeredRefs.push(ref);
          if (msg.edited)
            messageEdits.tell(
              msg.channelId,
              msg.eventTs,
              ownedThreadReader(msg.channelId, msg.threadTs),
            );
          msg.release();
        }
      },
      onTurnSettled: (batch) => {
        for (const ref of steeredRefs) endTurn(instanceName, ref);
        steeredRefs.length = 0;
        for (const msg of batch) msg.release();
      },
      onEmpty: () => {
        ownedQueues.delete(key);
      },
      onError: (err) => {
        getLogger().warn(
          { agentId: instanceName, sessionId, code: slackErrorCode(err) },
          "slack.owned_thread.drain_failed",
        );
      },
    });
  }

  type OwnedRouting =
    | { owner: null }
    | {
        owner: string;
        dropped: boolean;
        rateChecked: boolean;
        queued?: boolean;
      };

  /**
   * UNIT_BOUNDARY_DESCRIPTION: keep only the owned messages whose own
   * destination still admits the Agent, in the thread the Session still owns.
   * It is the last thing that happens before a prompt or a steer, so a batch
   * admitted before a revoke cannot carry a released DM's, or a forgotten
   * thread's, content into a running or new turn, and its unrelated threads are
   * kept rather than dropped with it.
   */
  async function admittedOwned(
    instanceName: string,
    sessionId: string,
    messages: OwnedPending[],
  ): Promise<OwnedPending[]> {
    const connected = await channelRegistry
      .resolveSlackChannelsByInstance(instanceName)
      .catch(() => []);
    const kept: OwnedPending[] = [];
    for (const message of messages) {
      const owned = await ownedThreads
        .find(message.channelId, message.threadTs)
        .catch(() => null);
      if (
        owned?.agentId !== instanceName ||
        owned.sessionId !== sessionId ||
        !ownedConversationHeld(connected, message.channelId) ||
        (isDirectConversation(message.channelId) &&
          (await bridgeClosed(instanceName, message.teamId, message.channelId)))
      ) {
        message.droppedByRelease = true;
        continue;
      }
      kept.push(message);
    }
    return kept;
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: a message in a thread one of an Agent's
   * Sessions started goes to that Session, whoever wrote it and whether or
   * not it tags the Agent, and the owning Agent takes it no other way. Another
   * Agent tagged in the thread still gets it as usual, which is how one Agent
   * asks another. The owning Agent's own posts never come back to it, and bot
   * posts pass the rate limit once, here, so two Agents cannot wake each other
   * in a loop there. Every message waits in one queue per Session, so two
   * owned threads never send two prompts into one Session at once.
   */
  async function routeOwnedThreadMessage(
    event: SlackMentionEvent,
    reroute: () => Promise<void>,
    clickedAgent?: string,
  ): Promise<OwnedRouting> {
    if (!event.threadTs || !gateway) return { owner: null };
    let owned: SlackOwnedThread | null;
    try {
      owned = await ownedThreads.find(event.channel, event.threadTs);
    } catch (err) {
      getLogger().warn(
        { channelId: event.channel, code: slackErrorCode(err) },
        "slack.owned_thread.unread",
      );
      return { owner: null };
    }
    if (!owned) return { owner: null };
    if (clickedAgent !== undefined && owned.agentId !== clickedAgent)
      return { owner: null };
    const connected = await channelRegistry
      .resolveSlackChannelsByInstance(owned.agentId)
      .catch(() => []);
    if (!ownedConversationHeld(connected, event.channel))
      return { owner: null };
    if (
      isDirectConversation(event.channel) &&
      (await bridgeClosed(owned.agentId, owned.teamId, event.channel))
    )
      return { owner: owned.agentId, dropped: true, rateChecked: false };
    const sender = event.sender;
    const { agentId, sessionId } = owned;
    if (await isIgnoredApp(sender, event.channel))
      return { owner: agentId, dropped: true, rateChecked: false };
    if (!senderReaches(sender, { instanceName: agentId }))
      return { owner: agentId, dropped: false, rateChecked: false };
    if (!(await admitBotPost(sender, event)))
      return { owner: agentId, dropped: true, rateChecked: true };
    const reception = claimReception<OwnedReception>(event.channel, event.ts, {
      road: "owned",
      instanceName: agentId,
      text: event.text,
      queue: null,
    });
    if (!reception)
      return { owner: agentId, dropped: false, rateChecked: true };
    const slackUserId = sender.kind === "person" ? sender.user : "";
    const fetched = await fetchSlackAttachments(
      gateway,
      event.files,
      slackUserId,
      heldBudget,
      event.teamId,
    );
    securityLog("info", "channel.authz", {
      category: "channel",
      actor: null,
      actorKind: "external",
      surface: "slack",
      agentId,
      decision: "allow",
      detail: {
        basis: "place",
        trigger: "owned-thread",
        slackUserId,
        ...senderDetail(sender),
        channelId: event.channel,
      },
    });
    const speaker = await speakerOf(sender);
    const key = ownedQueueKey(agentId, sessionId);
    const withheldNote =
      renderWithheldNote(fetched.failures) +
      renderLargeFilesNote(fetched.later);
    const queue = getOrCreateQueue(ownedQueues, key, () =>
      createOwnedQueue(key, agentId, sessionId),
    );
    reception.queue = queue;
    void queue.submit({
      text: reception.text + withheldNote,
      ...(withheldNote ? { withheldNote } : {}),
      eventTs: event.ts,
      slackUserId,
      sender,
      speaker,
      images: fetched.images,
      files: fetched.files,
      release: fetched.release,
      channelId: event.channel,
      threadTs: event.threadTs,
      /* UNIT_BOUNDARY_DESCRIPTION: the workspace the thread was recorded in,
       * not the one the event happens to be tagged with — a Grid reply can
       * carry the person's home workspace, and every later admission and TurnRef
       * must use the workspace the authorization was made in. */
      teamId: owned.teamId,
      reroute,
    });
    return { owner: agentId, dropped: false, rateChecked: true, queued: true };
  }

  async function tipSlashCommand(event: SlackMentionEvent, user: string) {
    try {
      const verb = await mentionedCommand(
        event.text,
        await resolveRoster(event.channel),
        async () =>
          (await ignoredApps.list(event.channel)).map(
            (app) => app.name || app.botId,
          ),
      );
      const key = `${event.channel} ${event.ts}`;
      if (!verb || commandTipsSent.get(key) !== undefined) return;
      commandTipsSent.set(key, true);
      getLogger().info(
        { channelId: event.channel, command: verb },
        "slack.mention.command_tip",
      );
      await ephemeral(
        event.channel,
        user,
        event.threadTs,
        `Everyone in this channel can see this message. It looks like you tried the \`${verb}\` command. Commands run only as \`/${brandShort} ${verb}\`, and \`/${brandShort} help\` lists them all.`,
        event.teamId,
      );
    } catch (err) {
      getLogger().warn(
        { channelId: event.channel, code: slackErrorCode(err) },
        "slack.mention.command_tip_failed",
      );
    }
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: An in-chat unbind of a DM the Bridge paired. The
   * record decides the target and the authorization, so the command works after
   * the earlier attempt already removed the binding, and the DM is closed
   * before anything is deleted: an outcome that could not close it says so
   * instead of claiming closure. It answers `null` when no record matches, so
   * the ordinary unbind can release a conversation the Bridge never paired.
   */
  async function releaseBridgedDm(
    command: SlackSlashCommand,
    ack: SlackAck,
    pending: {
      agentId: string;
      ownerSub: string;
      state: "active" | "revoking";
    }[],
    rest: string,
  ): Promise<string | null> {
    const named = rest.trim();
    let target = named
      ? pending.find((record) => record.agentId === named)
      : pending.length === 1
        ? pending[0]
        : undefined;
    let label = target
      ? `\`${(await resolveAgentDisplayName(target.agentId)) ?? target.agentId}\``
      : null;
    if (!target && named) {
      const roster = await resolveRoster(command.channelId);
      const matches = matchRosterName(roster, named).matches;
      const entry = matches.length === 1 ? matches[0] : null;
      if (entry) {
        target = pending.find(
          (record) => record.agentId === entry.instanceName,
        );
        if (target) label = `\`${entry.name}\``;
      }
    }
    if (!target) {
      if (pending.length > 1)
        return (
          `This DM has more than one agent the DM Bridge paired (${pending
            .map((record) => record.agentId)
            .join(", ")}). ` +
          `Run \`/${brandShort} unbind <agent>\` to say which one.`
        );
      return null;
    }
    const record = target;
    const invoker = await authorizeActor(command, ack, {
      agentId: record.agentId,
      subcommand: "unbind",
      allowed: async (who) =>
        who === record.ownerSub ||
        who === (await getInstanceOwner(record.agentId)),
      denyReason: "not-binder-or-owner",
      denyCopy:
        "Only the person who paired this DM, or the agent's owner, can disconnect it.",
    });
    if (!invoker) return "";

    let outcome: SlackDmReleaseOutcome;
    try {
      outcome =
        (await dmBridges?.releaseInChat({
          agentId: record.agentId,
          teamId: command.teamId,
          slackChannelId: command.channelId,
        })) ?? "none";
    } catch (err) {
      getLogger().warn(
        { code: slackErrorCode(err), agentId: record.agentId },
        "slack.unbind.bridge_release_failed",
      );
      outcome = "failed";
    }
    if (outcome === "none") return null;
    const who = label ?? "The agent";
    if (outcome === "failed")
      return `Could not close ${who} here, so nothing was changed. Try again in a moment.`;
    if (outcome === "superseded")
      return `${who} was connected again while it was being released, so it stays connected.`;

    /* UNIT_BOUNDARY_DESCRIPTION: the binding is gone from the worker's point of
     * view whether or not the cleanup finished — a half-done revoke deleted it
     * first — so the registration goes and the DM stays closed until a connect
     * reopens it. */
    securityLog("info", "channel.dm_bridge_released", {
      category: "authz-list",
      actor: invoker,
      actorKind: "user",
      surface: "slack",
      agentId: record.agentId,
      result: "success",
      detail: {
        slackUserId: command.userId,
        channelId: command.channelId,
        state: outcome,
      },
    });
    emit({
      type: EventType.SlackDisconnected,
      agentId: record.agentId,
      slackChannelId: command.channelId,
      ownerSub: record.ownerSub,
    });
    return `${who} disconnected. The owner can pair it again from the platform when they want it back.`;
  }

  async function postOnlyEntries(channelId: string): Promise<RosterEntry[]> {
    const posters =
      (await channelRegistry.resolveSlackPostOnly?.(channelId)) ?? [];
    return Promise.all(
      posters.map(async (poster) => ({
        ...poster,
        name: await resolveAgentName(poster.instanceName),
        ambient: false,
        history: false,
        isDefault: false,
      })),
    );
  }

  async function postOnlyNamed(
    text: string,
    channelId: string,
  ): Promise<string | null> {
    const posters =
      (await channelRegistry.resolveSlackPostOnly?.(channelId)) ?? [];
    if (posters.length === 0) return null;
    return openingName(
      text,
      await Promise.all(
        posters.map((poster) => resolveAgentName(poster.instanceName)),
      ),
    );
  }

  async function postOnlyHereCopy(
    posters: RosterEntry[],
    where: string,
  ): Promise<string> {
    const lines = await Promise.all(
      posters.map(async (poster) =>
        (await restrictedAgent(poster.instanceName))
          ? `\`${poster.name}\` is a restricted agent: it only posts here, and only its owner talks to it, in their own DM.`
          : `\`${poster.name}\` only posts here: nobody here can talk to it.`,
      ),
    );
    return (
      `${lines.join(" ")} ` +
      `For an agent people here can talk to, connect one to this ${where}, then @-mention it.`
    );
  }

  function postOnlyNotice(name: string, takenBy: string | null): string {
    return (
      `\`${name}\` is connected here as post-only: it posts in this ` +
      "conversation, but it reads nothing here and nobody here can talk to " +
      "it, so it did not get your message. Only its owner can pass something " +
      `on to it; \`/${brandShort} who\` names them.` +
      (takenBy
        ? ` Your message went to \`${takenBy}\`, the default agent here.`
        : "")
    );
  }

  async function handleInbound(
    signedEvent: SlackMentionEvent,
    opts: {
      directMessage: boolean;
      click?: { instanceName: string; onDelivered?: () => void };
    },
    rerouted = false,
  ) {
    if (!gateway) return;

    const event = await withoutAgentSignature(gateway, signedEvent);
    const sender = event.sender;
    if (opts.directMessage && sender.kind !== "person") return;
    if (sender.kind === "person" && !rerouted)
      void noteSlackUse(sender.user, { tagged: !opts.directMessage });
    if (
      !opts.directMessage &&
      !opts.click &&
      sender.kind === "person" &&
      !rerouted
    )
      await tipSlashCommand(event, sender.user);
    if (
      !rerouted &&
      sender.kind !== "person" &&
      !firstBotMentionSighting(event.channel, event.ts)
    )
      return;
    const owned = rerouted
      ? { owner: null }
      : await routeOwnedThreadMessage(
          event,
          () => handleInbound(signedEvent, opts, true),
          opts.click?.instanceName,
        );
    if (owned.owner !== null && owned.dropped) return;
    if (await isIgnoredApp(sender, event.channel)) return;
    const slackUserId = sender.kind === "person" ? sender.user : "";

    const threadTs = event.threadTs ?? event.ts;
    if (opts.directMessage && event.threadTs) {
      let whisper: WhisperSession | null;
      try {
        whisper = await resolveWhisperSession(
          gateway,
          event.channel,
          event.threadTs,
          event.teamId,
        );
      } catch (err) {
        getLogger().warn(
          { channelId: event.channel, code: slackErrorCode(err) },
          "slack.whisper.root_unread",
        );
        await ephemeral(
          event.channel,
          slackUserId,
          event.threadTs,
          "Couldn't read this thread from Slack, so your message wasn't passed on. Send it again in a moment.",
          event.teamId,
        );
        return;
      }
      if (whisper) {
        await relayWhisperThread(event, whisper, slackUserId);
        return;
      }
    }
    const roster = await resolveRoster(event.channel);
    const clicked = opts.click
      ? roster.find((entry) => entry.instanceName === opts.click?.instanceName)
      : undefined;
    const routed = opts.click
      ? clicked
        ? { target: clicked, addressedByName: true, ambiguousName: null }
        : null
      : routeMention(event.text, roster);
    if (
      owned.owner !== null &&
      (!routed?.target || routed.target.instanceName === owned.owner)
    ) {
      if (owned.queued) opts.click?.onDelivered?.();
      return;
    }
    const postOnlyName =
      opts.click || routed?.addressedByName
        ? null
        : await postOnlyNamed(event.text, event.channel);
    if (postOnlyName && sender.kind === "person")
      await ephemeral(
        event.channel,
        slackUserId,
        event.threadTs,
        postOnlyNotice(postOnlyName, routed?.target?.name ?? null),
        event.teamId,
      );
    if (postOnlyName && !routed?.target) return;
    if (!routed && opts.click) {
      await gateway.postEphemeral({
        channel: event.channel,
        user: slackUserId,
        teamId: event.teamId,
        text: "The agent that posted this is not connected to this conversation any more, so it did not get what you did here.",
      });
      return;
    }
    if (!routed) {
      await answerUnboundConversation(
        signedEvent,
        event,
        opts.directMessage,
        slackUserId,
      );
      return;
    }
    if (!routed.target) {
      await gateway.postEphemeral({
        channel: event.channel,
        user: slackUserId,
        teamId: event.teamId,
        text: noDefaultAgentCopy(roster, routed.ambiguousName),
      });
      return;
    }
    const binding = routed.target;
    if (!senderReaches(sender, binding)) return;
    const closed = await bridgeClosed(
      binding.instanceName,
      event.teamId,
      event.channel,
    );
    if (closed) {
      await gateway.postEphemeral({
        channel: event.channel,
        user: slackUserId,
        teamId: event.teamId,
        text: closed.error,
      });
      return;
    }
    const rateChecked = rerouted || (owned.owner !== null && owned.rateChecked);
    if (!rateChecked && !(await admitBotPost(sender, event))) return;

    const inThread = !!event.threadTs;
    const conversation: AddressedConversation = {
      channelId: event.channel,
      teamId: binding.teamId,
      threadTs,
      oneThread: inThread || !opts.directMessage,
      instanceName: binding.instanceName,
      speakerLabel: !opts.directMessage,
      directMessage: opts.directMessage,
    };
    const reception = claimReception<AddressedReception>(
      event.channel,
      event.ts,
      {
        road: "addressed",
        instanceName: binding.instanceName,
        text: event.text,
        queue: null,
        conversation,
        slackUserId,
        inThread,
      },
    );
    if (!reception) return;

    const fetched = await fetchTurnAttachments(event, slackUserId);
    if (fetched === null) {
      forgetReception(event.channel, event.ts, binding.instanceName);
      return;
    }
    const speaker = await speakerOf(sender);
    const queue = addressedQueue(conversation, slackUserId);
    reception.queue = queue;
    reception.conversation = addressedConversations.get(queue) ?? conversation;
    opts.click?.onDelivered?.();

    await queue.submit({
      text: reception.text + fetched.withheldNote,
      ...(fetched.withheldNote ? { withheldNote: fetched.withheldNote } : {}),
      eventTs: event.ts,
      slackUserId,
      sender,
      speaker,
      inThread,
      images: fetched.images,
      files: fetched.files,
      release: fetched.release,
      turn: {
        owner: binding.owner,
        teamId: binding.teamId,
        ambient: binding.ambient,
        roster,
        ambiguousName: routed.ambiguousName,
        postOnlyName,
      },
    });
  }

  type AddressedConversation = {
    channelId: string;
    teamId: SlackWorkspace;
    threadTs: string;
    oneThread: boolean;
    instanceName: string;
    speakerLabel: boolean;
    directMessage: boolean;
    whisper?: SlackTurnWhisper;
  };

  type AddressedTurnContext = {
    owner: string;
    teamId: SlackWorkspace;
    ambient: boolean;
    roster?: RosterEntry[];
    ambiguousName?: string | null;
    postOnlyName?: string | null;
  };

  type AddressedPending = PendingMessage & {
    inThread: boolean;
    turn: AddressedTurnContext;
  };

  const addressedQueues = new Map<
    string,
    ConversationQueue<AddressedPending>
  >();

  function addressedQueueKey(
    conversation: AddressedConversation,
    slackUserId: string,
  ): string {
    const where = conversation.oneThread
      ? `thread:${conversation.threadTs}`
      : `dm:${slackUserId}`;
    return `${conversation.instanceName}|${conversation.channelId}|${where}`;
  }

  function carriesAttachments(msg: PendingMessage): boolean {
    return msg.images.length > 0 || msg.files.length > 0;
  }

  function steerFrame(
    conversation: AddressedConversation,
    batch: PendingMessage[],
  ): string {
    const one = batch.length === 1;
    const them = one ? "it" : "them";
    return [
      "<new-messages>",
      `${one ? "Another message" : `${batch.length} more messages`} arrived in this same Slack conversation while you were working.`,
      "If you have not posted a reply yet, answer everything in one reply.",
      conversation.oneThread
        ? `If you already posted a reply that does not cover ${them}, post one more reply that answers only ${them}, with the reply tool and threadTs="${conversation.threadTs}".`
        : `If you already posted a reply that does not cover ${them}, post one more reply that answers only ${them}, with the reply tool.`,
      `If ${one ? "it needs" : "they need"} no answer, call no_reply_needed for ${them}.`,
      ...(conversation.oneThread
        ? []
        : [
            "Several messages now share this turn, so pass the [ts …] tag of the message you are answering as threadTs — a reply naming none is refused.",
          ]),
      ...batch.map(
        (m) =>
          `[ts ${m.eventTs}] ${m.speaker}: ${
            m.edited ? editedMessageText(m.eventTs, m.text, "decline") : m.text
          }`,
      ),
      "</new-messages>",
    ].join("\n");
  }

  function createAddressedQueue(
    key: string,
    conversation: AddressedConversation,
  ): ConversationQueue<AddressedPending> {
    const steeredRefs: TurnRef[] = [];
    const queue: ConversationQueue<AddressedPending> =
      createConversationQueue<AddressedPending>({
        settleMs,
        canSteer: (msg) => !carriesAttachments(msg),
        runTurn: async (queued, onSession, steersSettled) => {
          if (conversation.directMessage) {
            const closed = await bridgeClosed(
              conversation.instanceName,
              conversation.teamId,
              conversation.channelId,
            );
            if (closed) {
              for (const m of queued) m.release?.();
              return;
            }
          }
          const threadKey = slackThreadKey(
            conversation.channelId,
            conversation.threadTs,
          );
          const isCarriedByThread = (m: AddressedPending) =>
            !conversation.oneThread &&
            threadSupersede.isSuperseded(
              conversation.instanceName,
              conversation.channelId,
              m.eventTs,
            );
          noteCarriedByThread(
            conversation.instanceName,
            threadKey,
            queued.filter(isCarriedByThread).map((m) => m.eventTs),
          );
          const batch = queued.filter((m) => !isCarriedByThread(m));
          const latest = batch.at(-1);
          if (!latest) return;
          const { kept, dropped } = batchFiles(batch);
          const held = conversation.oneThread
            ? null
            : holdSupersedable(
                conversation.instanceName,
                conversation.channelId,
                threadKey,
                () => [
                  ...batch.map((m) => m.eventTs),
                  ...steeredRefs.map((ref) => ref.eventTs),
                  ...queue.heldSteer().map((m) => m.eventTs),
                ],
                (ts) => {
                  if (queue.heldSteer().some((m) => m.eventTs === ts))
                    queue.abortSteer();
                },
              );
          await relaySharedTurn({
            channel: conversation.channelId,
            teamId: conversation.teamId,
            threadTs: conversation.threadTs,
            messages: batch.map(
              ({
                text,
                eventTs,
                slackUserId,
                speaker,
                sender,
                inThread,
                edited,
              }) => ({
                text,
                eventTs,
                slackUserId,
                speaker,
                sender,
                inThread,
                ...(edited ? { edited } : {}),
              }),
            ),
            slackUserId: latest.slackUserId,
            instanceName: conversation.instanceName,
            owner: latest.turn.owner,
            ...(latest.turn.teamId ? { teamId: latest.turn.teamId } : {}),
            images: batch.flatMap((m) => m.images),
            files: kept,
            droppedFiles: dropped.map((f) => f.name),
            speakerLabel: conversation.speakerLabel,
            ambient: latest.turn.ambient,
            roster: latest.turn.roster,
            ambiguousName: latest.turn.ambiguousName,
            postOnlyName: latest.turn.postOnlyName,
            ...(conversation.whisper ? { whisper: conversation.whisper } : {}),
            siblingRefs: () => steeredRefs,
            onSession,
            steersSettled,
            ...(held ? { held } : {}),
          }).finally(() => held?.end());
          if (conversation.whisper)
            await noticeWhispersTurnedOff(conversation.instanceName, {
              channel: conversation.channelId,
              teamId: conversation.teamId,
              whisperer: conversation.whisper.whisperer,
              origin: conversation.whisper.origin,
              threadTs: conversation.threadTs,
            });
        },
        steer: async (sessionId, batch, request) => {
          const closed = await bridgeClosed(
            conversation.instanceName,
            conversation.teamId,
            conversation.channelId,
          );
          if (closed) return "refused" as const;
          return steerChannelTurn(
            makeAcpClient(conversation.instanceName),
            sessionId,
            steerFrame(conversation, batch),
            request,
            {
              surface: "slack",
              fields: {
                agentId: conversation.instanceName,
                channelId: conversation.channelId,
              },
            },
          );
        },
        onSteered: (batch) => {
          for (const msg of batch) {
            const ref: TurnRef = {
              channel: conversation.channelId,
              teamId: conversation.teamId,
              threadTs: msg.inThread ? conversation.threadTs : msg.eventTs,
              eventTs: msg.eventTs,
              text: msg.text,
              slackUserId: msg.slackUserId,
              hasThread: msg.inThread,
              hadAttachments: false,
              ...(conversation.whisper
                ? { whisper: conversation.whisper }
                : {}),
              steered: true,
              speaker: msg.speaker,
              addressed: msg.sender.kind === "person",
            };
            beginTurn(conversation.instanceName, ref);
            steeredRefs.push(ref);
            if (msg.edited)
              messageEdits.tell(
                conversation.channelId,
                msg.eventTs,
                slackThreadKey(conversation.channelId, conversation.threadTs),
              );
            securityLog("info", "channel.authz", {
              category: "channel",
              actor: null,
              actorKind: "external",
              surface: "slack",
              agentId: conversation.instanceName,
              decision: "allow",
              detail: {
                basis: "place",
                trigger: "steer",
                slackUserId: msg.slackUserId,
                ...senderDetail(msg.sender),
                channelId:
                  conversation.whisper?.origin ?? conversation.channelId,
                ...(conversation.whisper
                  ? { whisperChannelId: conversation.channelId }
                  : {}),
              },
            });
            msg.release();
          }
        },
        onTurnSettled: (batch) => {
          for (const ref of steeredRefs) {
            endTurn(conversation.instanceName, ref);
          }
          steeredRefs.length = 0;
          for (const msg of batch) msg.release();
        },
        onEmpty: () => {
          addressedQueues.delete(key);
        },
        onError: (err) => {
          getLogger().warn(
            {
              channelId: conversation.channelId,
              code: slackErrorCode(err),
            },
            "slack.addressed_drain.failed",
          );
        },
      });
    return queue;
  }

  const addressedConversations = new WeakMap<
    ConversationQueue<AddressedPending>,
    AddressedConversation
  >();

  /**
   * UNIT_BOUNDARY_DESCRIPTION: the queue a message of this conversation joins.
   * A direct message outside a thread joins its sender's live queue, whose
   * Session was opened by an earlier message of the burst, so the queue
   * remembers the conversation it was made for: that one, not the message's
   * own, names the Session the message runs on.
   */
  function addressedQueue(
    conversation: AddressedConversation,
    slackUserId: string,
  ): ConversationQueue<AddressedPending> {
    const key = addressedQueueKey(conversation, slackUserId);
    return getOrCreateQueue(addressedQueues, key, () => {
      const queue = createAddressedQueue(key, conversation);
      addressedConversations.set(queue, conversation);
      return queue;
    });
  }

  function enqueueAddressed(
    conversation: AddressedConversation,
    slackUserId: string,
    msg: AddressedPending,
  ): Promise<void> {
    return addressedQueue(conversation, slackUserId).submit(msg);
  }

  const handleAppMention = (event: SlackMentionEvent) =>
    isDirectMessageId(event.channel)
      ? Promise.resolve()
      : handleInbound(event, { directMessage: false });

  const handleDirectMessage = (event: SlackMentionEvent) =>
    handleInbound(event, { directMessage: true });

  async function relaySharedTurn(args: {
    channel: string;
    threadTs: string;
    messages: AddressedMessage[];
    slackUserId: string;
    instanceName: string;
    owner: string;
    teamId: SlackWorkspace;
    images: FetchedImage[];
    files: FetchedFile[];
    droppedFiles?: string[];
    speakerLabel?: boolean;
    ambient: boolean;
    roster?: RosterEntry[];
    ambiguousName?: string | null;
    postOnlyName?: string | null;
    forwardedFrom?: string;
    whisper?: SlackTurnWhisper;
    siblingRefs?: () => TurnRef[];
    onSession?: (sessionId: string, promptId?: string) => void;
    steersSettled?: () => Promise<void>;
    held?: SupersedableTurn;
  }) {
    if (!gateway) return;

    for (const message of args.messages) {
      securityLog("info", "channel.authz", {
        category: "channel",
        actor: null,
        actorKind: "external",
        surface: "slack",
        agentId: args.instanceName,
        decision: "allow",
        detail: {
          basis: "place",
          slackUserId: message.slackUserId,
          ...senderDetail(message.sender),
          channelId: args.whisper?.origin ?? args.channel,
          ...(args.forwardedFrom
            ? { trigger: "forward", forwardedFrom: args.forwardedFrom }
            : {}),
          ...(args.whisper
            ? { trigger: "whisper", whisperChannelId: args.channel }
            : {}),
        },
      });
    }

    if (!(await isTermsAccepted(args.owner))) {
      await gateway.postEphemeral({
        channel: args.channel,
        user: args.slackUserId,
        teamId: args.teamId,
        text: `This agent can't reply yet — its owner must accept the Terms of Use at ${uiBaseUrl}.`,
      });
      return;
    }

    const held = await spendHold?.(args.instanceName, {
      kind: "mention",
      channel: "slack",
    });
    if (held) {
      const text = spendHoldUserCopy(
        held,
        `\`${await resolveAgentName(args.instanceName)}\``,
        brand.name,
        slackResetTime(new Date()),
      );
      if (args.slackUserId)
        await gateway.postEphemeral({
          channel: args.channel,
          user: args.slackUserId,
          teamId: args.teamId,
          text,
        });
      else
        await gateway.postMessage({
          channel: args.channel,
          teamId: args.teamId,
          threadTs: args.threadTs,
          text,
        });
      return;
    }

    await relayOwnerTurn({
      instanceName: args.instanceName,
      channel: args.channel,
      threadTs: args.threadTs,
      title: sessionTitleOf(args.messages[0]!.text),
      messages: args.messages.map((message) => {
        const text = message.edited
          ? editedMessageText(message.eventTs, message.text, "decline")
          : message.text;
        return {
          ...message,
          text:
            args.speakerLabel === false
              ? text
              : `${message.speaker ?? `<@${message.slackUserId}>`}: ${text}`,
        };
      }),
      actorSub: null,
      externalActorId: args.slackUserId,
      slackUserId: args.slackUserId,
      teamId: args.teamId,
      images: args.images,
      files: args.files,
      ...(args.droppedFiles ? { droppedFiles: args.droppedFiles } : {}),
      ambient: args.ambient,
      roster: args.roster,
      ambiguousName: args.ambiguousName,
      postOnlyName: args.postOnlyName,
      forwardedFrom: args.forwardedFrom,
      ...(args.whisper ? { whisper: args.whisper } : {}),
      ...(args.siblingRefs ? { siblingRefs: args.siblingRefs } : {}),
      ...(args.onSession ? { onSession: args.onSession } : {}),
      ...(args.steersSettled ? { steersSettled: args.steersSettled } : {}),
      ...(args.held ? { held: args.held } : {}),
    });
  }

  function relayAmbientTurn(
    args: Omit<Extract<SlackTurnArgs, { mode: "ambient" }>, "mode">,
  ) {
    return inBackgroundSpan(
      "channel.turn",
      { "platform.channel": "slack", "platform.channel.ambient": true },
      () => runSlackTurn({ mode: "ambient", ...args }),
    );
  }

  type PendingMessage = {
    text: string;
    eventTs: string;
    slackUserId: string;
    sender: SlackSender;
    speaker: string;
    images: FetchedImage[];
    files: FetchedFile[];
    release: () => void;
    ownedBy?: string;
    edited?: true;
    withheldNote?: string;
  };

  function batchFiles(batch: PendingMessage[]): {
    kept: FetchedFile[];
    dropped: FetchedFile[];
  } {
    const kept: FetchedFile[] = [];
    const dropped: FetchedFile[] = [];
    let bytes = 0;
    for (const f of batch.flatMap((m) => m.files)) {
      if (bytes + f.bytes.length > TOTAL_FILE_BYTES_CAP) {
        getLogger().warn(
          { file: f.name, bytes: f.bytes.length },
          "slack.file.over_batch_cap",
        );
        dropped.push(f);
        continue;
      }
      bytes += f.bytes.length;
      kept.push(f);
    }
    return { kept, dropped };
  }

  const HELD_BYTES_CAP = stagedFootprint(3 * TOTAL_FILE_BYTES_CAP);

  const heldBudget = createAttachmentBudget(HELD_BYTES_CAP);

  const ambientQueues = new Map<string, ConversationQueue<PendingMessage>>();

  function ambientQueueKey(channelId: string, threadTs: string | null): string {
    return threadTs === null
      ? `top:${channelId}`
      : `thread:${channelId}:${threadTs}`;
  }

  function createAmbientQueue(
    key: string,
    channelId: string,
    threadTs: string | null,
  ): ConversationQueue<PendingMessage> {
    return createConversationQueue<PendingMessage>({
      settleMs,
      runTurn: async (batch) => {
        if (batch.length === 0) return;
        const roster = await resolveRoster(channelId);
        const readers: RosterEntry[] = [];
        for (const entry of roster) {
          if (!entry.ambient) continue;
          if (!(await isTermsAccepted(entry.owner))) {
            getLogger().debug(
              { agentId: entry.instanceName, channelId },
              "slack.ambient_turn.skipped_terms",
            );
            continue;
          }
          const held = await spendHold?.(entry.instanceName, {
            kind: "ambient",
            channel: "slack",
          });
          if (held) {
            getLogger().debug(
              { agentId: entry.instanceName, channelId, reason: held },
              "slack.ambient_turn.skipped_spend",
            );
            continue;
          }
          readers.push(entry);
        }
        if (readers.length === 0) return;

        const inThread = threadTs !== null;
        const answeredAlready: AmbientPeerReply[] = [];
        const tagged = new Set<string>();
        let botUserId: string | null | undefined;
        for (const reader of orderAmbientReaders(readers)) {
          if (tagged.has(reader.instanceName)) {
            getLogger().debug(
              { agentId: reader.instanceName, channelId },
              "slack.ambient_turn.skipped_tagged",
            );
            continue;
          }
          const reached = batch.filter(
            (m) =>
              senderReaches(m.sender, reader) &&
              m.ownedBy !== reader.instanceName,
          );
          const isCarriedByThread = (m: PendingMessage) =>
            !inThread &&
            threadSupersede.isSuperseded(
              reader.instanceName,
              channelId,
              m.eventTs,
            );
          noteCarriedByThread(
            reader.instanceName,
            ambientThreadKey(channelId),
            reached.filter(isCarriedByThread).map((m) => m.eventTs),
          );
          const shown = reached.filter((m) => !isCarriedByThread(m));
          const last = shown.at(-1);
          if (!last) continue;
          const earlierTurn = inThread
            ? await waitForSupersededTurns(
                reader.instanceName,
                channelId,
                threadTs,
              )
            : "";
          const { kept, dropped } = batchFiles(shown);
          securityLog("info", "channel.authz", {
            category: "channel",
            actor: null,
            actorKind: "external",
            surface: "slack",
            agentId: reader.instanceName,
            decision: "allow",
            detail: {
              basis: "place",
              trigger: "ambient",
              slackUserId: last.slackUserId,
              ...senderDetail(last.sender),
              channelId,
            },
          });
          const held = inThread
            ? null
            : holdSupersedable(
                reader.instanceName,
                channelId,
                ambientThreadKey(channelId),
                () => shown.map((m) => m.eventTs),
              );
          const { posted, replyText, replies } = await relayAmbientTurn({
            ...(earlierTurn ? { earlierTurn } : {}),
            ...(held ? { held } : {}),
            teamId: reader.teamId,
            roster,
            readers,
            answeredAlready: [...answeredAlready],
            instanceName: reader.instanceName,
            channel: channelId,
            threadKey: inThread
              ? slackThreadKey(channelId, threadTs)
              : ambientThreadKey(channelId),
            ...(inThread ? { legacyThreadKey: threadTs } : {}),
            replyThreadTs: inThread ? threadTs : last.eventTs,
            eventTs: last.eventTs,
            hasThread: inThread,
            title: sessionTitleOf(shown[0]!.text),
            messages: shown.map(
              ({ text, speaker, eventTs, slackUserId, edited }) => ({
                text: `${speaker}: ${
                  edited ? editedMessageText(eventTs, text, "decline") : text
                }`,
                eventTs,
                slackUserId,
              }),
            ),
            images: shown.flatMap((m) => m.images),
            files: kept,
            droppedFiles: dropped.map((f) => f.name),
            externalActorId: last.slackUserId,
          }).finally(() => held?.end());
          if (posted)
            answeredAlready.push({ name: reader.name, text: replyText });
          botUserId ??= await gateway
            ?.getBotUserId(reader.teamId)
            .catch(() => null);
          for (const said of replies) {
            const peer = peerTaggedBy(
              said,
              reader.instanceName,
              roster,
              botUserId ?? null,
            );
            if (peer) tagged.add(peer.instanceName);
          }
        }
      },
      steer: async () => "refused",
      onTurnSettled: (batch) => {
        for (const msg of batch) msg.release();
      },
      onEmpty: () => {
        ambientQueues.delete(key);
      },
      onError: (err) => {
        getLogger().warn(
          { channelId, code: slackErrorCode(err) },
          "slack.ambient_drain.failed",
        );
      },
    });
  }

  function enqueueAmbient(
    channelId: string,
    threadTs: string | null,
    msg: PendingMessage,
  ) {
    const key = ambientQueueKey(channelId, threadTs);
    void getOrCreateQueue(ambientQueues, key, () =>
      createAmbientQueue(key, channelId, threadTs),
    ).submit(msg);
  }

  async function noteSlackUse(
    user: string,
    opts: { tagged: boolean },
  ): Promise<void> {
    if (!opts.tagged && isLive(recordedSlackUsers, user)) return;
    noteExpiring(recordedSlackUsers, user);
    await untaggedReplyNotes.used(user, opts).catch((err: unknown) => {
      getLogger().warn(
        { code: slackErrorCode(err) },
        "slack.untagged_note.record_failed",
      );
    });
  }

  function waitQuietMinute(): Promise<boolean> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        untaggedNoteWaits.delete(timer);
        resolve(true);
      }, untaggedNoteQuietMs);
      untaggedNoteWaits.set(timer, resolve);
    });
  }

  async function threadStayedQuiet(
    event: SlackChannelMessageEvent,
    user: string,
    threadTs: string,
  ): Promise<boolean> {
    if (!gateway) return false;
    const later = await gateway
      .getThreadReplies({
        channel: event.channel,
        threadTs,
        oldest: event.ts,
        inclusive: false,
        limit: THREAD_LOOKBACK,
        teamId: event.teamId,
      })
      .catch(() => null);
    return (
      later !== null &&
      !later.messages.some(
        (message) => message.ts !== threadTs && message.user !== user,
      )
    );
  }

  async function noticeUntaggedReply(
    event: SlackChannelMessageEvent,
    user: string,
    threadTs: string,
    bindings: SlackBindingInfo[],
  ): Promise<void> {
    const inThread = bindings.find((binding) =>
      isAgentThread(binding.instanceName, event.channel, threadTs),
    );
    if (!inThread) return;
    const due = await untaggedReplyNotes.due(user).catch(() => false);
    if (!due) return;
    if (!(await waitQuietMinute())) return;
    if (!(await threadStayedQuiet(event, user, threadTs))) return;
    if (!(await untaggedReplyNotes.claim(user).catch(() => false))) return;
    const name = await resolveAgentName(inThread.instanceName);
    const botUserId = await gateway
      ?.getBotUserId(event.teamId)
      .catch(() => null);
    const tag = botUserId ? `<@${botUserId}>` : `@${brand.name}`;
    const named =
      bindings.length > 1 && !inThread.isDefault ? " followed by its name" : "";
    await ephemeral(
      event.channel,
      user,
      threadTs,
      `${name} won't see this reply unless you tag ${tag}${named}. Only you can see this note.`,
      event.teamId,
    );
  }

  async function handleChannelMessage(
    signedEvent: SlackChannelMessageEvent,
    rerouted = false,
  ) {
    if (!gateway) return;
    const event = await withoutAgentSignature(gateway, signedEvent);
    const sender = event.sender;
    const slackUserId = sender.kind === "person" ? sender.user : "";

    if (sender.kind === "agent" && sender.ambientRound) {
      getLogger().debug(
        { agentId: sender.agentId, channelId: event.channel },
        "slack.ambient.round_reply_skipped",
      );
      return;
    }
    const owned = rerouted
      ? { owner: null }
      : await routeOwnedThreadMessage(event, () =>
          handleChannelMessage(signedEvent, true),
        );
    if (owned.owner !== null && owned.dropped) return;
    if (await isIgnoredApp(sender, event.channel)) return;

    const bindings = (
      await channelRegistry.resolveSlackBindings(event.channel)
    ).filter((binding) => binding.instanceName !== owned.owner);
    const reached = bindings.some(
      (binding) => binding.ambient && senderReaches(sender, binding),
    );
    if (!reached) {
      if (sender.kind === "person" && event.threadTs && owned.owner === null)
        void noticeUntaggedReply(
          event,
          sender.user,
          event.threadTs,
          bindings,
        ).catch((err: unknown) => {
          getLogger().warn(
            { channelId: event.channel, code: slackErrorCode(err) },
            "slack.untagged_note.failed",
          );
        });
      return;
    }
    const rateChecked = rerouted || (owned.owner !== null && owned.rateChecked);
    if (!rateChecked && !(await admitBotPost(sender, event))) return;
    if (sender.kind === "person" && !rerouted)
      void noteSlackUse(sender.user, { tagged: false });

    const arrival = { text: event.text };
    const arrivalKey = messageKey(event.channel, event.ts);
    readAlongArrivals.set(arrivalKey, arrival);
    const fetched = await (async () => {
      try {
        return {
          ...(await fetchSlackAttachments(
            gateway,
            event.files,
            slackUserId,
            heldBudget,
            event.teamId,
          )),
          speaker: await speakerOf(sender),
        };
      } finally {
        if (readAlongArrivals.get(arrivalKey) === arrival)
          readAlongArrivals.delete(arrivalKey);
      }
    })();
    const { images, files, later, failures, release, speaker } = fetched;
    const withheldNote =
      renderWithheldNote(failures) + renderLargeFilesNote(later);
    const ownedBy = owned.owner ?? undefined;

    enqueueAmbient(event.channel, event.threadTs ?? null, {
      text: arrival.text + withheldNote,
      ...(withheldNote ? { withheldNote } : {}),
      eventTs: event.ts,
      slackUserId,
      sender,
      speaker,
      images,
      files,
      release,
      ...(ownedBy !== undefined && { ownedBy }),
    });
    readAlongMessages.set(arrivalKey, {
      text: arrival.text,
      ...(ownedBy !== undefined && { ownedBy }),
    });
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: a person's edit to a message in a thread one
   * of an Agent's Sessions started starts a turn on that Session, as the
   * message itself did. The thread's record is kept in the database, so this
   * road still works after a restart, when nothing remembers the message.
   */
  async function submitOwnedEdit(
    event: SlackMessageEditedEvent,
    revision: PendingMessage,
  ): Promise<void> {
    const { threadTs } = event;
    if (!threadTs) return;
    const owned = await ownedThreads
      .find(event.channel, threadTs)
      .catch(() => null);
    if (!owned) return;
    const connected = await channelRegistry
      .resolveSlackChannelsByInstance(owned.agentId)
      .catch(() => []);
    if (!ownedConversationHeld(connected, event.channel)) return;
    if (
      isDirectConversation(event.channel) &&
      (await bridgeClosed(owned.agentId, owned.teamId, event.channel))
    )
      return;
    const { agentId, sessionId } = owned;
    securityLog("info", "channel.authz", {
      category: "channel",
      actor: null,
      actorKind: "external",
      surface: "slack",
      agentId,
      decision: "allow",
      detail: {
        basis: "place",
        trigger: "owned-thread-edit",
        slackUserId: revision.slackUserId,
        channelId: event.channel,
      },
    });
    const key = ownedQueueKey(agentId, sessionId);
    await getOrCreateQueue(ownedQueues, key, () =>
      createOwnedQueue(key, agentId, sessionId),
    ).submit({
      ...revision,
      channelId: event.channel,
      threadTs,
      teamId: owned.teamId,
      reroute: async () => {},
    });
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: a person's edit follows the addressed message
   * it edits to the Agent that was sent it. The binding is read again, since
   * the edit can come long after the message and the conversation may have
   * been disconnected meanwhile. A direct message outside a thread shares one
   * queue per sender, so the edit joins that queue only while it is still the
   * one that took the message; otherwise, and in a thread or a channel, the
   * edit goes into the queue of the conversation the message ran in, where it
   * joins the running turn or starts one on that Session.
   */
  async function submitAddressedEdit(
    event: SlackMessageEditedEvent,
    revision: PendingMessage,
    reception: AddressedReception,
  ): Promise<void> {
    const { conversation, slackUserId } = reception;
    const roster = await resolveRoster(event.channel);
    const binding = roster.find(
      (entry) => entry.instanceName === conversation.instanceName,
    );
    if (!binding) return;
    if (await bridgeClosed(binding.instanceName, binding.teamId, event.channel))
      return;
    const turn: AddressedTurnContext = {
      owner: binding.owner,
      teamId: binding.teamId,
      ambient: binding.ambient,
      roster,
      ambiguousName: null,
    };
    const live = addressedQueues.get(
      addressedQueueKey(conversation, slackUserId),
    );
    if (!conversation.oneThread && live && live === reception.queue) {
      await live.submit({ ...revision, inThread: reception.inThread, turn });
      return;
    }
    await enqueueAddressed({ ...conversation, oneThread: true }, slackUserId, {
      ...revision,
      inThread: true,
      turn,
    });
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: whether anything in a conversation could be
   * owed an edit: an Agent connected to it, or a Session that owns the
   * thread. An edit anywhere else is dropped before anything is looked up or
   * kept for it.
   */
  async function followsEdits(
    channel: string,
    threadTs: string | null,
  ): Promise<boolean> {
    if ((await resolveRoster(channel)).length > 0) return true;
    if (threadTs === null) return false;
    return (
      (await ownedThreads.find(channel, threadTs).catch(() => null)) !== null
    );
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: what an edit to a Slack message does. Wherever
   * the message still waits — being fetched, or in a queue — the edit only
   * replaces its text, whoever made it, so the Agent reads the message once,
   * as it reads now. Past that, only a person's edit can start a turn: for a
   * message an Agent was sent — a mention, a direct message, or a message in
   * a thread one of its Sessions started — it follows the message to that
   * Agent, and for a message Agents read along it starts an ambient round,
   * as a new read-along message would, marked as an edit. An edit that first
   * tags the bot is instead a mention sent at that moment, for every Agent
   * not sent the message before. Every edit is kept as well, for the next
   * turn of each Session that holds the earlier text, so an Agent that
   * updates its own post often cannot make others answer each update.
   */
  async function handleMessageEdited(signedEvent: SlackMessageEditedEvent) {
    if (!gateway) return;
    const event = await withoutAgentSignature(gateway, signedEvent);
    const { sender, channel, ts } = event;
    const threadTs = event.threadTs ?? null;
    const held = () => receptions.get(messageKey(channel, ts)) ?? [];
    if (held().length === 0 && !(await followsEdits(channel, threadTs))) return;
    if (await isIgnoredApp(sender, channel)) return;

    const retext = <T extends PendingMessage>(queued: T): T | null =>
      queued.eventTs === ts
        ? { ...queued, text: event.text + (queued.withheldNote ?? "") }
        : null;
    const readAlong = readAlongArrivals.get(messageKey(channel, ts));
    if (readAlong) readAlong.text = event.text;
    const readAlongWaits =
      readAlong !== undefined ||
      (ambientQueues.get(ambientQueueKey(channel, threadTs))?.replace(retext) ??
        false);
    const readAlongRead = readAlongMessages.get(messageKey(channel, ts));
    const readAlongBehind =
      readAlongRead !== undefined && readAlongRead.text !== event.text;
    if (readAlongRead) readAlongRead.text = event.text;
    messageEdits.note(channel, {
      ts,
      threadTs,
      authorAgentId: sender.kind === "agent" ? sender.agentId : null,
      text: event.text,
      message: {
        ...event.message,
        text: event.text,
        edited: true,
        blocks: undefined,
        metadata: undefined,
      },
    });

    const person = sender.kind === "person" ? sender.user : null;
    if (person !== null && event.mentionAdded && !isDirectMessageId(channel))
      await handleAppMention({
        user: person,
        sender,
        channel,
        ts,
        ...(event.threadTs ? { threadTs: event.threadTs } : {}),
        text: event.text,
        ...(event.files ? { files: event.files } : {}),
        teamId: event.teamId,
        ...(event.channelType ? { channelType: event.channelType } : {}),
      });

    const behind = held().filter((reception) => reception.text !== event.text);
    for (const reception of behind) reception.text = event.text;
    const delivered = behind.filter(
      (reception) =>
        reception.queue !== null &&
        !match(reception)
          .with({ road: "addressed" }, (r) => r.queue?.replace(retext))
          .with({ road: "owned" }, (r) =>
            r.queue?.replace((queued) =>
              queued.channelId === channel ? retext(queued) : null,
            ),
          )
          .exhaustive(),
    );
    if (person === null) return;

    const revision: PendingMessage = {
      text: event.text,
      eventTs: ts,
      slackUserId: person,
      sender,
      speaker: await speakerOf(sender),
      images: [],
      files: [],
      release: () => {},
      edited: true,
    };
    const ownedKnown = held().some((reception) => reception.road === "owned");
    if (readAlongBehind && !readAlongWaits && !event.mentionAdded)
      enqueueAmbient(channel, threadTs, {
        ...revision,
        ...(readAlongRead.ownedBy !== undefined && {
          ownedBy: readAlongRead.ownedBy,
        }),
      });
    await Promise.all([
      ...delivered.map((reception) =>
        match(reception)
          .with({ road: "addressed" }, (r) =>
            submitAddressedEdit(event, revision, r),
          )
          .with({ road: "owned" }, () => submitOwnedEdit(event, revision))
          .exhaustive(),
      ),
      ...(ownedKnown ? [] : [submitOwnedEdit(event, revision)]),
    ]);
  }

  let serving = false;
  let gatewayFailed = false;
  let gatewayStarting: Promise<SlackGateway | null> | null = null;

  async function ensureGateway(): Promise<SlackGateway | null> {
    if (gateway) return gateway;
    if (!serving || gatewayFailed) return null;
    gatewayStarting ??= startGateway();
    return gatewayStarting;
  }

  async function startGateway(): Promise<SlackGateway | null> {
    try {
      const gw = createGateway();
      const connected = await gw.start({
        onMention: handleAppMention,
        onCommand: handleCommand,
        onMessage: handleChannelMessage,
        onDirectMessage: handleDirectMessage,
        onMessageEdited: handleMessageEdited,
        onBotJoinedChannel: handleBotJoinedChannel,
        onViewSubmission: handleViewSubmission,
        onMessageAction: handleMessageAction,
        onHomeOpened: (event) =>
          paintHome(event.teamId, event.userId, event.channel),
        onHomeAction: handleHomeAction,
        onSessionStopped: handleSessionStopped,
      });
      if (!connected) {
        gatewayFailed = true;
        process.stderr.write("[slack] Slack bot not connected\n");
        return null;
      }
      if (!serving) {
        await gw.stop().catch(() => {});
        return null;
      }

      gateway = gw;
      process.stderr.write("Slack bot started (single app)\n");
      void ownerRequestCards
        ?.leaderStarted()
        .catch((err: unknown) =>
          getLogger().warn(
            { code: slackErrorCode(err) },
            "owner_request.leader_lines_failed",
          ),
        );
      for (const teamId of await listWorkspaces().catch(() => [])) {
        await reportMissingPermissions(gw, teamId);
      }
      return gateway;
    } finally {
      gatewayStarting = null;
    }
  }

  // UNIT_BOUNDARY_DESCRIPTION: the threads of an agent that hold an addressed Slack turn now, for the owner's turn card and the lines. A thread's turn key comes from its first ref in flight, whatever its state: "Don't wait" makes the turn's refs not addressed but leaves them in flight, so a message written after the press does not change the key, and the thread keeps its one line.
  function addressedTurnsOf(agentId: string): AddressedTurnThread[] {
    const firstRef = new Map<string, TurnRef>();
    const byThread = new Map<string, AddressedTurnThread>();
    for (const ref of inFlightTurns.get(agentId) ?? []) {
      const key = `${ref.channel} ${ref.threadTs}`;
      if (!firstRef.has(key)) firstRef.set(key, ref);
      if (ref.addressed !== true) continue;
      const known = byThread.get(key);
      if (known) {
        if (ref.slackUserId && !known.askers.includes(ref.slackUserId))
          known.askers.push(ref.slackUserId);
        continue;
      }
      byThread.set(key, {
        turnKey: `${key} ${firstRef.get(key)!.eventTs}`,
        channelId: ref.channel,
        threadTs: ref.threadTs,
        teamId: ref.teamId,
        startedBy: ref.slackUserId ?? null,
        askers: ref.slackUserId ? [ref.slackUserId] : [],
      });
    }
    return [...byThread.values()];
  }

  const ownerRequestCards = deps.ownerRequests
    ? createSlackOwnerRequests({
        ports: deps.ownerRequests,
        gateway: ensureGateway,
        slackLinksOf: async (ownerSub) =>
          (await identityLinks.externalLinksOf("slack", ownerSub)).filter(
            (link) => link.source === "oauth",
          ),
        workspaces: listWorkspaces,
        hasScope,
        reachOf: (agentId) =>
          deps.ownerRequestReach
            ? deps.ownerRequestReach(agentId)
            : Promise.resolve("off" as const),
        optIn: deps.ownerRequestsOptIn ?? OWNER_REQUESTS_OFF,
        agentName: resolveAgentName,
        ownerName: async (agentId, teamId) =>
          (await resolveChannelOwner(agentId, teamId).catch(() => null))
            ?.name ?? null,
        addressedTurns: addressedTurnsOf,
        ownerSentBy: async (slackUserId, ownerSub) =>
          (await identityLinks.resolve("slack", slackUserId)) === ownerSub,
        clickerOf: async (slackUserId) => {
          const link = await identityLinks.resolveLink("slack", slackUserId);
          return link
            ? { sub: link.keycloakSub, signedIn: link.source === "oauth" }
            : null;
        },
        ephemeral: (channel, user, threadTs, text, teamId) =>
          ephemeral(channel, user, threadTs, text, teamId),
        userName: ownerDisplayName,
        holdWindowMs: deps.ownerRequestHoldMs ?? 30 * 60 * 1000,
        ownerActive: deps.ownerActive ?? (async () => false),
        networkSettingsUrl: (agentId) =>
          agentPageUrl(uiBaseUrl, agentId, "network"),
        appUrl: `${uiBaseUrl}/`,
        commandName: brandShort,
      })
    : null;

  const worker: SlackWorker = {
    async welcomeDm(instanceName, teamId, dmChannelId) {
      const owner = await getInstanceOwner(instanceName).catch(() => null);
      const [assistantName, ownerName] = await Promise.all([
        resolveAgentName(instanceName),
        owner ? ownerDisplayName(owner).catch(() => null) : null,
      ]);
      const greeting = assistantDmGreeting({
        firstName: ownerName?.split(" ")[0] ?? null,
        assistantName,
        brandName: brand.name,
      });
      const checked = checkChannelBlocks(greeting.blocks, {
        agentId: instanceName,
      });
      if ("issues" in checked) throw new Error(checked.issues.join("; "));
      const posted = await worker.postMessage(instanceName, greeting.text, {
        conversationId: dmChannelId,
        card: { text: greeting.text, blocks: checked.blocks },
      });
      if ("error" in posted)
        getLogger().warn(
          { agentId: instanceName, dmChannelId },
          "slack.welcome.greeting_failed",
        );
      const key = pendingDmKey(teamId, dmChannelId);
      const oldest = Date.now() - PENDING_DM_TTL_MS;
      const waiting = (
        (await onePerDm(key, () => pendingDmMessages.consume(key))) ?? []
      ).filter((event) => Number(event.ts) * 1000 >= oldest);
      /* UNIT_BOUNDARY_DESCRIPTION: the answers run as ordinary turns, which
       * nobody waiting on the welcome should wait for. */
      void (async () => {
        for (const event of waiting)
          await handleInbound(
            event,
            { directMessage: true, click: { instanceName } },
            true,
          );
      })().catch((err: unknown) =>
        getLogger().warn(
          { agentId: instanceName, dmChannelId, code: slackErrorCode(err) },
          "slack.welcome.replay_failed",
        ),
      );
    },

    async placeOwnerRequest(approvalId) {
      return ownerRequestCards
        ? ownerRequestCards.place(approvalId)
        : { placed: 0 };
    },

    async ownerRequestWaitChanged(approvalId) {
      await ownerRequestCards?.waitChanged(approvalId);
    },

    async settleOwnerRequest(approvalId) {
      await ownerRequestCards?.settle(approvalId);
    },

    async ownerRequestSweep() {
      void ownerRequestCards
        ?.sweep()
        .catch((err: unknown) =>
          getLogger().warn(
            { code: slackErrorCode(err) },
            "owner_request.sweep_failed",
          ),
        );
    },

    async ownerRequestAgentDeleted(agentId) {
      await ownerRequestCards?.agentDeleted(agentId);
    },

    type: ChannelType.Slack,

    async connect() {
      serving = true;
      gatewayFailed = false;
      if (!(await ensureGateway()))
        throw new Error("Slack gateway failed to connect");
    },

    agentChanged(instanceName: string | null) {
      if (instanceName === null) {
        anyAgentChangedAt = Date.now();
        agentNameCache = newAgentNameCache();
        return;
      }
      agentChangedAt.set(instanceName, Date.now());
      agentNameCache.delete(instanceName);
    },

    async notifyClosedBind(instanceName: string, slackChannelId: string) {
      const closed =
        (await dmBridges?.closedFor(instanceName, slackChannelId)) ?? [];
      const record = closed[0];
      const gw = await ensureGateway();
      if (!record || !gw) return;
      const info = await gw
        .getConversationInfo(record.dmChannelId, record.teamId)
        .catch(() => null);
      const user = info?.kind === "found" ? info.directMessageUser : null;
      if (!user) return;
      /* UNIT_BOUNDARY_DESCRIPTION: the platform speaking, not the Agent — the
       * one message a released DM may still receive, because it is how the
       * person who just ran the ordinary bind learns that it stays closed. */
      await gw
        .postEphemeral({
          channel: record.dmChannelId,
          user,
          teamId: record.teamId,
          text:
            "This DM is connected to the agent, but its DM Bridge release has not been undone, " +
            "so the agent still does not read or answer here. Its owner can pair it again from the platform.",
        })
        .catch((err: unknown) => {
          getLogger().warn(
            { agentId: instanceName, code: slackErrorCode(err) },
            "slack.bind.closed_notice_failed",
          );
        });
    },

    async start(instanceName: string) {
      serving = true;
      const started = await ensureGateway();
      if (!started) {
        process.stderr.write(
          `Slack: skipping ${instanceName} — bot not connected\n`,
        );
        return;
      }
      process.stderr.write(`Slack: registered ${instanceName}\n`);
    },

    async stop(instanceName: string) {
      process.stderr.write(`Slack: unregistered ${instanceName}\n`);
    },

    async stopAll() {
      serving = false;
      for (const [timer, resolve] of untaggedNoteWaits) {
        clearTimeout(timer);
        resolve(false);
      }
      untaggedNoteWaits.clear();
      await turnRecovery.stop();
      if (gatewayStarting) await gatewayStarting.catch(() => null);
      const gw = gateway;
      gatewayFailed = false;
      if (gw) await gw.stop();
      gateway = null;
    },

    async conversationStanding(
      slackChannelId: string,
      teamId: SlackWorkspace,
    ): Promise<SlackConversationStanding> {
      const gw = await ensureGateway();
      if (!gw) throw new Error("slack gateway is not connected here");
      const lookup = await gw.getConversationInfo(slackChannelId, teamId);
      return match(lookup)
        .with({ kind: "found" }, (info) =>
          info.isMember ? ("member" as const) : ("known" as const),
        )
        .with(
          { kind: "not-found" },
          { kind: "no-credential" },
          () => "unknown" as const,
        )
        .exhaustive();
    },

    async channelChoices(keycloakSub: string): Promise<SlackChannelChoices> {
      const links = await identityLinks.externalLinksOf("slack", keycloakSub);
      if (links.length === 0) return { linked: false };
      const gw = await ensureGateway();
      if (!gw) throw new Error("slack gateway is not connected here");
      const userIds = [...new Set(links.map((l) => l.externalUserId))];
      const reach = await Promise.all(
        (await linkedWorkspaces(links)).map(
          async (teamId): Promise<SlackWorkspaceReach> => {
            const [botChannels, ...shared] = await Promise.all([
              gw.listBotChannels(teamId),
              ...userIds.map((userId) => gw.listSharedChannels(userId, teamId)),
            ]);
            return {
              teamId,
              botChannels,
              sharedChannelIds: new Set(shared.flat()),
            };
          },
        ),
      );
      return { linked: true, channels: pickableSlackChannels(reach) };
    },

    async channelMembership(
      keycloakSub: string,
      slackChannelId: string,
      teamId: SlackWorkspace,
    ): Promise<SlackChannelMembership> {
      const links = await identityLinks.externalLinksOf("slack", keycloakSub);
      if (links.length === 0) return { kind: "unlinked" };
      const gw = await ensureGateway();
      if (!gw) throw new Error("slack gateway is not connected here");
      const userIds = [...new Set(links.map((l) => l.externalUserId))];
      if (isDirectMessageId(slackChannelId)) {
        const lookup = await gw.getConversationInfo(slackChannelId, teamId);
        return lookup.kind === "found" &&
          lookup.directMessageUser !== null &&
          userIds.includes(lookup.directMessageUser)
          ? { kind: "member", slackUserId: lookup.directMessageUser }
          : { kind: "not-member" };
      }
      const workspaces = [
        ...new Set([teamId, ...(await linkedWorkspaces(links))]),
      ];
      for (const workspace of workspaces) {
        for (const userId of userIds) {
          const shared = await gw.listSharedChannels(userId, workspace);
          if (shared.includes(slackChannelId))
            return { kind: "member", slackUserId: userId };
        }
      }
      return { kind: "not-member" };
    },

    async emailUserByEmail(email, teamId) {
      const gw = await ensureGateway();
      if (!gw) throw new Error("slack gateway is not connected here");
      return gw.lookupUserByEmail(email, teamId);
    },

    async openDirectMessageWith(slackUserId, teamId) {
      const gw = await ensureGateway();
      if (!gw) throw new Error("slack gateway is not connected here");
      const channelId = await gw.openDirectMessage(slackUserId, teamId);
      const info = await gw.getConversationInfo(channelId, teamId);
      return info.kind === "found" ? { ...info, channelId } : info;
    },

    async conversationInfoOf(channelId, teamId) {
      const gw = await ensureGateway();
      if (!gw) return { kind: "no-credential" };
      return gw.getConversationInfo(channelId, teamId);
    },

    async grantedScopesOf(teamId) {
      const gw = await ensureGateway();
      if (!gw) return null;
      const scopes = await grantedScopes(gw, teamId);
      return scopes ? [...scopes] : null;
    },

    async listConversations(instanceName: string) {
      const bound =
        await channelRegistry.resolveSlackChannelsByInstance(instanceName);
      if (bound.length === 0) return [];

      let botChannels: SlackChannelInfo[] = [];
      const gw = await ensureGateway();
      if (gw) {
        const workspaces = [...new Set(bound.map((c) => c.teamId))];
        for (const teamId of workspaces) {
          try {
            botChannels.push(...(await gw.listBotChannels(teamId)));
          } catch (err) {
            const code = slackErrorCode(err);
            process.stderr.write(
              `[slack] listBotChannels failed${code ? ` (${code})` : ""}\n`,
            );
          }
        }
      }
      return bound.map(({ id, postOnly }) => {
        const info = botChannels.find((c) => c.id === id);
        const title = info
          ? `#${info.name}`
          : isDirectMessageId(id)
            ? "Direct message"
            : id;
        return {
          id,
          title: postOnly ? `${title} (post-only: post and edit_post)` : title,
        };
      });
    },

    async postMessage(
      instanceName: string,
      text: string,
      options?: PostMessageOptions,
    ) {
      const boundChannelIds =
        await channelRegistry.resolveSlackChannelsByInstance(instanceName);
      const unbound = boundChannelIds.length === 0 && !options?.approvedOutside;
      if (
        unbound &&
        !(options?.byAgent && (await restrictedAgent(instanceName)))
      ) {
        return { error: "no channel connected" };
      }

      const gw = await ensureGateway();
      if (!gw) {
        return { error: "slack bot not running" };
      }

      const { conversationId, attachment, card } = options ?? {};
      if (!text && !card && !attachment) {
        return {
          error: "nothing to send — pass text, blocks or an attachment",
        };
      }
      if (unbound)
        return unboundRestrictedPost(
          gw,
          instanceName,
          text,
          conversationId,
          !card && !attachment,
        );
      const restricted = await restrictedAgent(instanceName);
      if (restricted && card && options?.byAgent)
        return { error: RESTRICTED_BLOCKS_ERROR };
      const { unfurlLinks, unfurlMedia } = restricted
        ? RESTRICTED_UNFURL
        : (options ?? {});
      const approved = options?.approvedOutside;
      const target = approved
        ? await approvedOutsideTarget(gw, approved)
        : await resolveOutboundTarget(
            gw,
            boundChannelIds,
            conversationId,
            turnWorkspace(instanceName),
            { refuseDirectMessage: directReach(gw, instanceName) },
            (teamId, id) => bridgeClosed(instanceName, teamId, id),
          );
      if ("error" in target) {
        const { unbound } = target as RefusedTarget;
        if (!unbound || !options?.byAgent) return { error: target.error };
        if (restricted && (await isGroupDirectMessageTarget(gw, unbound)))
          return { error: RESTRICTED_GROUP_DM_ERROR };
        if (restricted && (card || attachment))
          return { error: RESTRICTED_PLAIN_TEXT_ERROR };
        return (
          sentElsewhere(instanceName, text, unbound.id) ??
          outsidePostRequest(gw, { error: target.error, unbound }, restricted)
        );
      }
      const byAgent = options?.byAgent === true;
      if (byAgent && !approved) {
        const elsewhere = sentElsewhere(instanceName, text, target.id);
        if (elsewhere) return elsewhere;
        if (restricted && (await restrictedOutside(gw, instanceName, target))) {
          if (await isGroupDirectMessageTarget(gw, target))
            return { error: RESTRICTED_GROUP_DM_ERROR };
          if (card || attachment) return { error: RESTRICTED_PLAIN_TEXT_ERROR };
          return outsidePostRequest(
            gw,
            { error: RESTRICTED_POST_HELD, unbound: target },
            true,
          );
        }
      }
      const approvedLine = approved
        ? boundChannelIds.some((c) => c.id === approved.conversationId)
          ? APPROVED_BOUND_LINE
          : APPROVED_OUTSIDE_LINE
        : null;
      const linked = await linkForTarget(gw, instanceName, target, {
        text: approvedLine
          ? `${text}\n\n${restricted ? approvedLine : `_${approvedLine}_`}`
          : text,
        ...(card ? { card } : {}),
      });
      if ("error" in linked) return linked;

      const [base, { persona, sign, emoji }] = await Promise.all([
        agentFooter(instanceName),
        agentPersona(gw, instanceName, target),
      ]);
      const footer = { ...base, emoji };
      const contextBlock = agentContextBlock(footer);
      const engaged = findTurnRef(
        instanceName,
        (ref) => ref.channel === target.id,
      );

      const post = agentPost(
        linked.text,
        linked.card,
        footer,
        sign,
        restricted,
      );
      const refused = postRefusal(post);
      if (refused) return refused;

      try {
        let attachmentError: string | null = null;
        let ts: string | undefined;
        if (linked.text || linked.card) {
          ({ uploadError: attachmentError, ts } = await postWithAttachment(
            gw,
            target,
            attachment,
            undefined,
            persona,
            (fileIds) =>
              sendAgentPost(target.id, post, (blocks) =>
                gw.postMessage({
                  channel: target.id,
                  teamId: target.teamId,
                  text: post.text,
                  ...persona,
                  blocks,
                  metadata: agentPostMetadata(
                    fileIds,
                    options?.byAgent === true,
                  ),
                  ...(unfurlLinks !== undefined ? { unfurlLinks } : {}),
                  ...(unfurlMedia !== undefined ? { unfurlMedia } : {}),
                }),
              ),
            unfurlLinks === false || unfurlMedia === false
              ? null
              : fileShareOf(
                  post,
                  sign(linked.text, "**"),
                  contextBlock,
                  options?.byAgent === true,
                ),
          ));
        } else if (attachment) {
          const shared = await shareStagedFile(
            gw,
            target,
            attachment,
            undefined,
            persona,
            {
              blocks: [contextBlock],
              text: restricted
                ? restrictedFileLabel(attachment.filename)
                : attachment.filename,
              byAgent: options?.byAgent === true,
            },
          );
          if ("error" in shared) return shared;
          ts = shared.ts;
        }
        noteEngaged(engaged, {
          messaged: true,
          ...(post.replyText ? { replyText: post.replyText } : {}),
          ...(ts !== undefined ? { replyTs: ts } : {}),
        });
        if (byAgent || approved) undeliveredPosts.delivered(instanceName, text);
        return {
          ok: true as const,
          conversationId: target.id,
          ...(ts !== undefined ? { ts } : {}),
          ...(attachmentError ? { attachmentError } : {}),
        };
      } catch (err) {
        const failure = sendFailure(err);
        if (byAgent && failure.refused)
          undeliveredPosts.note(instanceName, text, target.id);
        return failure;
      }
    },

    async handOffTurn(
      instanceName: string,
      threadTs: string,
      targetName: string,
      note?: string,
    ) {
      if (!gateway) return { error: "Slack is not connected." };
      const inThread = (candidate: TurnRef) => candidate.threadTs === threadTs;
      const inFlight = [...(inFlightTurns.get(instanceName) ?? [])].filter(
        inThread,
      );
      const refs = inFlight.length
        ? inFlight
        : lingeringFor(instanceName).filter(inThread);
      if (refs.length === 0)
        return {
          error:
            `No turn of yours is answering thread "${threadTs}", so there is ` +
            "nothing there to hand off. Pass the threadTs shown in this " +
            "turn's instructions.",
        };
      if (refs.some((ref) => ref.whisper))
        return {
          error:
            "This was whispered to you privately, and handing it on would " +
            "put it in front of another agent's conversation. Answer it " +
            "yourself, or say why you can't.",
        };
      if (refs.some((ref) => ref.forwarded))
        return {
          error:
            "This message was already handed to you by another agent, so it " +
            "cannot be handed on again. Answer it, or say why you can't.",
        };
      if (refs.some((ref) => ref.handedOff))
        return {
          error:
            "You already handed this message to another agent — it cannot be " +
            "handed on twice.",
        };
      const handed = refs.filter((ref): ref is TurnRef & { text: string } =>
        Boolean(ref.text),
      );
      if (handed.length === 0)
        return {
          error:
            "This turn carries no message text to hand over. Answer it " +
            "yourself, or reply explaining who should.",
        };
      const ref = handed.at(-1)!;

      const roster = await resolveRoster(ref.channel);
      const { matches } = matchRosterName(roster, targetName);
      const connected = roster.map((entry) => entry.name).join(", ");
      if (matches.length === 0)
        return {
          error:
            `No agent called "${targetName}" is connected to this ` +
            `conversation. Connected here: ${connected || "none"}.`,
        };
      if (matches.length > 1)
        return {
          error:
            `More than one agent connected here is called "${targetName}", ` +
            "so I cannot tell which you mean.",
        };
      const target = matches[0]!;
      if (target.instanceName === instanceName)
        return {
          error: "That is you. Hand off to a different agent, or answer it.",
        };
      /* UNIT_BOUNDARY_DESCRIPTION: a handed-off turn carries the message and
       * the thread to the other agent, so a Restricted Agent hands only to an
       * Agent bound by the same mark; any other could answer in places, and
       * on models, the mark keeps it from. */
      if (
        (await restrictedAgent(instanceName)) &&
        !(await restrictedAgent(target.instanceName))
      )
        return {
          error:
            `"${target.name}" is not a restricted agent, and you are: you may ` +
            "hand a message only to another restricted agent. Answer it " +
            "yourself, or say you can't.",
        };
      if (!(await isTermsAccepted(target.owner)))
        return {
          error:
            `"${target.name}" cannot take turns yet — whoever connected it ` +
            "must accept the Terms of Use first. Answer it yourself, or say " +
            "you can't.",
        };
      const held = await spendHold?.(target.instanceName, {
        kind: "mention",
        channel: "slack",
      });
      if (held)
        return {
          error:
            `"${target.name}" reached ` +
            (held === "limit"
              ? "its spend limit"
              : "its owner's spend ceiling") +
            " for today, so it cannot take turns. Answer it yourself, or " +
            "say you can't.",
        };

      const self = await resolveAgentName(instanceName);
      for (const each of refs) {
        each.handedOff = true;
        each.declined = true;
      }

      const droppedAttachments = refs.some(
        (each) => each.hadAttachments === true,
      );
      const handedNote = [
        ...(note ? [`${self} handed this to you: ${note}`] : []),
        ...(droppedAttachments
          ? [
              `${self} was sent files or images with this message; they are not carried over, so ask for them if you need them`,
            ]
          : []),
      ];
      const handedSuffix = handedNote.length
        ? `\n\n[${handedNote.join(". ")}]`
        : "";

      void relaySharedTurn({
        channel: ref.channel,
        teamId: ref.teamId,
        threadTs: ref.threadTs,
        messages: handed.map((each) => ({
          text: each === ref ? `${each.text}${handedSuffix}` : each.text,
          eventTs: each.eventTs,
          slackUserId: each.slackUserId ?? "",
          inThread: each.hasThread === true,
        })),
        slackUserId: ref.slackUserId ?? "",
        instanceName: target.instanceName,
        owner: target.owner,
        images: [],
        files: [],
        speakerLabel: false,
        ambient: target.ambient,
        roster,
        forwardedFrom: self,
      }).catch(async (err) => {
        getLogger().warn(
          {
            agentId: target.instanceName,
            from: instanceName,
            channelId: ref.channel,
            code: slackErrorCode(err),
          },
          "slack.hand_off.failed",
        );
        if (!ref.slackUserId) return;
        await gateway
          ?.postEphemeral({
            channel: ref.channel,
            user: ref.slackUserId,
            teamId: ref.teamId,
            threadTs: ref.threadTs,
            text: `\`${self}\` passed your message to \`${target.name}\`, but it couldn't pick it up. Try again, or address \`${self}\` directly.`,
          })
          .catch(() => {});
      });

      getLogger().info(
        {
          agentId: instanceName,
          to: target.instanceName,
          channelId: ref.channel,
          threadTs: ref.threadTs,
        },
        "slack.turn.handed_off",
      );
      return { ok: true as const, agent: target.name };
    },

    async declineTurn(instanceName: string, threadTs?: string) {
      let ref: TurnRef | undefined;
      if (threadTs) {
        const id = threadTs;
        ref = findTurnRef(
          instanceName,
          (candidate) => candidate.threadTs === id,
        );
        if (!ref)
          return {
            error:
              `No turn of yours is answering thread "${id}", so there is ` +
              "nothing there to end. Pass the threadTs shown in this turn's " +
              "instructions, so the turn recorded as silent is the one you " +
              "are ending.",
          };
      } else if (liveTurnRefs(instanceName).length > 0) {
        return {
          error:
            "Pass the threadTs shown in this turn's instructions, so the " +
            "turn recorded as silent is the one you are ending.",
        };
      }
      if (!ref) return { ok: true as const };
      ref.declined = true;
      getLogger().info(
        {
          agentId: instanceName,
          channelId: ref.channel,
          threadTs: ref.threadTs,
        },
        "slack.turn.declined: the agent chose not to answer",
      );
      return { ok: true as const };
    },

    async reply(instanceName: string, args: ChannelReply) {
      const boundChannelIds =
        await channelRegistry.resolveSlackChannelsByInstance(instanceName);
      if (boundChannelIds.length === 0)
        return { error: "no channel connected" };
      const gw = await ensureGateway();
      if (!gw) return { error: "slack bot not running" };
      const hasBody = args.text.trim() !== "" || args.card !== undefined;
      const attachmentOnly = hasBody ? undefined : args.attachment;
      if (!hasBody && !attachmentOnly)
        return {
          error: "nothing to send — reply needs text, blocks or an attachment",
        };
      if (attachmentOnly && args.alsoSendToChannel)
        return {
          error:
            "a file-only reply cannot also be sent to the channel — add text " +
            "or drop alsoSendToChannel",
        };

      let threadTs = args.threadTs;
      let turn: TurnRef | undefined;
      if (!threadTs) {
        const resolved = resolveTurn(instanceName, "reply");
        if ("ambiguous" in resolved) return { error: AMBIGUOUS_THREAD_ERROR };
        if ("none" in resolved) {
          return {
            error:
              "no active thread to reply to — if you are answering a thread, pass " +
              "the threadTs shown in that turn's instructions; for a top-level " +
              "post use post",
          };
        }
        threadTs = resolved.ref.threadTs;
        turn = resolved.ref;
      } else {
        const id = threadTs;
        turn = findTurnRef(instanceName, (ref) => ref.threadTs === id);
      }
      const bridgeRefusal = turn
        ? await bridgeClosed(
            instanceName,
            turn.teamId,
            args.conversationId ?? turn.channel,
          )
        : null;
      if (bridgeRefusal) return bridgeRefusal;
      const whisper =
        turn?.whisper && (args.conversationId ?? turn.channel) === turn.channel
          ? turn.whisper
          : null;
      const target =
        turn && whisper
          ? { id: turn.channel, teamId: turn.teamId }
          : await resolveOutboundTarget(
              gw,
              boundChannelIds,
              args.conversationId ?? turn?.channel,
              turnWorkspace(instanceName),
              {
                turnChannel: turn?.channel,
                refuseDirectMessage: directReach(gw, instanceName),
              },
            );
      if ("error" in target) return target;
      const postOnly = refusePostOnly(boundChannelIds, target.id, "reply");
      if (postOnly) return postOnly;
      const restricted = await restrictedAgent(instanceName);
      if (restricted && (await restrictedOutside(gw, instanceName, target)))
        return restrictedRefusal("reply");
      if (restricted && args.card) return { error: RESTRICTED_BLOCKS_ERROR };
      const { unfurlLinks, unfurlMedia } = restricted
        ? RESTRICTED_UNFURL
        : args;
      const bridged = await bridgeClosed(
        instanceName,
        target.teamId,
        target.id,
      );
      if (bridged) return bridged;
      const linked = await linkForTarget(gw, instanceName, target, {
        text: args.text,
        ...(args.card ? { card: args.card } : {}),
      });
      if ("error" in linked) return linked;

      const [base, { persona, sign, emoji }] = await Promise.all([
        agentFooter(instanceName, {
          sessionId: turn?.sessionId,
          ambientRound: turn?.ambient,
          menuHint: takeMenuHint(instanceName, target.id, threadTs),
        }),
        agentPersona(gw, instanceName, target),
      ]);
      const footer = { ...base, emoji };
      const engaged = findTurnRef(
        instanceName,
        (ref) => ref.threadTs === threadTs && ref.channel === target.id,
      );
      if (attachmentOnly) {
        const shared = await shareStagedFile(
          gw,
          target,
          attachmentOnly,
          threadTs,
          persona,
          {
            blocks: [agentContextBlock(footer)],
            text: restricted
              ? restrictedFileLabel(attachmentOnly.filename)
              : attachmentOnly.filename,
            byAgent: true,
          },
        );
        if ("error" in shared) return shared;
        noteEngaged(engaged, {
          messaged: true,
          ...(shared.ts !== undefined ? { replyTs: shared.ts } : {}),
        });
        return {
          ok: true as const,
          conversationId: target.id,
          ...(shared.ts !== undefined ? { ts: shared.ts } : {}),
        };
      }
      const post = agentPost(
        linked.text,
        linked.card,
        footer,
        sign,
        restricted,
      );
      const refused = postRefusal(post);
      if (refused) return refused;
      try {
        const { uploadError, ts } = await postWithAttachment(
          gw,
          target,
          args.attachment,
          threadTs,
          persona,
          (fileIds) =>
            sendAgentPost(target.id, post, (blocks) =>
              gw.postMessage({
                channel: target.id,
                teamId: target.teamId,
                threadTs,
                text: post.text,
                ...persona,
                blocks,
                metadata: agentPostMetadata(fileIds, true),
                ...(args.alsoSendToChannel ? { replyBroadcast: true } : {}),
                ...(unfurlLinks !== undefined ? { unfurlLinks } : {}),
                ...(unfurlMedia !== undefined ? { unfurlMedia } : {}),
              }),
            ),
          args.alsoSendToChannel ||
            unfurlLinks === false ||
            unfurlMedia === false
            ? null
            : fileShareOf(
                post,
                sign(linked.text, "**"),
                agentContextBlock(footer),
                true,
              ),
        );
        noteEngaged(engaged, {
          messaged: true,
          replyText: post.replyText,
          ...(ts !== undefined ? { replyTs: ts } : {}),
        });
        return {
          ok: true as const,
          conversationId: target.id,
          ...(ts !== undefined ? { ts } : {}),
          ...(uploadError ? { attachmentError: uploadError } : {}),
        };
      } catch (err) {
        return sendFailure(err);
      }
    },

    async editPost(instanceName: string, edit: PostEdit) {
      const boundChannelIds =
        await channelRegistry.resolveSlackChannelsByInstance(instanceName);
      if (boundChannelIds.length === 0)
        return { error: "no channel connected" };
      const gw = await ensureGateway();
      if (!gw) return { error: "slack bot not running" };

      const turnChannel = findTurnRef(
        instanceName,
        (ref) => ref.channel === edit.conversationId,
      )?.channel;
      const target = await resolveOutboundTarget(
        gw,
        boundChannelIds,
        edit.conversationId,
        turnWorkspace(instanceName),
        {
          turnChannel,
          refuseDirectMessage: directReach(gw, instanceName),
        },
      );
      if ("error" in target) return target;
      const bridged = await bridgeClosed(
        instanceName,
        target.teamId,
        target.id,
      );
      if (bridged) return bridged;
      if (await restrictedOutside(gw, instanceName, target))
        return restrictedRefusal("edit_post");
      const restricted = await restrictedAgent(instanceName);
      if (restricted && edit.card) return { error: RESTRICTED_BLOCKS_ERROR };
      const waiting = postEdits.check(target.teamId, instanceName);
      if (!waiting.admitted)
        return { error: tooManyPostEdits(waiting.retryAfterMs) };
      const found = await readOwnPost(gw, instanceName, target, edit.messageId);
      if ("error" in found) return found;
      const ownFiles = found.post.fileIds ?? [];
      if (
        edit.text.trim() === "" &&
        edit.card === undefined &&
        edit.attachment === undefined &&
        ownFiles.length === 0
      )
        return { error: EMPTY_POST_EDIT };
      const written = closingBlock(found.post);
      const linked = await linkForTarget(gw, instanceName, target, {
        text: edit.text,
        ...(edit.card ? { card: edit.card } : {}),
      });
      if ("error" in linked) return linked;

      const [base, { sign, emoji }] = await Promise.all([
        agentFooter(instanceName, {
          sessionId: footerSessionId(written) ?? undefined,
          ambientRound: footerMarksAmbientRound(written),
          menuHint: footerCarriesHint(written, commandMenuHint(brandShort)),
        }),
        agentPersona(gw, instanceName, target),
      ]);
      const footer = { ...base, emoji };
      const post = agentPost(
        linked.text,
        linked.card,
        footer,
        sign,
        restricted,
      );
      const refused = postRefusal(post);
      if (refused) return refused;
      const admission = postEdits.admit(target.teamId, instanceName);
      if (!admission.admitted)
        return { error: tooManyPostEdits(admission.retryAfterMs) };
      const replacement = edit.attachment
        ? await uploadUnshared(gw, target.teamId, edit.attachment)
        : null;
      if (replacement && "error" in replacement)
        return { error: `The new file was not uploaded: ${replacement.error}` };
      const fileOnly = !linked.text.trim() && !linked.card;
      const update = (blocks: SlackBlock[], text: string) =>
        gw.updateMessage({
          channel: target.id,
          ts: edit.messageId,
          teamId: target.teamId,
          text,
          blocks,
          metadata: agentPostMetadata(
            replacement ? [] : filesPostedApart(found.post),
            true,
          ),
          ...(replacement ? { fileIds: [replacement.fileId] } : {}),
        });
      try {
        await (fileOnly
          ? update(
              [agentContextBlock(footer)],
              ((name) => (restricted ? restrictedFileLabel(name) : name))(
                edit.attachment?.filename ??
                  found.post.attachments?.[0]?.name ??
                  "file",
              ),
            )
          : sendAgentPost(target.id, post, (blocks) =>
              update(blocks, post.text),
            ));
      } catch (err) {
        if (replacement && slackRefusalCode(err) !== null)
          await dropFiles(gw, target.teamId, [replacement.fileId]);
        return { error: formatError(err) };
      }
      if (replacement)
        await dropFiles(gw, target.teamId, deletePostFileIds(found.post));
      passedClicks.delete(messageKey(target.id, edit.messageId));
      const threadTs = found.post.threadTs ?? found.post.ts;
      noteEngagedTurn(
        instanceName,
        (ref) => ref.channel === target.id && ref.threadTs === threadTs,
        { replyText: post.replyText, replyTs: edit.messageId },
      );
      return {
        ok: true as const,
        conversationId: target.id,
        ts: edit.messageId,
      };
    },

    async react(instanceName: string, args: ChannelReaction) {
      const boundChannelIds =
        await channelRegistry.resolveSlackChannelsByInstance(instanceName);
      if (boundChannelIds.length === 0)
        return { error: "no channel connected" };
      const gw = await ensureGateway();
      if (!gw) return { error: "slack bot not running" };

      let messageTs = args.messageTs;
      let turnRef: TurnRef | undefined;
      if (!messageTs) {
        const turn = resolveTurn(instanceName, "react");
        if ("ambiguous" in turn) return { error: AMBIGUOUS_THREAD_ERROR };
        if ("none" in turn) return { error: "no message to react to" };
        messageTs = turn.ref.eventTs;
        turnRef = turn.ref;
      } else {
        const id = messageTs;
        turnRef = findTurnRef(instanceName, (ref) => ref.eventTs === id);
      }
      const turnChannel = turnRef?.channel;
      const name = args.emoji.trim().replace(/^:+|:+$/g, "");
      if (!name) {
        return { error: 'emoji is required (a Slack short name like "eyes")' };
      }
      const target = await resolveOutboundTarget(
        gw,
        boundChannelIds,
        args.conversationId ?? turnChannel,
        turnWorkspace(instanceName),
        {
          turnChannel,
          refuseDirectMessage: directReach(gw, instanceName),
        },
      );
      if ("error" in target) return target;
      const postOnly = refusePostOnly(boundChannelIds, target.id, "react");
      if (postOnly) return postOnly;
      if (await restrictedOutside(gw, instanceName, target))
        return restrictedRefusal("react");

      try {
        await gw.addReaction({
          channel: target.id,
          ts: messageTs,
          name,
          teamId: target.teamId,
        });
        noteEngagedTurn(
          instanceName,
          (ref) => ref.eventTs === messageTs && ref.channel === target.id,
        );
        return { ok: true as const };
      } catch (err) {
        return { error: formatError(err) };
      }
    },

    async describeUsers(
      instanceName: string,
      userIds: string[],
      conversationId?: string,
    ) {
      const bound =
        await channelRegistry.resolveSlackChannelsByInstance(instanceName);
      if (bound.length === 0) return { error: "no channel connected" };
      const gw = await ensureGateway();
      if (!gw) return { error: "slack bot not running" };

      const workspace = workspaceOf(
        bound,
        conversationId,
        turnWorkspace(instanceName),
      );
      if (workspace === undefined) {
        return {
          error: conversationId
            ? `${conversationId} does not say which workspace to look in: pass ` +
              "a conversation this agent is connected to, or the one you are " +
              "answering, in the person's workspace"
            : "this agent is connected to more than one Slack workspace, and a " +
              "user id only means something inside one: pass chatId for a " +
              "conversation this agent is connected to, or the one you are " +
              "answering, in the person's workspace",
        };
      }

      const seen = new Set<string>();
      const requested: { raw: string; id: string | null }[] = [];
      for (const raw of userIds) {
        const id = normalizeSlackUserId(raw);
        if (id) {
          if (seen.has(id)) continue;
          seen.add(id);
        }
        requested.push({ raw, id });
      }

      const lookupGranted = await hasScope(gw, workspace, "users:read");
      const users = await Promise.all(
        requested.map(async ({ raw, id }): Promise<ChannelUser> => {
          if (id && !lookupGranted) {
            return { id, error: SCOPE_WITHHELD_USERS };
          }
          if (!id) {
            return {
              id: raw,
              error:
                "not a Slack user id — pass the U… id as it appears in the conversation",
            };
          }
          let info: SlackUserInfo | null;
          try {
            info = await lookupUser(gw, workspace, id);
          } catch (err) {
            return { id, error: formatError(err) };
          }
          return info
            ? { ...info }
            : { id, error: "no such user in this workspace" };
        }),
      );
      return { users };
    },

    async resolveConversationLabels(refs: SlackConversationRef[]) {
      const wanted = new Map<string, SlackConversationRef>();
      for (const ref of refs) wanted.set(conversationKey(ref), ref);

      const resolved: SlackLabelledConversation[] = [];
      const unresolved: SlackConversationRef[] = [];
      for (const [key, ref] of wanted) {
        const cached = conversationLabelCache.get(key);
        if (cached !== undefined) {
          resolved.push({ ...ref, label: cached });
        } else {
          unresolved.push(ref);
        }
      }
      if (unresolved.length === 0) return resolved;

      const gw = await ensureGateway();
      if (!gw) {
        return [
          ...resolved,
          ...unresolved.map((ref) => ({ ...ref, label: null })),
        ];
      }

      const looked = await Promise.all(
        unresolved.map(async (ref) => ({
          ...ref,
          label: await resolveConversationLabel(gw, ref),
        })),
      );
      return [...resolved, ...looked];
    },

    async describeMessageReactions(
      instanceName: string,
      query: ReactionsQuery,
    ) {
      const boundChannelIds =
        await channelRegistry.resolveSlackChannelsByInstance(instanceName);
      if (boundChannelIds.length === 0)
        return { error: "no channel connected" };
      const gw = await ensureGateway();
      if (!gw) return { error: "slack bot not running" };

      let messageTs = query.messageTs;
      let turnChannel: string | undefined;
      if (!messageTs) {
        const turn = resolveTurn(instanceName, "react");
        if ("ambiguous" in turn) return { error: AMBIGUOUS_MESSAGE_ERROR };
        if ("none" in turn) {
          return {
            error: "no message to inspect — pass messageTs",
          };
        }
        messageTs = turn.ref.eventTs;
        turnChannel = turn.ref.channel;
      } else {
        const id = messageTs;
        turnChannel = findTurnRef(
          instanceName,
          (ref) => ref.eventTs === id,
        )?.channel;
      }
      const target = await resolveOutboundTarget(
        gw,
        boundChannelIds,
        query.conversationId ?? turnChannel,
        turnWorkspace(instanceName),
        {
          turnChannel,
          refuseDirectMessage: directReach(gw, instanceName),
        },
      );
      if ("error" in target) return target;
      const postOnly = refusePostOnly(
        boundChannelIds,
        target.id,
        "describe_message_reactions",
      );
      if (postOnly) return postOnly;

      if (!(await hasScope(gw, target.teamId, "reactions:read")))
        return { error: SCOPE_WITHHELD_REACTIONS };

      try {
        const reactions = await gw.getMessageReactions(
          target.id,
          messageTs,
          target.teamId,
        );
        if (!reactions) return { error: "message not found" };
        return { reactions, conversationId: target.id, messageTs };
      } catch (err) {
        return { error: formatError(err) };
      }
    },

    async getMessageLink(instanceName: string, query: MessageLinkQuery) {
      const boundChannelIds =
        await channelRegistry.resolveSlackChannelsByInstance(instanceName);
      if (boundChannelIds.length === 0)
        return { error: "no channel connected" };
      const gw = await ensureGateway();
      if (!gw) return { error: "slack bot not running" };

      const { messageTs } = query;
      const liveChannels = new Set(
        liveTurnRefs(instanceName).map((ref) => ref.channel),
      );
      const turnChannel =
        findTurnRef(instanceName, (ref) => ref.eventTs === messageTs)
          ?.channel ??
        (liveChannels.size === 1 ? [...liveChannels][0] : undefined);
      const target = await resolveOutboundTarget(
        gw,
        boundChannelIds,
        query.conversationId ?? turnChannel,
        turnWorkspace(instanceName),
        {
          turnChannel,
          refuseDirectMessage: directReach(gw, instanceName),
        },
      );
      if ("error" in target) return target;

      try {
        const link = await gw.getPermalink(target.id, messageTs, target.teamId);
        if (!link) {
          return {
            error:
              `Slack gave no link for message ${messageTs} in ` +
              `${target.id} — check messageTs, and pass chatId when the ` +
              "message is in another conversation",
          };
        }
        return { link, conversationId: target.id, messageTs };
      } catch (err) {
        return { error: formatError(err) };
      }
    },

    async readThread(instanceName: string, query: ThreadQuery) {
      const bound =
        await channelRegistry.resolveSlackChannelsByInstance(instanceName);
      if (bound.length === 0) return { error: "no channel connected" };
      const gw = await ensureGateway();
      if (!gw) return { error: "slack bot not running" };

      const owned = await ownedThreads
        .findForAgent(instanceName, query.threadTs)
        .catch(() => null);
      const offered = owned
        ? { channel: owned.channelId }
        : readOfferedThread(instanceName, query.threadTs, bound);
      const closed = offered
        ? refusePostOnly(bound, offered.channel, "read_thread")
        : null;
      if (closed) return closed;
      if (!offered) {
        return {
          error:
            "not a thread you were shown — you can read the thread you are " +
            "answering in, a thread you started with start_thread, and a " +
            "thread from a [thread: ...] tag in the conversation history " +
            "handed to you, and such a tag ages out after 48 hours. To read " +
            "any other thread, ask a person to tag you in it, which makes " +
            "it readable",
        };
      }
      const target = owned
        ? { id: owned.channelId, teamId: owned.teamId }
        : bound.find((c) => c.id === offered.channel);
      if (!target) {
        return {
          error:
            "the conversation this thread was shown in is no longer " +
            "connected to this agent",
        };
      }

      const asked =
        query.cursor !== undefined ? parseThreadCursor(query.cursor) : null;
      if (query.cursor !== undefined && asked?.threadTs !== query.threadTs)
        return { error: STALE_THREAD_CURSOR };

      try {
        const end = await readThreadWindow(gw, {
          channel: target.id,
          threadTs: query.threadTs,
          teamId: target.teamId,
          ...(asked !== null ? { before: asked.before } : {}),
        });
        if (end.messages.length === 0) {
          return {
            error:
              "no messages came back for that thread — it may not exist in " +
              "this conversation, or this workspace's Slack credential may " +
              "no longer be valid",
          };
        }
        const offsets = end.messages.map(
          (message) => end.offsets.get(message) ?? 0,
        );
        const reached = offsets.some((offset) => offset > 0);
        if (asked !== null && !reached) return { error: STALE_THREAD_CURSOR };
        const bot = {
          userId: await gw.getBotUserId(target.teamId).catch(() => null),
          label: botHistoryLabel(brand),
        };
        const entries = end.messages.map((message) => ({
          message,
          footer: agentAuthor(message),
        }));
        const names = await resolveAuthorNames(entries, resolveAgentName);
        const labelled = labelMessages(entries, names, instanceName, bot, {
          showThreadMarkers: false,
          showTs: true,
        });
        return {
          messages: markThreadWindow(labelled, offsets, {
            threadTs: query.threadTs,
            repliesBefore: end.repliesBefore,
            hasEarlier: end.hasEarlier,
            cursor: end.cursor,
            alwaysLabel: asked !== null,
          }).lines,
          conversationId: target.id,
          threadTs: query.threadTs,
          hasMore: end.hasEarlier,
          ...(end.cursor !== null ? { cursor: end.cursor } : {}),
        };
      } catch (err) {
        return { error: formatError(err) };
      }
    },

    async readChannelHistory(instanceName: string, query: ChannelHistoryQuery) {
      const bound =
        await channelRegistry.resolveSlackChannelsByInstance(instanceName);
      if (bound.length === 0) return { error: "no channel connected" };
      const reach = await historyReachOf(instanceName, query.sessionId);
      if ("error" in reach) return reach;
      const readable = bound.filter((c) => c.history === true);

      const asked =
        query.cursor !== undefined
          ? parseChannelHistoryCursor(query.cursor)
          : null;
      if (query.cursor !== undefined && asked === null)
        return { error: STALE_CHANNEL_CURSOR };
      if (
        asked !== null &&
        query.conversationId !== undefined &&
        asked.conversationId !== query.conversationId
      )
        return { error: STALE_CHANNEL_CURSOR };

      const wanted =
        query.conversationId ??
        asked?.conversationId ??
        (reach.only || undefined) ??
        (readable.length === 1 ? readable[0]!.id : undefined);
      if (reach.only !== null && wanted !== reach.only)
        return {
          error: channelTurnReachRefusal(
            reach.only,
            wanted ?? "another conversation",
          ),
        };
      if (wanted === undefined) {
        return {
          error:
            readable.length === 0
              ? channelHistoryNotOn("any conversation", readable)
              : "pass chatId: channel history is on for you in " +
                readable.map((c) => c.id).join(", "),
        };
      }
      const target = readable.find((c) => c.id === wanted);
      if (!target) return { error: channelHistoryNotOn(wanted, readable) };

      const gw = await ensureGateway();
      if (!gw) return { error: "slack bot not running" };

      const latest = asked?.before ?? query.until;
      const since = asked?.since ?? query.since;
      try {
        const read = await gw.getChannelHistory({
          channel: target.id,
          teamId: target.teamId,
          limit: CHANNEL_LOOKBACK,
          ...(since !== undefined ? { oldest: since } : {}),
          ...(latest !== undefined ? { latest } : {}),
        });
        const oldestFirst = read.messages.slice().reverse();
        const bot = {
          userId: await gw.getBotUserId(target.teamId).catch(() => null),
          label: botHistoryLabel(brand),
        };
        const entries = oldestFirst.map((message) => ({
          message,
          footer: agentAuthor(message),
        }));
        const names = await resolveAuthorNames(entries, resolveAgentName);
        const lines = labelMessages(entries, names, instanceName, bot, {
          showThreadMarkers: true,
          showTs: true,
        });
        noteOfferedThreads(
          instanceName,
          target.id,
          oldestFirst.flatMap((message) =>
            marksThread(message) && message.ts !== undefined
              ? [message.ts]
              : [],
          ),
          "history",
        );
        const earliest = oldestFirst[0]?.ts;
        return {
          messages: lines,
          conversationId: target.id,
          hasMore: read.hasMore,
          ...(read.hasMore && earliest !== undefined
            ? {
                cursor: formatChannelHistoryCursor({
                  conversationId: target.id,
                  before: earliest,
                  ...(since !== undefined ? { since } : {}),
                }),
              }
            : {}),
        };
      } catch (err) {
        return { error: formatError(err) };
      }
    },

    async startThread(instanceName: string, start: ThreadStart) {
      if (!start.text.trim())
        return { error: "nothing to send — start_thread needs text" };
      const postOnly = refusePostOnly(
        await channelRegistry.resolveSlackChannelsByInstance(instanceName),
        start.conversationId,
        "start_thread",
      );
      if (postOnly) return postOnly;
      const posted = await worker.postMessage(instanceName, start.text, {
        byAgent: true,
        conversationId: start.conversationId,
        ...(start.card ? { card: start.card } : {}),
      });
      /* UNIT_BOUNDARY_DESCRIPTION: a thread is a conversation people answer
       * into, so a Restricted Agent starts one only in its owner's DM: the
       * post an owner could approve elsewhere would open a thread nobody
       * approved the replies of. */
      if (
        "error" in posted &&
        "outside" in posted &&
        posted.outside &&
        (await restrictedAgent(instanceName))
      )
        return restrictedRefusal("start_thread");
      if ("error" in posted)
        return {
          error: posted.error,
          ...(posted.refused ? { refused: posted.refused } : {}),
        };
      if (posted.conversationId === undefined || posted.ts === undefined)
        return { error: "Slack did not say where the post landed" };
      const target = (
        await channelRegistry.resolveSlackChannelsByInstance(instanceName)
      ).find((c) => c.id === posted.conversationId);
      const teamId =
        target?.teamId ??
        turnWorkspace(instanceName)(posted.conversationId) ??
        turnWorkspace(instanceName)();
      if (teamId === undefined)
        return {
          error:
            "the message was posted, but its workspace is unknown, so " +
            "replies under it are not followed",
        };
      const released = await bridgeClosed(
        instanceName,
        teamId,
        posted.conversationId,
      );
      if (released) {
        return {
          error: `${released.error} The thread was posted but its replies are not followed.`,
        };
      }
      try {
        await ownedThreads.own({
          channelId: posted.conversationId,
          threadTs: posted.ts,
          teamId,
          agentId: instanceName,
          sessionId: start.sessionId,
          firstLine: sessionTitleOf(start.text).slice(0, FIRST_LINE_MAX),
        });
      } catch (err) {
        return {
          error: `the message was posted, but replies under it are not followed: ${formatError(err)}`,
        };
      }
      getLogger().info(
        {
          agentId: instanceName,
          sessionId: start.sessionId,
          channelId: posted.conversationId,
          threadTs: posted.ts,
        },
        "slack.owned_thread.started",
      );
      return {
        ok: true as const,
        conversationId: posted.conversationId,
        threadTs: posted.ts,
      };
    },

    async listThreads(instanceName: string, sessionId: string) {
      let owned: SlackOwnedThread[];
      try {
        owned = await ownedThreads.listForSession(instanceName, sessionId);
      } catch (err) {
        return { error: formatError(err) };
      }
      const gw = await ensureGateway();
      const threads = await Promise.all(
        owned.map(async (thread) => {
          const base = {
            conversationId: thread.channelId,
            threadTs: thread.threadTs,
            firstLine: thread.firstLine,
            startedAt: thread.createdAt.toISOString(),
          };
          if (!gw) return base;
          const read = await gw
            .getThreadReplies({
              channel: thread.channelId,
              threadTs: thread.threadTs,
              teamId: thread.teamId,
              limit: THREAD_LOOKBACK,
              oldest: thread.deliveredUpTo,
            })
            .catch(() => null);
          const parent = read?.messages.find(
            (message) => message.ts === thread.threadTs,
          );
          if (!read || !parent) return base;
          const latest = parent.latestReplyTs ?? thread.threadTs;
          return {
            ...base,
            replies: parent.replyCount ?? 0,
            lastActivityAt: new Date(Number(latest) * 1000).toISOString(),
            replyWaiting: read.messages.some(
              (message) =>
                message.ts !== undefined &&
                isAfterTs(message.ts, thread.deliveredUpTo) &&
                agentAuthor(message)?.agentId !== instanceName,
            ),
          };
        }),
      );
      return { threads };
    },

    async leaveThread(instanceName: string, leave: ThreadLeave) {
      try {
        const left = await ownedThreads.leave(
          instanceName,
          leave.sessionId,
          leave.conversationId,
          leave.threadTs,
        );
        if (!left)
          return {
            error:
              "this session does not follow that thread — list_threads " +
              "shows the ones it does",
          };
      } catch (err) {
        return { error: formatError(err) };
      }
      getLogger().info(
        {
          agentId: instanceName,
          sessionId: leave.sessionId,
          channelId: leave.conversationId,
          threadTs: leave.threadTs,
        },
        "slack.owned_thread.left",
      );
      return { ok: true as const };
    },

    async fetchAttachment(instanceName: string, query: AttachmentQuery) {
      const bound = (
        await channelRegistry.resolveSlackChannelsByInstance(instanceName)
      ).filter((c) => !c.postOnly);
      if (bound.length === 0) return { error: "no channel connected" };
      const gw = await ensureGateway();
      if (!gw) return { error: "slack bot not running" };

      let found: {
        info: SlackFileInfo;
        target: SlackBoundConversation;
      } | null = null;
      let lookupError: string | null = null;
      for (const teamId of new Set(bound.map((c) => c.teamId))) {
        try {
          const info = await gw.getFileInfo(query.fileId, teamId);
          const target = bound.find(
            (c) => c.teamId === teamId && info?.sharedIn.includes(c.id),
          );
          if (info && target) {
            found = { info, target };
            break;
          }
        } catch (err) {
          lookupError = formatError(err).includes("missing_scope")
            ? "this workspace's install lacks the `files:read` permission, " +
              "so it cannot read attachments. Ask the owner to reinstall the " +
              "app with that scope"
            : formatError(err);
        }
      }
      if (!found && lookupError !== null) return { error: lookupError };
      if (!found) {
        return {
          error:
            "not a file shared in a conversation connected to this agent — " +
            "pass the fileId from an [attachment: ...] tag in your " +
            "conversation history",
        };
      }
      const { info, target } = found;
      if (info.file.size > MAX_FILE_BYTES)
        return fetchLargeFile(gw, instanceName, info, target);

      const fetched = await fetchSlackAttachments(
        gw,
        [info.file],
        info.uploader ?? "unknown",
        heldBudget,
        target.teamId,
        "handed",
      );
      try {
        if (fetched.later.length > 0)
          return {
            error: `couldn't fetch ${attachmentName(info.file)}: Slack sent more than the size it gives for the file. Try again.`,
          };
        const [failure] = fetched.failures;
        if (failure)
          return { error: `couldn't fetch ${failure.name}: ${failure.reason}` };
        let withheld: FetchedFailure | undefined;
        const delivery = await deliverTurnFiles({
          agentId: instanceName,
          conversation: target.id,
          files: fetched.files,
          onWithheld: async (f) => {
            withheld = f;
          },
        });
        const [file] = delivery.files;
        if (!file) {
          return {
            error: `couldn't fetch ${withheld?.name ?? attachmentName(info.file)}: ${withheld?.reason ?? "nothing came back. Try again."}`,
          };
        }
        return {
          path: file.path,
          name: file.name,
          size: file.size,
          ...(file.contentType ? { contentType: file.contentType } : {}),
          conversationId: target.id,
        };
      } finally {
        fetched.release();
      }
    },

    async notifyPerson(keycloakSub: string, text: string) {
      const links = await identityLinks.externalLinksOf("slack", keycloakSub);
      if (links.length === 0) return { sent: 0 };
      const gw = await ensureGateway();
      if (!gw) return { sent: 0 };
      const active = await listWorkspaces();
      let sent = 0;
      for (const link of links) {
        const teamId =
          link.teamId ?? (active.length === 1 ? active[0] : undefined);
        if (
          teamId === undefined ||
          (teamId !== "" && !active.includes(teamId))
        ) {
          process.stderr.write(
            `[slack] no workspace to notify ${link.externalUserId} in\n`,
          );
          continue;
        }
        if (!(await hasScope(gw, teamId, "im:write"))) {
          process.stderr.write(
            `[slack] workspace ${teamId} did not grant im:write; cannot notify ${link.externalUserId}\n`,
          );
          continue;
        }
        try {
          const channel = await gw.openDirectMessage(
            link.externalUserId,
            teamId,
          );
          /* UNIT_BOUNDARY_DESCRIPTION: a notice names Agents, and a name is
           * text an Agent can choose for its sub-agents, so the notice never
           * previews: Slack fetches nothing for it. */
          if (
            await gw.postMessage({
              channel,
              text,
              teamId,
              unfurlLinks: false,
              unfurlMedia: false,
            })
          )
            sent++;
        } catch (err) {
          const code = slackErrorCode(err);
          process.stderr.write(
            `[slack] could not notify ${link.externalUserId}${code ? ` (${code})` : ""}\n`,
          );
        }
      }
      return { sent };
    },
  };
  return worker;
}
