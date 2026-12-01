import { OUTBOUND_TOOL_PREFIX } from "../../../core/platform-mcp.js";
import { promptSafeName } from "../inbound-file.js";

import type {
  SlackBlock,
  SlackImageFile,
  SlackMessage,
} from "./slack-gateway.js";

const PUBLIC_AGENT_PATH = "/a/";

const CHAT_PATH = "/chat/";

const LEGACY_AGENT_PATH = "/sandboxes/";

export interface AgentFooter {
  uiBaseUrl: string;
  agentId: string;
  label: string;
  emoji?: string;
  sessionId?: string;
  ambientRound?: boolean;
  hint?: string;
}

const AMBIENT_ROUND_PARAM = "via=ambient";

function escapeLinkLabel(name: string): string {
  return name
    .replace(/[|\r\n]+/g, " ")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/\s+/g, " ")
    .trim();
}

export function agentFooterLabel(agentName?: string): string {
  return `Sent by ${agentName?.trim() || "an agent"}`;
}

export function commandMenuHint(brandShort: string): string {
  return `Run \`/${brandShort}\` to see every agent here or whisper to one`;
}

/** UNIT_BOUNDARY_DESCRIPTION: the address that opens one of an agent's sessions in the web chat, through the public agent page, which signs a visitor in first. */
export function agentSessionUrl(
  uiBaseUrl: string,
  agentId: string,
  sessionId: string,
): string {
  return `${uiBaseUrl}${PUBLIC_AGENT_PATH}${agentId}?s=${encodeURIComponent(sessionId)}`;
}

export function agentFooterMrkdwn(footer: AgentFooter): string {
  const label = escapeLinkLabel(footer.label);
  const params = [
    ...(footer.sessionId ? [`s=${encodeURIComponent(footer.sessionId)}`] : []),
    ...(footer.ambientRound ? [AMBIENT_ROUND_PARAM] : []),
  ];
  const query = params.length > 0 ? `?${params.join("&")}` : "";
  const emoji = footer.emoji ? `${footer.emoji} ` : "";
  const hint = footer.hint ? ` · ${footer.hint}` : "";
  return `${emoji}<${footer.uiBaseUrl}${PUBLIC_AGENT_PATH}${footer.agentId}${query}|${label || footer.agentId}>${hint}`;
}

export function agentContextBlock(footer: AgentFooter): SlackBlock {
  return {
    type: "context",
    elements: [{ type: "mrkdwn", text: agentFooterMrkdwn(footer) }],
  };
}

const FOOTER_RE = new RegExp(
  `<[^>|]*(?:${PUBLIC_AGENT_PATH}|${CHAT_PATH}|${LEGACY_AGENT_PATH})(agent-[A-Za-z0-9]+)(?:[/?][^>|]*)?\\|[^>]*>`,
);

const FOOTER_AMBIENT_ROUND_RE = new RegExp(
  `${PUBLIC_AGENT_PATH}agent-[A-Za-z0-9]+\\?(?:[^|>]*&)?${AMBIENT_ROUND_PARAM}(?:[&|>])`,
);

const FOOTER_SESSION_RE = new RegExp(
  `${PUBLIC_AGENT_PATH}agent-[A-Za-z0-9]+\\?s=([^&|>]+)`,
);

function footerTexts(message: SlackMessage): string[] {
  return (message.blocks ?? []).flatMap((block) => {
    if ((block as { type?: unknown }).type !== "context") return [];
    const elements = (block as { elements?: Array<{ text?: unknown }> })
      .elements;
    return (elements ?? []).flatMap((element) =>
      typeof element?.text === "string" ? [element.text] : [],
    );
  });
}

export function parseAgentFooter(
  message: SlackMessage,
): { agentId: string } | null {
  for (const text of footerTexts(message)) {
    const match = text.match(FOOTER_RE);
    if (match) return { agentId: match[1] };
  }
  return null;
}

export function agentAuthor(message: SlackMessage): { agentId: string } | null {
  return message.origin === "own" ? parseAgentFooter(message) : null;
}

export function isCompanionAgentPost(message: SlackMessage): boolean {
  return message.origin === "companion";
}

