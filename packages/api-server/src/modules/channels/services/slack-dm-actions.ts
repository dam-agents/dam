import { randomBytes } from "node:crypto";
import { agentNameSchema } from "api-server-api";
import { getLogger } from "../../../core/logger.js";
import { securityLog } from "../../../core/security-log.js";
import {
  channelAgentProposalCard,
  channelAgentProposalOutcomeCard,
  DM_PROPOSAL_METADATA,
  DM_PROPOSAL_NAME_MAX,
  DM_PROPOSAL_PURPOSE_MAX,
  looksLikeCredential,
  type ChannelAgentProposal,
  type DmProposalAnswer,
} from "../domain/slack-dm-actions.js";
import { acceptDirectMessage } from "../domain/slack-dm-bridge.js";
import type { SlackGateway } from "../infrastructure/slack-gateway.js";
import {
  newProposalHandle,
  type SlackDmProposalRow,
  type SlackDmProposalsRepository,
} from "../infrastructure/slack-dm-proposals-repository.js";

/* UNIT_BOUNDARY_DESCRIPTION: how long a card may be answered and how long the
 * capability lives before the turn ends. Both are ten minutes, the window the
 * security review fixed: long enough for a person to read the card, short
 * enough that a stale offer cannot be clicked after the context changed. */
const OFFER_TTL_MS = 10 * 60 * 1000;

/* UNIT_BOUNDARY_DESCRIPTION: the anti-flooding window: at most three cards per
 * owner and DM in ten minutes, however many of them were replaced. */
const CARD_WINDOW_MS = 10 * 60 * 1000;
const CARDS_PER_WINDOW = 3;

/* UNIT_BOUNDARY_DESCRIPTION: how long a claim may sit before another delivery
 * of the same click may take it again. A claim is written before the create, so
 * a replica that dies mid-way leaves one behind; taking it again resumes the
 * same reserved agent instead of creating a second. */
const CLAIM_LEASE_MS = 2 * 60 * 1000;

export interface SlackDmActionsPorts {
  proposals: SlackDmProposalsRepository;
  gateway: () => Promise<SlackGateway | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: the install's mode and the owner's switch, the
   * one answer that gates the tool, the card and the click. */
  isOn: (ownerSub: string) => Promise<boolean>;
  /* UNIT_BOUNDARY_DESCRIPTION: the provisioning record, never a name, says
   * which Agent is the owner's assistant. */
  assistantOf: (ownerSub: string) => Promise<string | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: the Bridge's own fresh proof that the signed-in
   * account is this Slack person in this workspace, re-read at both ends. */
  ownsSlackAccount: (
    ownerSub: string,
    teamId: string,
    slackUserId: string,
  ) => Promise<boolean>;
  /* UNIT_BOUNDARY_DESCRIPTION: the live identity link of exactly this person in
   * exactly this workspace; a team-less or other-workspace link is no proof. */
  linkInTeam: (
    ownerSub: string,
    teamId: string,
    slackUserId: string,
  ) => Promise<boolean>;
  /* UNIT_BOUNDARY_DESCRIPTION: when the assistant's binding to this DM was
   * made, the fence a rebind or a reconnect moves. */
  bindingCreatedAt: (
    agentId: string,
    teamId: string,
    imId: string,
  ) => Promise<string | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: the create defaults as they stand now, with a
   * fingerprint the card's promise is compared against at the click. */
  defaults: (
    ownerSub: string,
  ) => Promise<{ fingerprint: string; runsOn: string | null }>;
  workspaceName: (teamId: string) => Promise<string | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: where a person manages Connections, the page a
   * refused credential is pointed at. */
  connectionsUrl: string;
  createAgent: (input: {
    ownerSub: string;
    agentId: string;
    name: string;
    purpose: string;
  }) => Promise<{ ok: true } | { ok: false; reason: string }>;
  /* UNIT_BOUNDARY_DESCRIPTION: binds the created Agent to the channel in the
   * pinned workspace the card named, applying no mode the card did not show.
   * `revoked` is the channel or the person no longer qualifying, which undoes
   * the create; any other failure leaves the Agent and reports itself. */
  bindChannel: (input: {
    ownerSub: string;
    agentId: string;
    teamId: string;
    channelId: string;
    slackUserId: string;
  }) => Promise<{ ok: true } | { ok: false; reason: "revoked" | "failed" }>;
  deleteAgent: (ownerSub: string, agentId: string) => Promise<void>;
  /* UNIT_BOUNDARY_DESCRIPTION: the join notice in the channel: the agent's
   * name, the owner's tag and the usage line, never the purpose or the DM's
   * words. */
  announceJoin: (input: {
    agentId: string;
    teamId: string;
    channelId: string;
    slackUserId: string;
  }) => Promise<void>;
}

