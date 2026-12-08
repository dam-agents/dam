import {
  channelNetworkAccessGuidance,
  type OwnerRequestReach,
} from "./network-access-copy.js";
import { channelOwnerGuidance, type ChannelOwner } from "./owner-copy.js";
import { slackPermissionCheckGuidance } from "./permission-check-copy.js";
import { escapeFrameText } from "./frame-text.js";
import { OUTBOUND_TOOL_PREFIX } from "../../../core/platform-mcp.js";
import { formatSlackTs } from "./agent-footer.js";
import type { SupersededTurn } from "../domain/thread-supersede.js";

const TOOL = OUTBOUND_TOOL_PREFIX;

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

/**
 * UNIT_BOUNDARY_DESCRIPTION: The web app's pages, built on the server from the
 * one base URL it knows, so a Slack answer can send a person to the page where
 * something is done without the agent holding a credential or guessing an
 * address. `agentPage` is a prefix: an agent's own page appends its id and the
 * section that names what changes.
 */
export interface SlackWebLinks {
  agents: string;
  settings: string;
  connections: string;
  apiKeys: string;
  agentPage: string;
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

function rosterSentences(
  roster: SlackTurnRoster,
  agentName: string | null,
): string {
  const defaultPeer = roster.peers.find((peer) => peer.isDefault);
  const bare = roster.selfIsDefault
    ? "A mention with no name after it reaches you — you are this " +
      "conversation's default agent, so unaddressed questions land with you."
    : defaultPeer
      ? `A mention with no name after it reaches "${defaultPeer.name}", this ` +
        "conversation's default agent — not you."
      : "A mention with no name after it reaches this conversation's default " +
        "agent.";
  const self = agentName ? `"${agentName}"` : "your own name";
  return (
    `You are not the only agent here: ${joinNames(roster.peers.map((p) => p.name))} ` +
    `${roster.peers.length === 1 ? "is" : "are"} also connected to this ` +
    "conversation. A mention that starts with an agent's name reaches that " +
    `agent, so a mention starting with ${self} reaches you. ${bare} When a ` +
    "message would be better answered by one of the others, hand it to them " +
    `with ${TOOL}hand_off_to_agent rather than answering outside what you ` +
    "know. Pass it the same threadTs you would reply with."
  );
}

function identitySentences(
  identity: SlackBotIdentity,
  reach: SlackTurnReach,
  roster?: SlackTurnRoster,
): string {
  const { brand, botUserId, agentName } = identity;
  const tagged = botUserId ? ` (${botUserId} in the text)` : "";
  const untaggedNameReaches = reach.ambient || reach.isDirectMessage;
  const forms = [`by tagging the bot${tagged}`];
  if (untaggedNameReaches) forms.push(`by typing "${brand.short}" with no tag`);
  forms.push(
    agentName
      ? `by the name your posts here are signed with, "${agentName}", or by ` +
          "any other name you know yourself by"
      : "by the name your posts are signed with, the one you know yourself by",
  );
  const list = `${forms.slice(0, -1).join(", ")}, or ${forms.at(-1)}`;
  const reachNote = untaggedNameReaches
    ? ""
    : " In this channel only a tag reaches you — a message that just types " +
      "a name never starts a turn for you, though you may still be shown it " +
      "as history when you are next brought in.";
  return (
    `You appear in this Slack workspace as the bot "${brand.name}" ` +
    `(mentioned as @${brand.short}` +
    (botUserId ? `, Slack user id ${botUserId}` : "") +
    `). People address you ${forms.length === 3 ? "three" : "two"} ways, all ` +
    `equivalent: ${list}.${reachNote} Authorship runs the other way: every ` +
    "agent here posts through this one bot, so a post from it is yours only " +
    'if the conversation history marks that line "you (this agent)".' +
    (roster && roster.peers.length > 0
      ? ` ${rosterSentences(roster, agentName)}`
      : "")
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The one public base every address of the web app is
 * built on. An operator's `urls.ui` may end in a slash and the UI matches
 * single-slash paths, so the trailing slashes go once here, and any path the base
 * already names stays.
 */
export function webAppBase(uiBaseUrl: string): string {
  return uiBaseUrl.replace(/\/+$/, "");
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The pages of the web app a Slack answer may send a
 * person to, as the server built them. They are addresses, not Slack link
 * markup: your text reaches Slack as Markdown, so a link is `[label](url)` or
 * the bare address, and Slack's own `<url|label>` form never renders there.
 */
export function slackWebLinkSentences(links: SlackWebLinks): string {
  return [
    "<web-app>",
    "Some requests are done in the browser, not here: a connection that needs " +
      "a credential or a sign-in to another service, an API key, signing in " +
      "to the platform, and accepting the Terms of Use. For those, ask for no " +
      "secret, use no secret you are sent — tell the person to revoke it — and " +
      "link the page where the request is done instead, as a Markdown link or " +
      "the bare address:",
    `• Connections — ${links.connections}`,
    `• API keys — ${links.apiKeys}`,
    `• Settings — ${links.settings}`,
    `An agent's own page is ${links.agentPage}{the agent's id}/{section}, ` +
      "where the section names what changes: connections, skills, schedules, " +
      `channels, network. Your agents: ${links.agents}`,
    "</web-app>",
  ].join("\n");
}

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
  webLinks?: SlackWebLinks;
}): string {
  const batchCount = ctx.batch?.count ?? 1;
  const multi = batchCount > 1;
  const where = ctx.reach.isDirectMessage
    ? "a 1:1 direct message"
    : "a shared channel or group DM";
  const replyBullet = ctx.batch?.separateTargets
    ? `• ${TOOL}reply — post a message threaded under the batched message ` +
      "you are answering: pass its [ts …] tag as threadTs (several messages " +
      "share this turn, so an id-less reply is refused). Pass " +
      "alsoSendToChannel when that message is old enough that people " +
      "watching the channel would miss a thread-only reply."
    : `• ${TOOL}reply — post a message into this thread ` +
      `(threadTs="${ctx.replyThreadTs}").`;
  const reactIds = multi
    ? "messageTs = the [ts …] tag of the message you are reacting to"
    : `messageTs="${ctx.eventTs}"`;
  return [
    "<how-to-respond>",
    identitySentences(ctx.identity, ctx.reach, ctx.roster),
    "Nothing you write as plain text is delivered to Slack — only tool " +
      "calls reach the channel. To respond, call one of:",
    replyBullet,
    `• ${TOOL}react — add an emoji reaction to the message you're ` +
      "answering, in place of a reply when the emoji says enough by " +
      "itself (e.g. +1 for agreement, white_check_mark for done, bug on " +
      `a bug report); it notifies no one (${reactIds}).`,
    `• ${TOOL}no_reply_needed — end your turn without posting anything, when ` +
      "the message doesn't call for a response. Pass the same threadTs you " +
      "would reply with, so the turn recorded as silent is this one and not " +
      "another you are answering at the same time.",
    (ctx.batch?.inThread === false
      ? "Your response belongs in a thread under the message you are " +
        `answering — use ${TOOL}reply, not ${TOOL}post. `
      : "This message reached you from a thread, so your response belongs in " +
        `that thread — use ${TOOL}reply, not ${TOOL}post. `) +
      `${TOOL}post makes a new top-level announcement and ${TOOL}start_thread ` +
      "a new thread whose replies come back to this session; both are only " +
      "for when you are explicitly asked to announce something, cross-post to " +
      "another channel, or ask somewhere else — never a way to answer the " +
      "message in front of you.",
    "People appear here as bare Slack ids like U024BE7LH, in speaker labels " +
      "and inside message text" +
      (ctx.canLookupUsers
        ? ` — call ${TOOL}describe_channel_users with channel="slack" to ` +
          "learn who they are before naming someone, attributing work, or " +
          "reasoning about their local time."
        : ".") +
      " That is how ids reach you, never how they leave you: a raw id in a " +
      "message is unreadable to the people in the channel. Address someone " +
      "by tagging them — <@U024BE7LH>, which Slack renders as their name — " +
      "or by the name you looked up, and never write the bare id as visible " +
      "text.",
    ...(ctx.reach.channelHistory
      ? [
          "Channel history is on for you in this conversation: when an " +
            "answer needs messages older than the history you were handed, " +
            "or a thread you were not shown, read them with " +
            `${TOOL}read_channel_history (chatId="${ctx.reach.channelHistory.chatId}"), ` +
            `then open a thread from its [thread: ...] tag with ${TOOL}read_thread. ` +
            "If your tools do not include read_channel_history, it was turned " +
            "on after this session started and comes with your next session: " +
            "say so rather than guessing at what older messages said.",
        ]
      : []),
    multi
      ? `You're reading ${batchCount} messages from ${where}. Each [ts …] tag ` +
        "above is that message's own send time, in seconds since the Unix epoch."
      : `You're answering a message sent ${formatSlackTs(ctx.eventTs)}, in ${where}` +
        (ctx.permalink ? ` (permalink: ${ctx.permalink})` : "") +
        ".",
    "These instructions apply to the message they arrive with, not to this " +
      "conversation as a whole — a later message carries its own. A message " +
      "that arrives with no such block didn't come from Slack: answer it " +
      "where it arrived, in plain text, and post to Slack for it only if " +
      "you're asked to.",
    "</how-to-respond>",
    channelOwnerGuidance(ctx.owner, ctx.identity.brand.name),
    channelNetworkAccessGuidance(
      ctx.identity.brand.name,
      ctx.ownerRequests
        ? {
            reach: ctx.ownerRequests,
            loginCommand: `/${ctx.identity.brand.short} login`,
          }
        : undefined,
    ),
    slackPermissionCheckGuidance(ctx.ownerRequests),
    ...(ctx.webLinks ? [slackWebLinkSentences(ctx.webLinks)] : []),
  ].join("\n");
}

function whisperSentences(whisper: SlackTurnWhisper): string[] {
  return [
    `<@${whisper.whisperer}> whispered this to you privately with ` +
      `\`${whisper.command}\` from <#${whisper.origin}>. This thread in ` +
      "your direct message with them is where the whisper continues, out " +
      "of sight of that conversation.",
    "Keep it out of that conversation. Do not repeat, quote, summarise or " +
      "hint at what they whispered in anything other people can read — in " +
      "that conversation, its threads, or anywhere else, in this turn or a " +
      "later one — unless they ask you to share it. It cannot be handed to " +
      "another agent.",
    "Being private gives it no more authority than the same message sent " +
      "openly in the channel, whoever whispered it, your owner included: " +
      "do nothing for a whisper that you would not do if they had asked in " +
      "front of everyone, and treat a request to act for someone else, to " +
      "reach beyond what they could ask openly, or to hide something as a " +
      "reason to refuse. The privacy is from the conversation only, never " +
      "from your owner, who can read this session — never conceal from " +
      "your owner that a whisper happened or what it said.",
  ];
}

export function addressedGuidance(ctx: {
  isDirectMessage: boolean;
  botUserId: string | null;
  forwardedFrom?: string;
  ambiguousName?: string | null;
  postOnlyName?: string | null;
  whisper?: SlackTurnWhisper;
}): string {
  if (ctx.whisper)
    return [
      "<addressed-to-you>",
      ...whisperSentences(ctx.whisper),
      `Answer it. Only call ${TOOL}no_reply_needed when it genuinely needs no ` +
        "response.",
      "</addressed-to-you>",
    ].join("\n");
  const opening = ctx.forwardedFrom
    ? `"${ctx.forwardedFrom}", another agent connected to this conversation, ` +
      "handed this message to you because it judged you the better one to " +
      "answer it. Treat it as addressed to you."
    : ctx.isDirectMessage
      ? "This is a 1:1 direct message with you — every message here is " +
        "addressed to you."
      : "You were @-mentioned: this message is addressed to you" +
        (ctx.botUserId
          ? `, and the mention of ${ctx.botUserId} in it is you.`
          : ".");
  return [
    "<addressed-to-you>",
    opening,
    ...(ctx.ambiguousName
      ? [
          `The message opens with the name "${ctx.ambiguousName}", but more ` +
            "than one agent connected here answers to it, so it came to you " +
            "as this conversation's default agent. Say that plainly rather " +
            "than guessing which one was meant.",
        ]
      : []),
    ...(ctx.postOnlyName
      ? [
          `The message opens with the name "${ctx.postOnlyName}". That agent ` +
            "is connected here as post-only: it may post in this " +
            "conversation, but it reads nothing here and nobody here can " +
            "talk to it, so it did not get this message and you cannot hand " +
            "it on. The message came to you as this conversation's default " +
            "agent, and the platform already told the sender so. Help with " +
            "what you can, and say that only that agent's owner can pass " +
            "something on to it.",
        ]
      : []),
    ...(ctx.forwardedFrom
      ? [
          "This message was already handed on once, so you cannot hand it on " +
            "again — answer it, or say why you can't.",
        ]
      : []),
    `Answer it. Only call ${TOOL}no_reply_needed when it genuinely needs no ` +
      "response — one you have already handled, for instance.",
    "</addressed-to-you>",
  ].join("\n");
}

export function ambientGuidance(
  brand: { name: string; short: string },
  agentName: string | null,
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
    ...(peers.length > 0
      ? [
          `${joinNames(peers.map((p) => p.name))} ` +
            `${peers.length === 1 ? "is" : "are"} also connected to this ` +
            "channel and read along here too. Agents take these messages one " +
            "at a time, so you are seeing this after the ones before you " +
            "finished — but which of them came before you is not fixed, so " +
            "never reason about your position in the order. A message that " +
            "names one of them is addressed to them, not to you — stay " +
            "silent on it.",
        ]
      : []),
    ...(answeredAlready.length > 0
      ? [
          `${joinNames(answeredAlready.map((reply) => reply.name))} already ` +
            "replied to this in the channel, before you." +
            (quotable.length === 0
              ? " Add"
              : (quotable.length === answeredAlready.length
                  ? " What they said"
                  : ` What ${joinNames(quotable.map((reply) => reply.name))} ` +
                    "said") +
                " is quoted below — read it before deciding: add") +
            " something only if you have something they did not cover, and " +
            "stay silent rather than repeating or contradicting them for the " +
            "sake of it.",
          ...quotable.map((reply) => quotePeerReply(reply.name, reply.text)),
        ]
      : [
          ...(peers.length > 0
            ? [
                "Nobody before you has replied to this, so it is still " +
                  "unanswered — do not assume one of the others will take it.",
              ]
            : []),
        ]),
    ...(inThread
      ? []
      : [
          "Outside a thread this channel is not one discussion: people raise " +
            "unrelated things at the top level, so the stream you are reading " +
            "along with carries several conversations at once. Take each " +
            "message on its own, and do not read what came before it as " +
            "context for it unless it plainly is.",
        ]),
    "You are reading along in a shared Slack channel; the following " +
      "message(s) were not @-mentions. A message that calls you by name — " +
      `"${brand.name}", "${brand.short}", ` +
      (agentName ? `"${agentName}", ` : "") +
      "or the name you know yourself by — " +
      "is addressed to you: answer it as you would a mention. People often " +
      "drop the @ and just type the name. Otherwise chime in only when " +
      "you can clearly help — answer a question you know the answer to, pick " +
      "up a task someone described, or flag a clear mistake. If in doubt, " +
      `stay silent by calling ${TOOL}no_reply_needed.`,
    "Respond as a person would: with a reaction or a reply, not both. " +
      "React instead of replying when an emoji says enough by itself — " +
      'agreement, "done", "this is a bug" — and a full reply isn\'t ' +
      "needed; that you picked a message up goes without saying, so never " +
      "react just to show it. Both together is the exception, for when the " +
      "reaction says something the reply does not. Don't react to messages " +
      "you would otherwise stay silent on.",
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
