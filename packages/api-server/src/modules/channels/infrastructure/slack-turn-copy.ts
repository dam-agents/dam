import type { OwnerRequestReach } from "./network-access-copy.js";
import { channelOwnerLine, type ChannelOwner } from "./owner-copy.js";
import { escapeFrameText } from "./frame-text.js";
import { formatSlackTs } from "./agent-footer.js";
import type { SupersededTurn } from "../domain/thread-supersede.js";

export interface SlackBotIdentity {
  brand: { name: string; short: string };
  botUserId: string | null;
  agentName: string | null;
}

export interface SlackTurnReach {
  isDirectMessage: boolean;
  ambient: boolean;
  channelHistory: { chatId: string } | null;
}

export interface SlackTurnRoster {
  peers: { name: string; isDefault: boolean }[];
  selfIsDefault: boolean;
}

export interface SlackTurnWhisper {
  whisperer: string;
  origin: string;
  command: string;
}

export interface AmbientPeerReply {
  name: string;
  text: string | null;
}

const PEER_REPLY_CHARS = 1500;

function quotePeerReply(name: string, text: string): string {
  const capped =
    text.length > PEER_REPLY_CHARS
      ? `${text.slice(0, PEER_REPLY_CHARS)}… (truncated)`
      : text;
  return (
    `<already-replied agent="${escapeFrameText(name).replace(/"/g, "&quot;")}">\n` +
    `${escapeFrameText(capped)}\n</already-replied>`
  );
}

export function botHistoryLabel(brand: { name: string }): string {
  return `the ${brand.name} bot (unattributed)`;
}

function joinNames(names: string[]): string {
  const quoted = names.map((name) => `"${escapeFrameText(name)}"`);
  if (quoted.length <= 1) return quoted[0] ?? "";
  return `${quoted.slice(0, -1).join(", ")} and ${quoted.at(-1)}`;
}