export interface SlackDmActions {
  /* UNIT_BOUNDARY_DESCRIPTION: the capability one eligible DM turn carries, or
   * null when the turn is not eligible or the feature is off. */
  mintCapability(input: {
    ownerSub: string;
    agentId: string;
    teamId: string;
    imId: string;
    slackUserId: string;
    sourceTs: string;
    threadTs: string | null;
  }): Promise<string | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: the proposal tool's one entry: validates the
   * closed input, spends the capability, checks the channel with the pinned
   * workspace's bot token, posts the card and records its message. The answer is
   * the text the tool returns to the model. */
  propose(input: {
    agentId: string;
    capability: string;
    name: string;
    purpose: string;
    channelId: string;
  }): Promise<{ ok: true; text: string } | { ok: false; error: string }>;
  /* UNIT_BOUNDARY_DESCRIPTION: one click on a card: cancel needs no apply, and
   * confirm re-proves everything before the platform creates and binds, so a
   * changed channel, link, binding or default applies nothing. */
  redeem(input: {
    handle: string;
    teamId: string;
    imId: string;
    slackUserId: string;
    cardTs: string;
    answer: DmProposalAnswer;
  }): Promise<void>;
  /* UNIT_BOUNDARY_DESCRIPTION: an edit or a delete of the message a card was
   * proposed from cancels that card and spends its unused capability. */
  revokeSource(input: {
    agentId: string;
    imId: string;
    sourceTs: string;
  }): Promise<void>;
  expireTurn(capability: string): Promise<void>;
}

/* UNIT_BOUNDARY_DESCRIPTION: what the card says when nothing was applied, in
 * plain words, from the code the row stores; the code never reaches the person
 * and the sentence names no other person's data. */
const FAILURE_COPY: Record<string, string> = {
  changed:
    "It changed since this card was drawn, so ask me again to see the new one.",
  revoked:
    "The channel or your Slack account no longer allows this. Ask me again, or use the web app.",
  "name-taken": "That name is taken now, so ask me for another one.",
  "create-failed":
    "The agent could not be created. Try again, or use the web app.",
  "bind-failed":
    "The agent was created but the channel could not be connected. Try again.",
};

function newReservedAgentId(): string {
  return `agent-${randomBytes(8).toString("hex")}`;
}

