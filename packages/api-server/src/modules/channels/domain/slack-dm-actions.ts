import type { ChannelBlock } from "./channel-blocks.js";
import { cut, escapeMrkdwn, plainText } from "./owner-request-cards.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: what a person's own DM message may be, judged from
 * the raw Slack event before its text is flattened: `plain` is a fresh human
 * message whose whole content is the text, and `data` is everything else, such
 * as a forward, a file, an unfurl, a quoted block or a shape Slack has changed
 * under us. Only `plain` may carry a change request, so a paste, a share or an
 * unknown envelope can never be read as one. Unknown is `data`, because a shape
 * this module cannot name is one it cannot vouch for.
 */
export type SlackDmRawShape = "plain" | "data";

const PLAIN_SUBTYPES = new Set<string | undefined>([undefined]);

export function rawShapeOf(event: {
  subtype?: string;
  bot_id?: string;
  files?: unknown;
  attachments?: unknown;
  blocks?: unknown;
}): SlackDmRawShape {
  if (!PLAIN_SUBTYPES.has(event.subtype)) return "data";
  if (event.bot_id) return "data";
  if (Array.isArray(event.files) && event.files.length > 0) return "data";
  if (Array.isArray(event.attachments) && event.attachments.length > 0)
    return "data";
  if (event.blocks === undefined) return "plain";
  if (!Array.isArray(event.blocks)) return "data";
  for (const block of event.blocks) {
    const type = (block as { type?: unknown }).type;
    if (type === "rich_text") {
      if (!richTextIsPlain(block)) return "data";
      continue;
    }
    if (type === "section") {
      const text = (block as { text?: { text?: unknown } }).text;
      if (typeof text?.text === "string" && text.text.trim() !== "")
        return "data";
      continue;
    }
    return "data";
  }
  return "plain";
}