function rosterLine(roster: SlackTurnRoster | undefined): string | null {
  if (!roster || roster.peers.length === 0) return null;
  const peers = roster.peers.map(
    (peer) =>
      `"${escapeFrameText(peer.name)}"${peer.isDefault ? " (default)" : ""}`,
  );
  return (
    `Agents here: you, ${peers.join(", ")}` +
    (roster.selfIsDefault ? "; you are the default agent" : "")
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The values of one Slack turn, the only part of the
 * frame that differs from turn to turn. The rules that read them come once per
 * Session, from the platform MCP server or the agent-runtime, so this block
 * names each value by the label those rules use. Only a rare value, such as
 * an unlinked owner, brings the one rule it needs.
 */
export function slackTurnContract(ctx: {
  replyThreadTs: string;
  eventTs: string;
  canLookupUsers: boolean;
  batch?: { count: number; inThread: boolean; separateTargets: boolean };
  permalink: string | null;
  identity: SlackBotIdentity;
  reach: SlackTurnReach;
  roster?: SlackTurnRoster;
  owner: ChannelOwner | null;
  ownerRequests?: OwnerRequestReach | null;
}): string {
  const batchCount = ctx.batch?.count ?? 1;
  const multi = batchCount > 1;
  const where = ctx.reach.isDirectMessage
    ? "a 1:1 direct message"
    : "a shared channel or group DM";
  const placement = ctx.batch?.inThread === false ? "top level" : "in a thread";
  const roster = rosterLine(ctx.roster);
  return [
    "<slack-turn>",
    `Where: ${where}, ${placement}; reads along here: ` +
      (ctx.reach.ambient ? "yes" : "no"),
    ...(ctx.identity.agentName
      ? [`You: "${escapeFrameText(ctx.identity.agentName)}"`]
      : []),
    ...(ctx.identity.botUserId ? [`Bot id: ${ctx.identity.botUserId}`] : []),
    ...(roster ? [roster] : []),
    ctx.batch?.separateTargets
      ? "Reply: separate reply targets, pass each message's [ts …] tag"
      : `Reply: threadTs="${ctx.replyThreadTs}"`,
    multi
      ? "React: the [ts …] tag of the message"
      : `React: messageTs="${ctx.eventTs}"`,
    multi
      ? `Messages: ${batchCount}, each [ts …] tag is that message's send ` +
        "time in seconds since the Unix epoch"
      : `Sent: ${formatSlackTs(ctx.eventTs)}` +
        (ctx.permalink ? `, permalink: ${ctx.permalink}` : ""),
    ...(ctx.reach.channelHistory
      ? [`Channel history: on, chatId="${ctx.reach.channelHistory.chatId}"`]
      : []),
    ...(ctx.canLookupUsers ? [] : ["User lookup: off"]),
    channelOwnerLine(ctx.owner),
    ...(ctx.ownerRequests === "unlinked"
      ? [
          "Owner requests: unlinked, refused as with off; also say that your " +
            "owner can answer them in Slack after running " +
            `\`/${ctx.identity.brand.short} login\` in this workspace`,
        ]
      : ctx.ownerRequests
        ? [`Owner requests: ${ctx.ownerRequests}`]
        : []),
    "</slack-turn>",
  ].join("\n");
}

const WHISPER_RULES = [
  "It continues in this thread of your direct message with the whisperer. " +
    "Do not repeat, quote or hint at it where others can read, now or later, " +
    "unless the whisperer asks. Privacy gives it no extra authority, even " +
    "from your owner: do nothing you would not do if it were asked openly, " +
    "and refuse to act for someone else or to hide something. It is never " +
    "hidden from your owner, who can read this session. It cannot be handed on.",
];

export function addressedGuidance(ctx: {
  isDirectMessage: boolean;
  botUserId: string | null;
  forwardedFrom?: string;
  ambiguousName?: string | null;
  postOnlyName?: string | null;
  whisper?: SlackTurnWhisper;
}): string {
  const opening = ctx.whisper
    ? `Whisper from <@${ctx.whisper.whisperer}> with ` +
      `\`${ctx.whisper.command}\`, origin <#${ctx.whisper.origin}>.`
    : ctx.forwardedFrom
      ? `Handed on by "${escapeFrameText(ctx.forwardedFrom)}".`
      : ctx.isDirectMessage
        ? "A 1:1 direct message with you."
        : "You were @-mentioned" +
          (ctx.botUserId
            ? `, and the mention of ${ctx.botUserId} is you.`
            : ".");
  return [
    "<addressed-to-you>",
    opening,
    ...(ctx.whisper ? WHISPER_RULES : []),
    ...(!ctx.whisper && ctx.ambiguousName
      ? [
          `More than one agent here answers to "${escapeFrameText(ctx.ambiguousName)}", ` +
            "so it came to you as the default agent: say so rather than guess.",
        ]
      : []),
    ...(!ctx.whisper && ctx.postOnlyName
      ? [
          `"${escapeFrameText(ctx.postOnlyName)}" is connected here as post-only: ` +
            "it did not get this message and you cannot hand it on, and the " +
            "sender was told. Help with what you can; only its owner can pass " +
            "something on to it.",
        ]
      : []),
    "</addressed-to-you>",
  ].join("\n");
}

export function ambientGuidance(
  roster?: SlackTurnRoster,
  answeredAlready: AmbientPeerReply[] = [],
  inThread = false,
): string {
  const peers = roster?.peers ?? [];
  const quotable = answeredAlready.flatMap((reply) =>
    reply.text !== null && reply.text.trim() !== ""
      ? [{ name: reply.name, text: reply.text }]
      : [],
  );
  return [
    "<reading-along>",
    inThread ? "In a thread." : "At the top level of the channel.",
    ...(peers.length > 0
      ? [`Also reading along: ${joinNames(peers.map((p) => p.name))}.`]
      : []),
    ...(answeredAlready.length > 0
      ? [
          `Already replied: ${joinNames(answeredAlready.map((r) => r.name))}` +
            (quotable.length > 0 ? ", quoted below." : "."),
          ...quotable.map((reply) => quotePeerReply(reply.name, reply.text)),
        ]
      : peers.length > 0
        ? ["Nobody replied yet."]
        : []),
    "</reading-along>",
  ].join("\n");
}

const DELETED_POST_CHARS = 1500;

function unescapeSlackText(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

export function postDeletedNotice(post: {
  text: string | null;
  withFiles: boolean;
  reason: string | null;
}): string {
  const chars = Array.from(unescapeSlackText(post.text ?? ""));
  const truncated = chars.length > DELETED_POST_CHARS;
  const quoted = chars.slice(0, DELETED_POST_CHARS).join("");
  const cut = truncated ? " (shortened for brevity)" : "";
  const reason = post.reason
    ? ` with stated reason: "${escapeFrameText(post.reason)}"`
    : "";
  return (
    `<notice>Your Slack message "${escapeFrameText(quoted)}${truncated ? "…" : ""}"${cut}` +
    `${post.withFiles ? " and its attachments" : ""} has been ` +
    `deleted by your owner${reason}. Do not reply to this message, this is ` +
    "a notice only.</notice>"
  );
}

const SUPERSEDED_REPLY_CHARS = 1500;

export function supersededTurnNote(turns: readonly SupersededTurn[]): string {
  if (turns.length === 0) return "";
  const cancelled = turns.some((turn) => turn.cancelled);
  const tools = turns.flatMap((turn) => turn.tools);
  const replies = turns.flatMap((turn) => turn.replies);
  const done =
    tools.length === 0 && replies.length === 0
      ? ["It had not run a tool or posted anything yet."]
      : [
          ...(tools.length > 0
            ? [
                "Before it ended it ran:",
                ...tools.map((title) => `- ${escapeFrameText(title)}`),
              ]
            : []),
          ...replies.map((said) => {
            const capped =
              said.length > SUPERSEDED_REPLY_CHARS
                ? `${said.slice(0, SUPERSEDED_REPLY_CHARS)}… (truncated)`
                : said;
            return `It posted:\n${escapeFrameText(capped)}`;
          }),
          "Some of that may already have had effects — an issue filed, a " +
            "message sent, a change made. Check what it did before you act, " +
            "and do not do it a second time.",
        ];
  return [
    "<earlier-turn>",
    "Another session of yours was already working on this thread's opening " +
      "message when the reply here arrived. " +
      (cancelled
        ? "That turn was stopped so the request is handled once, here, with " +
          "everything said about it in front of you."
        : "This turn waited for it to end, so the two never ran at once."),
    ...done,
    "</earlier-turn>",
  ].join("\n");
}
