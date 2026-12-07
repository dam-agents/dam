import { createHash } from "node:crypto";
import { agentNameSchema } from "api-server-api";
import type { ChannelBlock } from "./channel-blocks.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: what a person's own DM message may be, judged from
 * the raw Slack event before its text is flattened: `plain` is a fresh human
 * message whose whole content is the text, and `data` is everything else, such
 * as a forward, a file, an unfurl, a quoted block or a shape Slack has changed
 * under us. Only `plain` may carry a change request, so a paste, a share or an
 * unknown envelope can never be read as one. The parser is total and fails
 * closed: a shape it cannot name, a null where an object belongs, or a field of
 * the wrong type is `data`, never a guess.
 */
export type SlackDmRawShape = "plain" | "data";

const CHANNEL_REF = /^[CG][A-Z0-9]{2,}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function richTextIsPlain(block: unknown): boolean {
  if (!isRecord(block)) return false;
  const elements = block.elements;
  if (!Array.isArray(elements)) return false;
  for (const element of elements) {
    if (!isRecord(element) || element.type !== "rich_text_section")
      return false;
    const children = element.elements;
    if (!Array.isArray(children)) return false;
    for (const child of children) {
      if (!isRecord(child)) return false;
      const type = child.type;
      if (type === "text" || type === "emoji" || type === "user") continue;
      /* UNIT_BOUNDARY_DESCRIPTION: a channel Slack renders from a picker is
       * still the person's own words — the request names the channel there —
       * so a well-formed reference is allowed and anything else is data. */
      if (type === "channel" && typeof child.channel_id === "string") {
        if (CHANNEL_REF.test(child.channel_id)) continue;
        return false;
      }
      return false;
    }
  }
  return true;
}

function blockIsPlain(block: unknown): boolean {
  if (!isRecord(block)) return false;
  if (block.type === "rich_text") return richTextIsPlain(block);
  if (block.type !== "section") return false;
  if (block.fields !== undefined) return false;
  if (!isRecord(block.text)) return false;
  return block.text.text === undefined || block.text.text === "";
}

export function rawShapeOf(event: unknown): SlackDmRawShape {
  if (!isRecord(event)) return "data";
  if (event.subtype !== undefined) return "data";
  if (event.bot_id !== undefined || event.app_id !== undefined) return "data";
  for (const field of [event.files, event.attachments]) {
    if (field === undefined) continue;
    if (!Array.isArray(field)) return "data";
    if (field.length > 0) return "data";
  }
  if (event.blocks === undefined) return "plain";
  if (!Array.isArray(event.blocks)) return "data";
  return event.blocks.every(blockIsPlain) ? "plain" : "data";
}

/* UNIT_BOUNDARY_DESCRIPTION: the message's text reduced to what the proposal
 * was drawn from; an edit changes it, and a click re-reads the message and
 * compares, so a replaced text is never applied. */