function richTextIsPlain(block: unknown): boolean {
  const elements = (block as { elements?: unknown }).elements;
  if (!Array.isArray(elements)) return false;
  for (const element of elements) {
    if ((element as { type?: unknown }).type !== "rich_text_section")
      return false;
    const children = (element as { elements?: unknown }).elements;
    if (!Array.isArray(children)) return false;
    for (const child of children) {
      const type = (child as { type?: unknown }).type;
      if (type === "text" || type === "emoji" || type === "user") continue;
      return false;
    }
  }
  return true;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the credentials the platform refuses to read,
 * store or echo in a proposal, recognised by their well-known shapes. This is a
 * detector, not a guarantee: a password pasted in another form is not
 * recognisable, which is why the DM tells the person to revoke what they sent.
 */
const CREDENTIAL_PATTERNS: readonly RegExp[] = [
  /xox[abpr]-[A-Za-z0-9-]{10,}/,
  /gh[pousr]_[A-Za-z0-9]{20,}/,
  /github_pat_[A-Za-z0-9_]{20,}/,
  /sk-[A-Za-z0-9-]{20,}/,
  /AKIA[0-9A-Z]{16}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
];

export function looksLikeCredential(text: string): boolean {
  return CREDENTIAL_PATTERNS.some((pattern) => pattern.test(text));
}

export const DM_PROPOSAL_METADATA = "slack_dm_proposal";
export const DM_PROPOSAL_CONFIRM_ACTION = "platform-dm-proposal-confirm";
export const DM_PROPOSAL_CANCEL_ACTION = "platform-dm-proposal-cancel";

export type DmProposalAnswer = "confirm" | "cancel";

export function dmProposalAnswerOf(actionId: string): DmProposalAnswer | null {
  if (actionId === DM_PROPOSAL_CONFIRM_ACTION) return "confirm";
  if (actionId === DM_PROPOSAL_CANCEL_ACTION) return "cancel";
  return null;
}

/* UNIT_BOUNDARY_DESCRIPTION: the longest agent name this path may put on a card
 * and in a channel notice; the ordinary name rule has no cap. */
export const DM_PROPOSAL_NAME_MAX = 80;
export const DM_PROPOSAL_PURPOSE_MAX = 280;

export interface ChannelAgentProposal {
  name: string;
  purpose: string;
  channelId: string;
  channelName: string;
  teamId: string;
  workspaceName: string | null;
  runsOn: string | null;
  /* UNIT_BOUNDARY_DESCRIPTION: the create defaults the card's promise rests on,
   * compared at the click so a change needs a new card. */
  defaults: string;
}

function where(proposal: ChannelAgentProposal): string {
  return proposal.workspaceName
    ? `#${proposal.channelName} in ${proposal.workspaceName}`
    : `#${proposal.channelName}`;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the card the platform posts in the owner's DM for
 * one create-an-agent proposal: the exact name, purpose and channel the create
 * would use, who will drive it and whose budget pays, the model it will run on,
 * and the two answers. Every variable is escaped and rendered literally, so no
 * name or purpose can become a link, a mention or a card of its own. The button
 * value is the row's opaque handle, a lookup key that authorizes nothing.
 */
export function channelAgentProposalCard(
  proposal: ChannelAgentProposal,
  handle: string,
): { text: string; blocks: ChannelBlock[] } {
  const name = cut(escapeMrkdwn(proposal.name), DM_PROPOSAL_NAME_MAX);
  const purpose = cut(escapeMrkdwn(proposal.purpose), DM_PROPOSAL_PURPOSE_MAX);
  const channel = cut(escapeMrkdwn(where(proposal)), 200);
  const runsOn = proposal.runsOn
    ? `It will run on ${escapeMrkdwn(cut(proposal.runsOn, 120))}.`
    : "It will run on your default for new agents.";
  const text =
    `Create an agent for #${escapeMrkdwn(cut(proposal.channelName, 80))}: ` +
    `${escapeMrkdwn(cut(proposal.name, DM_PROPOSAL_NAME_MAX))}. Confirm it here, or cancel.`;
  return {
    text,
    blocks: [
      {
        type: "section",
        text: { type: "mrkdwn", text: `*Create an agent for ${channel}*` },
      },
      {
        type: "section",
        fields: [
          { type: "mrkdwn", text: `*Name*\n${name}` },
          { type: "mrkdwn", text: `*Purpose*\n${purpose || "—"}` },
        ],
      },
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `Members of #${escapeMrkdwn(cut(proposal.channelName, 80))} will use this agent on your account and budget. ${runsOn}`,
        },
      },
      {
        type: "actions",
        elements: [
          {
            type: "button",
            action_id: DM_PROPOSAL_CONFIRM_ACTION,
            text: plainText("Confirm"),
            style: "primary",
            value: handle,
            accessibility_label: `Confirm: create the agent and connect it to #${cut(proposal.channelName, 40)}`,
          },
          {
            type: "button",
            action_id: DM_PROPOSAL_CANCEL_ACTION,
            text: plainText("Cancel"),
            value: handle,
            accessibility_label: "Cancel: create nothing",
          },
        ],
      },
      {
        type: "context",
        elements: [
          {
            type: "plain_text",
            text: "Nothing changes until you press Confirm. This offer expires in ten minutes.",
          },
        ],
      },
    ],
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the card after an answer, with no button left on
 * it: what happened, in the same literal text, and nothing of the request's
 * free text beyond the name and channel the card already showed. */
export function channelAgentProposalOutcomeCard(outcome: {
  answer: DmProposalAnswer | "failed";
  name: string;
  channelName: string;
  reason: string | null;
}): { text: string; blocks: ChannelBlock[] } {
  const name = cut(escapeMrkdwn(outcome.name), DM_PROPOSAL_NAME_MAX);
  const channel = `#${escapeMrkdwn(cut(outcome.channelName, 80))}`;
  const headline =
    outcome.answer === "confirm"
      ? `Created *${name}* and connected it to ${channel}.`
      : outcome.answer === "cancel"
        ? `Cancelled. *${name}* was not created and ${channel} is unchanged.`
        : `Nothing was created. ${outcome.reason ?? "This offer no longer applies."}`;
  const text =
    outcome.answer === "confirm"
      ? `Created ${outcome.name} and connected it to ${channel}.`
      : outcome.answer === "cancel"
        ? `Cancelled: ${outcome.name} was not created.`
        : `Nothing was created. ${outcome.reason ?? "This offer no longer applies."}`;
  return {
    text,
    blocks: [{ type: "section", text: { type: "mrkdwn", text: headline } }],
  };
}
