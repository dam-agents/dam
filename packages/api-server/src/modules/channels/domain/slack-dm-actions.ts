import { createHash } from "node:crypto";
import { isNativeSubagentSetting } from "agent-runtime-api";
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
  /* UNIT_BOUNDARY_DESCRIPTION: the settings the chosen profile runs on, not the
   * pair a create happens to carry, so a profile that asks before a tool keeps
   * that in the plan; the create verifies them before anything is shared. */
  settings: Record<string, string> | null;
  providerConnectionId: string | null;
  /* UNIT_BOUNDARY_DESCRIPTION: every Connection the Agent is granted apart from
   * the platform's own as-self one, which every Agent holds and which gives no
   * owner access. A leftover Agent granted more than this is not bound. */
  connectionIds: string[];
  runsOn: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: the plan a named profile actually runs on. Its
 * settings live on the profile, not on the pair a create carries (which carries
 * none), so reading the pair would promise defaults the Agent never gets; the
 * owner's own values, when they chose no profile, are the pair's. */
export function dmCreatePlanOf(chosen: {
  profile: {
    id: string;
    settings: Record<string, string>;
    /* UNIT_BOUNDARY_DESCRIPTION: a profile may name a sub-agent of its own, and
     * this change has no way to promise that pairing on its card, so such a
     * profile is refused rather than run as its primary settings alone. */
    subagentModel?: string | null;
    subagentProviderTemplate?: string | null;
  } | null;
  pair: {
    harness: string;
    model: string;
    settings?: Record<string, string>;
  };
  connectionId: string | null;
}): DmCreatePlan | null {
  if (chosen.profile?.subagentModel || chosen.profile?.subagentProviderTemplate)
    return null;
  const settings = chosen.profile?.settings ?? chosen.pair.settings ?? null;
  return {
    profileId: chosen.profile?.id ?? null,
    harness: chosen.pair.harness,
    model: chosen.pair.model,
    settings: settings && Object.keys(settings).length > 0 ? settings : null,
    providerConnectionId: chosen.connectionId,
    connectionIds: chosen.connectionId ? [chosen.connectionId] : [],
    runsOn: [chosen.pair.harness, chosen.pair.model].filter(Boolean).join(" "),
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the settings a plan compares, without the keys a
 * harness derives for its own subagents: those are the platform's, not the
 * owner's chosen values, and a save writes them beside the plan's own. */
export function planSettingsKey(
  given: Record<string, string> | null | undefined,
): string {
  return JSON.stringify(
    Object.entries(given ?? {})
      .filter(([id]) => !isNativeSubagentSetting(id))
      .sort(),
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: whether a saved chat default is exactly the plan the
 * card promised — the harness, the model, the provider Connection and the
 * settings — read from the row that holds it. A create that could not save what
 * it was given still succeeds, so this is read back rather than assumed, and it
 * never asks a runtime that has not started yet. A model name is compared without
 * case, which is the only difference a save can make to it. */
export function savedPairMatches(saved: unknown, plan: DmCreatePlan): boolean {
  if (saved === null || typeof saved !== "object") return false;
  const pair = saved as {
    harness?: unknown;
    model?: unknown;
    provider?: unknown;
    settings?: unknown;
  };
  return (
    pair.harness === plan.harness &&
    typeof pair.model === "string" &&
    pair.model.toLowerCase() === plan.model.toLowerCase() &&
    (pair.provider ?? null) === plan.providerConnectionId &&
    planSettingsKey(pair.settings as Record<string, string> | undefined) ===
      planSettingsKey(plan.settings)
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: whether a create persisted exactly the plan the card
 * promised and nothing wider: its saved pair and its granted Connections. Every
 * promised Connection must be held; an extra one is refused here and, at the
 * binding transaction, unless it is the platform's ordinary as-self grant. */
export function persistedMatchesPlan(input: {
  plan: DmCreatePlan;
  savedPair: unknown;
  grantedConnectionIds: readonly string[];
}): boolean {
  return (
    savedPairMatches(input.savedPair, input.plan) &&
    input.plan.connectionIds.every((id) =>
      input.grantedConnectionIds.includes(id),
    )
  );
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
        connectionIds: [...plan.connectionIds].sort(),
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

/* UNIT_BOUNDARY_DESCRIPTION: whether a block action is one click on one platform
 * card: a button, in the workspace that delivered it, in one channel, about the
 * very message its container names, on a message rather than an ephemeral copy.
 * Every fact must be stated and agree, so a payload that leaves one out — or that
 * contradicts itself — is not a click on a card at all. */
export function isOwnProposalClick(input: {
  actionType: string;
  channelId: string | undefined;
  contextTeamId: string | undefined;
  bodyTeamId: string | undefined;
  messageTs: unknown;
  container:
    | {
        type?: unknown;
        channel_id?: unknown;
        message_ts?: unknown;
        is_ephemeral?: unknown;
      }
    | undefined;
}): boolean {
  const { container } = input;
  return (
    input.actionType === "button" &&
    typeof input.channelId === "string" &&
    input.channelId !== "" &&
    typeof input.contextTeamId === "string" &&
    (input.bodyTeamId === undefined ||
      input.bodyTeamId === input.contextTeamId) &&
    container !== undefined &&
    container.type === "message" &&
    container.channel_id === input.channelId &&
    typeof container.message_ts === "string" &&
    container.message_ts !== "" &&
    typeof input.messageTs === "string" &&
    input.messageTs !== "" &&
    container.message_ts === input.messageTs &&
    container.is_ephemeral !== true
  );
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
  /* UNIT_BOUNDARY_DESCRIPTION: the destination as ids as well as names, since a
   * channel or a workspace can be renamed under a card that only said `#name`. */
  const where = `${channel} (${proposal.channelId}) in ${
    proposal.workspaceName ?? proposal.teamId
  } (${proposal.teamId})`;
  const connection = proposal.plan.providerConnectionId ?? "none";
  const audience =
    `Members of ${channel} will use this agent on your account and budget. ` +
    `It will run on ${proposal.plan.runsOn}, on the Connection ${connection}, ` +
    "and holds no other Connection of yours besides the platform's own.";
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
          plainField("Connection", connection),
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
  answer: DmProposalAnswer | "failed" | "not-connected" | "check";
  name: string;
  channelName: string;
  reason: string | null;
  agentUrl?: string | null;
}): { text: string; blocks: ChannelBlock[] } {
  const name = `"${outcome.name}"`;
  const channel = `#${outcome.channelName}`;
  const link = outcome.agentUrl ? ` Check it: ${outcome.agentUrl}` : "";
  const headline =
    outcome.answer === "confirm"
      ? `Created the agent ${name} and connected it to ${channel}.`
      : outcome.answer === "cancel"
        ? `Cancelled. The agent ${name} was not created and ${channel} is unchanged.`
        : outcome.answer === "not-connected"
          ? `Created the agent ${name}, but it is not connected to ${channel}. Connect it in the web app.${link}`
          : outcome.answer === "check"
            ? `This offer stopped before it finished, so check the agent in the web app: ${name} for ${channel}.${link}`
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

/* UNIT_BOUNDARY_DESCRIPTION: what a channel is told when an Agent joins it, as
 * a platform notice rather than an Agent's own post: the Agent's name as the
 * person approved it sits in a `plain_text` block, the owner's mention is the
 * only markup the platform builds, and the usage line is `plain_text` too because
 * it repeats the name. The fallback Slack shows when blocks cannot render names
 * nobody, so nothing the DM chose is ever rendered as Slack markup. */
export function channelJoinNotice(args: {
  agentName: string;
  ownerSlackUserId: string;
  isDefault: boolean;
  defaultAgentName: string | null;
  brand: { name: string; short: string };
}): { fallback: string; blocks: ChannelBlock[] } {
  const usage = args.isDefault
    ? `Send @${args.brand.name} to talk to it.`
    : [
        `Send @${args.brand.name} ${args.agentName} to talk to it.`,
        args.defaultAgentName
          ? ` @${args.brand.name} with no name goes to ${args.defaultAgentName}, the default agent here.`
          : "",
      ].join("");
  return {
    fallback:
      "This channel is now connected to an agent owned by the person mentioned below. Everyone here can use it.",
    blocks: [
      { type: "section", text: { type: "plain_text", text: args.agentName } },
      {
        type: "section",
        text: {
          type: "mrkdwn",
          text: `is now connected to this channel, owned by <@${args.ownerSlackUserId}>. Everyone here can use it.`,
        },
      },
      { type: "section", text: { type: "plain_text", text: usage } },
    ],
  };
}