export function createSlackDmActions(
  ports: SlackDmActionsPorts,
): SlackDmActions {
  async function channelCheck(input: {
    teamId: string;
    slackUserId: string;
    channelId: string;
  }): Promise<
    | { ok: true; channelName: string }
    | {
        ok: false;
        refusal: "not-a-channel" | "unavailable" | "bot-absent" | "user-absent";
      }
  > {
    const gw = await ports.gateway();
    if (!gw) return { ok: false, refusal: "unavailable" };
    let info;
    try {
      info = await gw.getConversationInfo(input.channelId, input.teamId);
    } catch {
      return { ok: false, refusal: "unavailable" };
    }
    if (info.kind !== "found") return { ok: false, refusal: "unavailable" };
    if (info.isDirectMessage || info.isGroupDirectMessage)
      return { ok: false, refusal: "not-a-channel" };
    if (info.isShared !== false || info.isArchived !== false)
      return { ok: false, refusal: "not-a-channel" };
    if (!info.isMember) return { ok: false, refusal: "bot-absent" };
    const members = await gw
      .listConversationMembers(input.channelId, input.teamId)
      .catch(() => null);
    if (members === null) return { ok: false, refusal: "unavailable" };
    if (!members.includes(input.slackUserId))
      return { ok: false, refusal: "user-absent" };
    return { ok: true, channelName: info.name ?? input.channelId };
  }

  function audit(
    event: string,
    fields: {
      ownerSub: string;
      agentId: string;
      slackUserId: string;
      teamId: string;
      imId: string;
      proposalId: string;
      outcome: string;
    },
  ): void {
    securityLog("info", event, {
      category: "channel",
      actor: null,
      actorKind: "external",
      surface: "slack",
      agentId: fields.agentId,
      result: ["applied", "cancelled", "proposed"].includes(fields.outcome)
        ? "success"
        : "failure",
      detail: {
        proposalId: fields.proposalId,
        ownerSub: fields.ownerSub,
        teamId: fields.teamId,
        imId: fields.imId,
        slackUserId: fields.slackUserId,
        outcome: fields.outcome,
      },
    });
  }

  async function redraw(
    row: SlackDmProposalRow,
    outcome: Parameters<typeof channelAgentProposalOutcomeCard>[0],
  ): Promise<void> {
    if (!row.cardTs || !row.change) return;
    const gw = await ports.gateway();
    if (!gw) return;
    const card = channelAgentProposalOutcomeCard(outcome);
    await gw
      .updateMessage({
        channel: row.imId,
        ts: row.cardTs,
        text: card.text,
        blocks: card.blocks,
        metadata: { eventType: DM_PROPOSAL_METADATA, payload: {} },
        teamId: row.teamId,
      })
      .catch((err: unknown) =>
        getLogger().warn(
          { proposalId: row.id, reason: String(err) },
          "slack.dm_actions.card_update_failed",
        ),
      );
  }

  async function revokeSources(
    rows: readonly SlackDmProposalRow[],
  ): Promise<void> {
    for (const row of rows)
      if (row.change)
        await redraw(row, {
          answer: "cancel",
          name: row.change.name,
          channelName: row.change.channelName,
          reason: null,
        });
  }

  return {
    async mintCapability(input) {
      if (!(await ports.isOn(input.ownerSub).catch(() => false))) return null;
      if ((await ports.assistantOf(input.ownerSub)) !== input.agentId)
        return null;
      /* UNIT_BOUNDARY_DESCRIPTION: the same three proofs the click re-reads: a
       * live identity link of exactly this person in this workspace, the
       * Bridge's fresh mailbox proof, and a conversation Slack still reports as
       * the 1:1 DM with that person. */
      if (
        !(await ports
          .linkInTeam(input.ownerSub, input.teamId, input.slackUserId)
          .catch(() => false)) ||
        !(await ports
          .ownsSlackAccount(input.ownerSub, input.teamId, input.slackUserId)
          .catch(() => false))
      )
        return null;
      const gw = await ports.gateway();
      if (!gw) return null;
      const conversation = await gw
        .getConversationInfo(input.imId, input.teamId)
        .catch(() => null);
      if (
        !conversation ||
        conversation.kind !== "found" ||
        acceptDirectMessage(conversation, input.slackUserId) !== null
      )
        return null;
      const bindingCreatedAt = await ports
        .bindingCreatedAt(input.agentId, input.teamId, input.imId)
        .catch(() => null);
      if (!bindingCreatedAt) return null;
      const row = await ports.proposals.mintCapability({
        ...input,
        bindingCreatedAt,
        expiresAt: new Date(Date.now() + OFFER_TTL_MS),
      });
      return row.id;
    },

    async propose(input) {
      const now = new Date();
      const row = await ports.proposals.byId(input.capability);
      if (
        !row ||
        row.kind !== "capability" ||
        row.status !== "open" ||
        row.agentId !== input.agentId ||
        row.expiresAt <= now
      )
        return {
          ok: false,
          error:
            "That offer is no longer open. Tell them to send the request in a new message.",
        };
      if (!(await ports.isOn(row.ownerSub).catch(() => false)))
        return {
          ok: false,
          error: "This is not available here. Point them to the web app.",
        };
      const name = input.name.trim();
      if (!agentNameSchema.safeParse(name).success || name.length === 0)
        return {
          ok: false,
          error: "That name cannot be used. Ask for another.",
        };
      if (name.length > DM_PROPOSAL_NAME_MAX)
        return {
          ok: false,
          error: `That name is too long: keep it to ${DM_PROPOSAL_NAME_MAX} characters.`,
        };
      const purpose = input.purpose.trim().slice(0, DM_PROPOSAL_PURPOSE_MAX);
      if (looksLikeCredential(name) || looksLikeCredential(purpose))
        return {
          ok: false,
          error: `That looks like a credential, so nothing was stored or shown. Tell them you will not use it, that they should revoke it, and link ${ports.connectionsUrl}.`,
        };
      if (!/^[CG][A-Z0-9]{2,}$/i.test(input.channelId))
        return {
          ok: false,
          error: "That is not a channel. Ask which channel.",
        };
      const check = await channelCheck({
        teamId: row.teamId,
        slackUserId: row.slackUserId,
        channelId: input.channelId,
      });
      if (!check.ok) {
        const copy: Record<typeof check.refusal, string> = {
          "not-a-channel":
            "An agent cannot be created for that conversation. Say so and offer the web app.",
          unavailable:
            "Slack did not confirm that channel, so nothing was proposed. Tell them to try again in a moment.",
          "bot-absent":
            "The app is not in that channel. Tell them to invite the app to the channel first, and ask for no confirmation.",
          "user-absent":
            "They are not a member of that channel, so no agent can be created for it there. Say so.",
        };
        return { ok: false, error: copy[check.refusal] };
      }
      if (
        !(await ports
          .ownsSlackAccount(row.ownerSub, row.teamId, row.slackUserId)
          .catch(() => false)) ||
        !(await ports
          .linkInTeam(row.ownerSub, row.teamId, row.slackUserId)
          .catch(() => false)) ||
        (await ports
          .bindingCreatedAt(row.agentId, row.teamId, row.imId)
          .catch(() => null)) !== row.bindingCreatedAt
      )
        return {
          ok: false,
          error:
            "This DM no longer proves who they are here, so nothing was proposed. Point them to the web app.",
        };
      const defaults = await ports
        .defaults(row.ownerSub)
        .catch(() => ({ fingerprint: "", runsOn: null }));
      const change: ChannelAgentProposal = {
        name,
        purpose,
        channelId: input.channelId,
        channelName: check.channelName,
        teamId: row.teamId,
        workspaceName: await ports.workspaceName(row.teamId).catch(() => null),
        runsOn: defaults.runsOn,
        defaults: defaults.fingerprint,
      };
      const reservedAgentId = newReservedAgentId();
      const consumed = await ports.proposals.propose({
        id: row.id,
        agentId: input.agentId,
        handle: newProposalHandle(),
        reservedAgentId,
        change,
        expiresAt: new Date(now.getTime() + OFFER_TTL_MS),
        now,
        windowFrom: new Date(now.getTime() - CARD_WINDOW_MS),
        cardsPerWindow: CARDS_PER_WINDOW,
      });
      if (!consumed.ok)
        return {
          ok: false,
          error:
            consumed.reason === "rate-limit"
              ? "Too many offers in this DM just now. Tell them to try again in a few minutes."
              : "That offer was already used. Ask them to send the request in a new message.",
        };
      await revokeSources(consumed.replaced);
      const gw = await ports.gateway();
      if (!gw)
        return {
          ok: false,
          error: "Slack is not connected here, so nothing was proposed.",
        };
      const card = channelAgentProposalCard(change, consumed.row.handle!);
      let posted: { ts: string } | null;
      try {
        posted = await gw.postMessage({
          channel: consumed.row.imId,
          teamId: consumed.row.teamId,
          ...(consumed.row.threadTs ? { threadTs: consumed.row.threadTs } : {}),
          text: card.text,
          blocks: card.blocks,
          metadata: { eventType: DM_PROPOSAL_METADATA, payload: {} },
          unfurlLinks: false,
          unfurlMedia: false,
        });
      } catch (err) {
        getLogger().warn(
          { proposalId: consumed.row.id, reason: String(err) },
          "slack.dm_actions.card_post_failed",
        );
        posted = null;
      }
      if (!posted) {
        await ports.proposals.finish({
          id: consumed.row.id,
          status: "failed",
          error: "card-post-failed",
        });
        return {
          ok: false,
          error:
            "The card could not be posted, so nothing is waiting for a click.",
        };
      }
      await ports.proposals.setCardTs(consumed.row.id, posted.ts);
      audit("channel.dm_action.proposed", {
        ownerSub: consumed.row.ownerSub,
        agentId: consumed.row.agentId,
        slackUserId: consumed.row.slackUserId,
        teamId: consumed.row.teamId,
        imId: consumed.row.imId,
        proposalId: consumed.row.id,
        outcome: "proposed",
      });
      return {
        ok: true,
        text: "The card is posted in their DM, waiting for their click. Do not say the agent exists.",
      };
    },

    async redeem(input) {
      const now = new Date();
      const known = await ports.proposals.byHandle(input.handle);
      if (!known || (known.status !== "open" && known.status !== "claimed"))
        return;
      if (!(await ports.isOn(known.ownerSub).catch(() => false))) return;
      const row = await ports.proposals.claim({
        handle: input.handle,
        teamId: input.teamId,
        imId: input.imId,
        slackUserId: input.slackUserId,
        cardTs: input.cardTs,
        now,
        staleClaimBefore: new Date(now.getTime() - CLAIM_LEASE_MS),
      });
      if (!row || !row.change) return;
      const base = {
        ownerSub: row.ownerSub,
        agentId: row.agentId,
        slackUserId: row.slackUserId,
        teamId: row.teamId,
        imId: row.imId,
        proposalId: row.id,
      };
      const cancel = async (reason: string) => {
        await ports.proposals.finish({
          id: row.id,
          status: "failed",
          error: reason,
        });
        await redraw(row, {
          answer: "failed",
          name: row.change!.name,
          channelName: row.change!.channelName,
          reason: FAILURE_COPY[reason] ?? null,
        });
        audit("channel.dm_action.refused", { ...base, outcome: reason });
      };
      if (input.answer === "cancel") {
        await ports.proposals.finish({ id: row.id, status: "cancelled" });
        await redraw(row, {
          answer: "cancel",
          name: row.change.name,
          channelName: row.change.channelName,
          reason: null,
        });
        audit("channel.dm_action.cancelled", { ...base, outcome: "cancelled" });
        return;
      }
      if (
        !(await ports
          .ownsSlackAccount(row.ownerSub, row.teamId, row.slackUserId)
          .catch(() => false)) ||
        !(await ports
          .linkInTeam(row.ownerSub, row.teamId, row.slackUserId)
          .catch(() => false)) ||
        (await ports
          .bindingCreatedAt(row.agentId, row.teamId, row.imId)
          .catch(() => null)) !== row.bindingCreatedAt
      )
        return cancel("revoked");
      const check = await channelCheck({
        teamId: row.teamId,
        slackUserId: row.slackUserId,
        channelId: row.change.channelId,
      });
      if (!check.ok) return cancel("revoked");
      const defaults = await ports
        .defaults(row.ownerSub)
        .catch(() => ({ fingerprint: "", runsOn: null }));
      if (defaults.fingerprint !== row.change.defaults)
        return cancel("changed");
      const created = await ports
        .createAgent({
          ownerSub: row.ownerSub,
          agentId: row.reservedAgentId!,
          name: row.change.name,
          purpose: row.change.purpose,
        })
        .catch(() => ({ ok: false as const, reason: "create-failed" }));
      if (!created.ok)
        return cancel(
          created.reason === "name-taken" ? "name-taken" : "create-failed",
        );
      const bound = await ports
        .bindChannel({
          ownerSub: row.ownerSub,
          agentId: row.reservedAgentId!,
          teamId: row.teamId,
          channelId: row.change.channelId,
          slackUserId: row.slackUserId,
        })
        .catch(() => ({ ok: false as const, reason: "failed" as const }));
      if (!bound.ok) {
        await ports
          .deleteAgent(row.ownerSub, row.reservedAgentId!)
          .catch(() => {});
        return cancel(bound.reason === "revoked" ? "revoked" : "bind-failed");
      }
      await ports.proposals.finish({
        id: row.id,
        status: "applied",
        resultAgentId: row.reservedAgentId,
      });
      await redraw(row, {
        answer: "confirm",
        name: row.change.name,
        channelName: row.change.channelName,
        reason: null,
      });
      await ports
        .announceJoin({
          agentId: row.reservedAgentId!,
          teamId: row.teamId,
          channelId: row.change.channelId,
          slackUserId: row.slackUserId,
        })
        .catch(() => {});
      audit("channel.dm_action.applied", { ...base, outcome: "applied" });
    },

    async revokeSource(input) {
      const cancelled = await ports.proposals.revokeSource(input);
      await revokeSources(cancelled);
    },

    async expireTurn(capability) {
      await ports.proposals.expireTurn(capability);
    },
  };
}