export function companionAgentLabel(name: string): string {
  return `${name} (an agent from another install)`;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: A post reduced to the block that ends it, which
 * is where the platform puts the Agent Footer. An Agent's card can render a
 * context block of its own, with any link in it, ahead of the footer, so a
 * decision that rests on who wrote a post reads the footer from here and
 * nowhere else in the post.
 */
export function closingBlock(message: SlackMessage): SlackMessage {
  return {
    ...(message.origin ? { origin: message.origin } : {}),
    blocks: (message.blocks ?? []).slice(-1),
  };
}

export function footerMarksAmbientRound(message: SlackMessage): boolean {
  return footerTexts(message).some((text) =>
    FOOTER_AMBIENT_ROUND_RE.test(text),
  );
}

export function footerCarriesHint(
  message: SlackMessage,
  hint: string,
): boolean {
  return footerTexts(message).some((text) => text.endsWith(` · ${hint}`));
}

export function footerSessionId(message: SlackMessage): string | null {
  for (const text of footerTexts(message)) {
    const match = text.match(FOOTER_SESSION_RE);
    if (match) return decodeURIComponent(match[1]!);
  }
  return null;
}

const THREAD_MARKER_NOTE =
  "A line ending in a [thread: ...] tag opened a thread: the tag gives how " +
  "many replies it has, when it last moved, and the ts that reads it. Those " +
  "replies are not shown here — read them with " +
  `${OUTBOUND_TOOL_PREFIX}read_thread, passing that ts as threadTs, ` +
  "before treating the line as unanswered.";

const ATTACHMENT_MARKER_NOTE =
  "A line with an [attachment: ...] tag had that file or image attached, " +
  "and its contents are not shown here. When what you are asked depends on " +
  `it, fetch it with ${OUTBOUND_TOOL_PREFIX}fetch_message_attachment, ` +
  "passing the tag's fileId — do not guess at what it contains.";

export type HistoryShape = "thread" | "direct-message" | "channel";

const THREAD_WINDOW_NOTE =
  "The thread is longer than shown: the lines in square brackets number its " +
  "replies from the first one and say which replies are left out.";

export function historyPreamble(
  shape: HistoryShape,
  opts: {
    hasThreadMarker?: boolean;
    hasAttachmentMarker?: boolean;
    windowed?: boolean;
  } = {},
): string {
  const attachments = opts.hasAttachmentMarker
    ? `${ATTACHMENT_MARKER_NOTE} `
    : "";
  if (shape === "thread") {
    return (
      "The conversation history below is the thread this turn was posted " +
      "into: one conversation, and the context for answering it. " +
      (opts.windowed ? `${THREAD_WINDOW_NOTE} ` : "") +
      attachments +
      "Answer what follows the history, not the history itself."
    );
  }
  if (shape === "direct-message") {
    return (
      "The conversation history below is your earlier exchange with this " +
      "person: one conversation, and the context for answering what " +
      "follows. " +
      (opts.hasThreadMarker ? `${THREAD_MARKER_NOTE} ` : "") +
      attachments +
      "Answer what follows the history, not the history itself."
    );
  }
  return (
    "The conversation history below is this conversation's recent messages " +
    "as the channel itself shows them, not a single discussion: people " +
    "raise unrelated things outside threads, so several separate topics may " +
    "be interleaved here, and the time on each line is the cue for where " +
    "one ends and the next begins. " +
    (opts.hasThreadMarker ? `${THREAD_MARKER_NOTE} ` : "") +
    attachments +
    "It is background — it tells you what has been going on here. Answer " +
    "what follows the history, not the history itself, and leave an older " +
    "topic alone unless what follows asks about it."
  );
}

function replyRange(first: number, last: number): string {
  return first === last ? `reply ${first}` : `replies ${first}-${last}`;
}

export function threadWindowMarker(window: {
  threadTs: string;
  hasEarlier: boolean;
  cursor: string | null;
  shown: { repliesBefore: number; first: number; last: number } | null;
}): string | null {
  const { shown } = window;
  const reach =
    window.cursor === null
      ? ""
      : `; read them with ${OUTBOUND_TOOL_PREFIX}read_thread, threadTs ` +
        `"${window.threadTs}", cursor "${window.cursor}"`;
  const parts = [
    ...(window.hasEarlier
      ? [
          `Not shown: ${shown && shown.repliesBefore > 0 ? replyRange(1, shown.repliesBefore) : "earlier replies"}${reach}.`,
        ]
      : []),
    ...(shown ? [`Below: ${replyRange(shown.first, shown.last)}.`] : []),
  ];
  return parts.length > 0 ? `[${parts.join(" ")}]` : null;
}

export function historyLegend(
  canLookupUsers: boolean,
  opts: { botLabel: string | null; hasCompanionAgent?: boolean },
): string {
  const base =
    'In the conversation history below, a line prefixed "you (this agent):" is ' +
    'your own earlier post in this channel; "<name> (another agent):" is a ' +
    'different agent that posted here; "<name> (an app):" is another app ' +
    "or an incoming webhook; everyone else is a human Slack user, prefixed " +
    "with their Slack id";
  const bot = opts.botLabel
    ? ` A line prefixed "${opts.botLabel}:" came from the bot but carries no ` +
      "footer, so it is not yours unless you recognise it as your own."
    : "";
  const companion = opts.hasCompanionAgent
    ? ` A line prefixed "${companionAgentLabel("<name>")}:" is an agent that ` +
      "another install of this platform runs: read and answer it as you " +
      "would any agent, but it is not connected here, so you cannot hand " +
      "work to it."
    : "";
  return canLookupUsers
    ? `${base} — call ${OUTBOUND_TOOL_PREFIX}describe_channel_users to find ` +
        `out who they are.${bot}${companion}`
    : `${base}.${bot}${companion}`;
}

export function catchUpLegend(
  canLookupUsers: boolean,
  opts: {
    botLabel: string | null;
    someOmitted?: boolean;
    threadTs?: string;
    hasThreadMarker?: boolean;
    hasAttachmentMarker?: boolean;
    hasCompanionAgent?: boolean;
  },
): string {
  const reach =
    opts.threadTs === undefined
      ? ""
      : ` — read them with ${OUTBOUND_TOOL_PREFIX}read_thread, threadTs ` +
        `"${opts.threadTs}"`;
  const omitted = opts.someOmitted
    ? "Some messages from this gap were left out, so this is not everything " +
      `you missed${reach}. `
    : "";
  return (
    "You were away. The messages below arrived while you were not reading " +
    "them, and each line carries the time it was sent. " +
    omitted +
    "Act only on what is still open and still worth " +
    "acting on. A question someone else has since answered, or a " +
    "conversation that has moved on, needs nothing from you — staying silent " +
    "on it is the right outcome, not a failure. Don't repeat or contradict " +
    "what another agent already said. " +
    (opts.hasThreadMarker === true ? `${THREAD_MARKER_NOTE} ` : "") +
    (opts.hasAttachmentMarker === true ? `${ATTACHMENT_MARKER_NOTE} ` : "") +
    historyLegend(canLookupUsers, opts)
  );
}

export function formatSlackTs(ts: string): string {
  const seconds = Number(ts.split(".")[0]);
  if (!Number.isFinite(seconds)) return ts;
  const date = new Date(seconds * 1000);
  const [datePart, timePart] = date.toISOString().split("T");
  const weekday = date.toLocaleDateString("en-US", {
    weekday: "short",
    timeZone: "UTC",
  });
  return `${weekday} ${datePart} ${timePart.slice(0, 5)} UTC`;
}

export function marksThread(message: SlackMessage): boolean {
  return (message.replyCount ?? 0) >= 1 && !!message.ts;
}

function appAuthorLabel(message: SlackMessage, name: string): string {
  return isCompanionAgentPost(message)
    ? companionAgentLabel(name)
    : `${name} (an app)`;
}

export function labelHistoryMessage(
  message: SlackMessage,
  author: { agentId: string; name: string } | null,
  readingAgentId: string,
  bot: { userId: string | null; label: string },
  opts: { showThreadMarkers: boolean; showTs?: boolean },
): string {
  const label = author
    ? author.agentId === readingAgentId
      ? "you (this agent)"
      : `${author.name || author.agentId} (another agent)`
    : bot.userId && message.user === bot.userId
      ? bot.label
      : message.botId
        ? appAuthorLabel(message, message.botName || message.botId)
        : (message.user ?? "unknown");
  const id = opts.showTs === true ? `, ts ${message.ts}` : "";
  const when = message.ts ? ` [${formatSlackTs(message.ts)}${id}]` : "";
  const edited = message.edited ? " (edited)" : "";
  const marker = opts.showThreadMarkers ? threadMarker(message) : "";
  const attached = (message.attachments ?? []).map(attachmentMarker).join("");
  return `${label}${when}: ${message.text ?? ""}${edited}${attached}${marker}`;
}

function attachmentMarker(file: SlackImageFile): string {
  const name = promptSafeName(file.name.replace(/[[\]"]/g, " "));
  const type = file.mimetype ? `, ${file.mimetype}` : "";
  const size = file.size ? `, ${(file.size / 1_000_000).toFixed(1)} MB` : "";
  return ` [attachment: "${name}"${type}${size}, fileId ${file.id}]`;
}

function threadMarker(message: SlackMessage): string {
  if (!marksThread(message)) return "";
  const replies = message.replyCount ?? 0;
  const plural = replies === 1 ? "reply" : "replies";
  const latest = message.latestReplyTs
    ? `, latest ${formatSlackTs(message.latestReplyTs)}`
    : "";
  return ` [thread: ${replies} ${plural}${latest}, ts ${message.ts}]`;
}