export function revisionOf(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the credentials the platform refuses to read,
 * store or echo in a proposal, recognised by their well-known shapes, including
 * the API key this platform mints itself. This is a detector, not a guarantee:
 * a password pasted in another form is not recognisable, which is why the DM
 * tells the person to revoke what they sent.
 */
const CREDENTIAL_PATTERNS: readonly RegExp[] = [
  /xox[abpr]-[A-Za-z0-9-]{10,}/,
  /gh[pousr]_[A-Za-z0-9]{20,}/,
  /github_pat_[A-Za-z0-9_]{20,}/,
  /sk-[A-Za-z0-9-]{20,}/,
  /AKIA[0-9A-Z]{16}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  /* UNIT_BOUNDARY_DESCRIPTION: this platform's own key, `pk_` and 32 random
   * bytes in base64url; it is the one a leak here could still be spent on. */
  /pk_[A-Za-z0-9_-]{20,}/,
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

export type DmProposalRefusal =
  "name" | "name-too-long" | "purpose-too-long" | "channel" | "credential";

/* UNIT_BOUNDARY_DESCRIPTION: the longest agent name this path may put on a card
 * and in a channel notice; the ordinary name rule has no cap. A longer value is
 * refused whole, never cut, because a cut value is not what the person reads. */
export const DM_PROPOSAL_NAME_MAX = 80;
export const DM_PROPOSAL_PURPOSE_MAX = 280;

export interface ChannelAgentRequest {
  name: string;
  purpose: string;
  channelId: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: the closed input the tool may propose, checked
 * against the value as the person will read it, before any escaping or
 * rendering: a name or purpose that overflows is refused rather than shortened,
 * and a recognised credential is refused before it is stored, shown or echoed. */
export function validateChannelAgentRequest(input: {
  name: string;
  purpose: string;
  channelId: string;
}):
  | { ok: true; value: ChannelAgentRequest }
  | { ok: false; reason: DmProposalRefusal } {
  const name = input.name.trim();
  const purpose = input.purpose.trim();
  if (!agentNameSchema.safeParse(name).success)
    return { ok: false, reason: "name" };
  if ([...name].length > DM_PROPOSAL_NAME_MAX)
    return { ok: false, reason: "name-too-long" };
  if ([...purpose].length > DM_PROPOSAL_PURPOSE_MAX)
    return { ok: false, reason: "purpose-too-long" };
  if (!/^[CG][A-Z0-9]{2,}$/i.test(input.channelId))
    return { ok: false, reason: "channel" };
  if (looksLikeCredential(name) || looksLikeCredential(purpose))
    return { ok: false, reason: "credential" };
  return { ok: true, value: { name, purpose, channelId: input.channelId } };
}

/* UNIT_BOUNDARY_DESCRIPTION: the create plan the card promised, resolved from
 * the owner's defaults without creating anything and applied by the create
 * unchanged: the profile it came from, the harness, its model and settings, and
 * the provider Connection the Agent is granted. Its fingerprint is compared at
 * the click, so a default that moved needs a new card, and an unresolvable plan
 * is no plan at all. */
export interface DmCreatePlan {
  profileId: string | null;
  harness: string;
  model: string;
  settings: Record<string, string> | null;
  providerConnectionId: string | null;
  runsOn: string;
}

export function planFingerprint(plan: DmCreatePlan | null): string {
  if (!plan) return "";
  return createHash("sha256")
    .update(
      JSON.stringify({
        profileId: plan.profileId,
        harness: plan.harness,
        model: plan.model,
        settings: plan.settings,
        providerConnectionId: plan.providerConnectionId,
      }),
    )
    .digest("hex");
}

export interface ChannelAgentProposal {
  name: string;
  purpose: string;
  channelId: string;
  channelName: string;
  teamId: string;
  workspaceName: string | null;
  plan: DmCreatePlan;
  planFingerprint: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: text that Slack shows as typed and nothing else:
 * the three entities Slack reads as markup are escaped, and the characters it
 * reads as formatting are escaped too, so a name, a purpose or a workspace can
 * never become bold, a link, a mention or a card of its own. */
export function literalMrkdwn(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replace(/[*_~`]/g, (char) => `\\${char}`);
}

/* UNIT_BOUNDARY_DESCRIPTION: a labelled value Slack shows as typed. `plain_text`
 * is the only field that renders no markup at all, so a name or purpose holding
 * `*`, `<` or `&` cannot format, link or mention anything. */
function plainField(label: string, value: string) {
  return { type: "plain_text" as const, text: `${label}\n${value}` };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the card the platform posts in the owner's DM for
 * one create-an-agent proposal: the exact name, purpose and channel the create
 * would use, who will drive it and whose budget pays, the plan it runs on, and
 * the two answers. Every variable is a `plain_text` field holding the whole value
 * it was validated as, and the fallback text is literal too, so nothing in it can
 * format, link or mention. The buttons say fixed short words and the name lives
 * in the body. Their value is the row's opaque handle, a lookup key that
 * authorizes nothing.
 */
export function channelAgentProposalCard(
  proposal: ChannelAgentProposal,
  handle: string,
): { text: string; blocks: ChannelBlock[] } {
  const channel = `#${proposal.channelName}`;
  const where = proposal.workspaceName
    ? `${channel} in ${proposal.workspaceName}`
    : channel;
  const audience =
    `Members of ${channel} will use this agent on your account and budget. ` +
    `It will run on ${proposal.plan.runsOn}.`;
  const text = literalMrkdwn(
    [
      `Create the agent "${proposal.name}" for ${where}.`,
      `Purpose: ${proposal.purpose || "none given"}.`,
      audience,
      "Choose Create agent to create it, or Cancel to create nothing.",
    ].join(" "),
  );
  return {
    text,
    blocks: [
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: "*Create an agent*\nThe exact change, shown as you will get it.",
        },
      },
      {
        type: "section",
        fields: [
          plainField("Name", proposal.name),
          plainField("Purpose", proposal.purpose || "—"),
        ],
      },
      {
        type: "section",
        fields: [
          plainField("Channel", where),
          plainField("Runs on", proposal.plan.runsOn),
        ],
      },
      {
        type: "section",
        text: { type: "mrkdwn", text: literalMrkdwn(audience) },
      },
      {
        type: "actions",
        elements: [
          {
            type: "button",
            action_id: DM_PROPOSAL_CONFIRM_ACTION,
            text: { type: "plain_text", text: "Create agent" },
            style: "primary",
            value: handle,
          },
          {
            type: "button",
            action_id: DM_PROPOSAL_CANCEL_ACTION,
            text: { type: "plain_text", text: "Cancel" },
            value: handle,
          },
        ],
      },
      {
        type: "context",
        elements: [
          {
            type: "plain_text",
            text: "Nothing changes until you choose Create agent. This offer expires in ten minutes.",
          },
        ],
      },
    ],
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the card after an answer, with no button left on it:
 * what happened, in the same literal text. A change that was created but could
 * not be connected says so and links the agent's page, where its owner finishes
 * it; nothing is ever deleted and no outcome claims that nothing was created when
 * an agent may exist. */
export function channelAgentProposalOutcomeCard(outcome: {
  answer: DmProposalAnswer | "failed" | "not-connected";
  name: string;
  channelName: string;
  reason: string | null;
  agentUrl?: string | null;
}): { text: string; blocks: ChannelBlock[] } {
  const name = `"${outcome.name}"`;
  const channel = `#${outcome.channelName}`;
  const link = outcome.agentUrl ? ` Connect it: ${outcome.agentUrl}` : "";
  const headline =
    outcome.answer === "confirm"
      ? `Created the agent ${name} and connected it to ${channel}.`
      : outcome.answer === "cancel"
        ? `Cancelled. The agent ${name} was not created and ${channel} is unchanged.`
        : outcome.answer === "not-connected"
          ? `Created the agent ${name}, but it is not connected to ${channel}.${link}`
          : `Nothing was created. ${outcome.reason ?? "This offer no longer applies."}`;
  return {
    text: literalMrkdwn(headline),
    blocks: [
      {
        type: "section",
        text: { type: "mrkdwn", text: literalMrkdwn(headline) },
      },
    ],
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: what a channel is told when an Agent joins it: the
 * agent's name as the person approved it, a mention of its owner that the
 * platform writes itself, and how to reach it. It carries nothing of the DM's
 * purpose, the name stays literal so it cannot format or mention, and the line
 * about a plain mention is true only when this agent is the conversation's
 * default, which the caller states by id. */
export function channelJoinNotice(args: {
  agentName: string;
  ownerSlackUserId: string;
  isDefault: boolean;
  defaultAgentName: string | null;
  brand: { name: string; short: string };
}): string {
  const name = `**${literalMrkdwn(args.agentName)}**`;
  const connected = `This channel is now connected to ${name}, owned by <@${args.ownerSlackUserId}>. Everyone here can use it.`;
  if (args.isDefault)
    return [
      connected,
      `Send \`@${literalMrkdwn(args.brand.name)}\` to talk to it.`,
    ].join("\n\n");
  const unnamed = args.defaultAgentName
    ? ` \`@${literalMrkdwn(args.brand.name)}\` with no name goes to ${literalMrkdwn(args.defaultAgentName)}, the default agent here.`
    : "";
  return [
    connected,
    `Send \`@${literalMrkdwn(args.brand.name)} ${literalMrkdwn(args.agentName)}\` to talk to it.${unnamed}`,
  ].join("\n\n");
}
