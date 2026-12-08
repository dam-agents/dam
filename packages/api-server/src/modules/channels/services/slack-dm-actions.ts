import { randomBytes } from "node:crypto";
import { getLogger } from "../../../core/logger.js";
import { securityLog } from "../../../core/security-log.js";
import { acceptDirectMessage } from "../domain/slack-dm-bridge.js";
import {
  channelAgentProposalCard,
  channelAgentProposalOutcomeCard,
  DM_PROPOSAL_METADATA,
  planFingerprint,
  revisionOf,
  validateChannelAgentRequest,
  type ChannelAgentProposal,
  type DmCreatePlan,
  type DmProposalAnswer,
} from "../domain/slack-dm-actions.js";
import type {
  SlackConversationLookup,
  SlackGateway,
} from "../infrastructure/slack-gateway.js";
import {
  newProposalHandle,
  type SlackDmProposalRow,
  type SlackDmProposalsRepository,
} from "../infrastructure/slack-dm-proposals-repository.js";

/* UNIT_BOUNDARY_DESCRIPTION: how long a card may be answered and how long the
 * capability lives before the turn ends: the window the security review fixed.
 * Long enough for a person to read the card, short enough that a stale offer
 * cannot be clicked after the context changed. */
const OFFER_TTL_MS = 10 * 60 * 1000;

/* UNIT_BOUNDARY_DESCRIPTION: the anti-flooding window: at most three cards per
 * owner and DM in ten minutes, however many of them were replaced. */
const CARD_WINDOW_MS = 10 * 60 * 1000;
const CARDS_PER_WINDOW = 3;

export type DmActionRefusal =
  | "off"
  | "not-assistant"
  | "proof"
  | "link"
  | "binding"
  | "bridge-closed"
  | "terms"
  | "conversation"
  | "channel"
  | "destination"
  | "source";

export type DmAuthorization = {
  approve(input: {
    ownerSub: string;
    agentId: string;
    teamId: string;
    imId: string;
    slackUserId: string;
    bindingGeneration: string;
    linkGeneration: string;
    sourceTs: string;
    revision: string;
    threadTs: string | null;
    channelId?: string;
    /* UNIT_BOUNDARY_DESCRIPTION: the destination the card named, so a channel
     * renamed since it was drawn is a different destination and cannot connect. */
    channelName?: string;
  }): Promise<{ ok: true } | { ok: false; reason: DmActionRefusal }>;
};

export interface SlackDmActionsPorts {
  proposals: SlackDmProposalsRepository;
  gateway: () => Promise<SlackGateway | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: the install's mode and the owner's switch, the
   * one answer that gates the tool, the card and the click. */
  isOn: (ownerSub: string) => Promise<boolean>;
  /* UNIT_BOUNDARY_DESCRIPTION: the provisioning record, never a name, says
   * which Agent is the owner's assistant. */
  assistantOf: (ownerSub: string) => Promise<string | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: the Bridge's own fresh proof that this Slack
   * person is this account in this workspace: their verified mailbox finds
   * exactly that ordinary member of a trusted install. A stored link row says
   * nothing about who controls the account, so this answer is required at
   * proposal and again at the click. */
  ownsSlackAccount: (
    ownerSub: string,
    teamId: string,
    slackUserId: string,
  ) => Promise<boolean>;
  /* UNIT_BOUNDARY_DESCRIPTION: the one link row of this person in this
   * workspace, as it stands now, as a generation that changes when the link is
   * removed, remade or reassigned. */
  linkOf: (
    ownerSub: string,
    teamId: string,
    slackUserId: string,
  ) => Promise<{ generation: string } | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: the assistant's binding to this DM and its
   * generation, only while it is live and not post-only. */
  bindingOf: (
    agentId: string,
    teamId: string,
    imId: string,
  ) => Promise<{ generation: string } | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: whether the DM Bridge's record for this
   * destination is closed, which admits nothing to or from the agent there. */
  bridgeClosed: (
    agentId: string,
    teamId: string,
    imId: string,
  ) => Promise<boolean>;
  termsAccepted: (ownerSub: string) => Promise<boolean>;
  /* UNIT_BOUNDARY_DESCRIPTION: the owner's create defaults, read without
   * creating anything, which the create applies unchanged and the click
   * compares. */
  planOf: (ownerSub: string) => Promise<DmCreatePlan | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: creates the reserved Agent with exactly the
   * stored plan and answers whether it persisted that plan. An Agent that
   * already exists, one persisted differently and one whose create ended
   * uncertainly are all answered as not created, so nothing is bound. */
  createAgent: (input: {
    ownerSub: string;
    agentId: string;
    name: string;
    purpose: string;
    plan: DmCreatePlan;
  }) => Promise<{ ok: true } | { ok: false; reason: string }>;
  /* UNIT_BOUNDARY_DESCRIPTION: the one transaction that writes the binding and
   * marks the proposal applied, with the row, the link and the IM binding
   * re-checked on that same transaction. */
  commitApplied: (input: {
    ownerSub: string;
    assistantAgentId: string;
    destinationAgentId: string;
    teamId: string;
    channelId: string;
    proposalId: string;
    claimToken: string;
    bindingGeneration: string;
    linkGeneration: string;
    /* UNIT_BOUNDARY_DESCRIPTION: the plan the card showed, which the committing
     * transaction compares with what the new Agent actually persisted and holds. */
    plan: DmCreatePlan;
    slackUserId: string;
    imId: string;
  }) => Promise<{ ok: true } | { ok: false; reason: string }>;
  /* UNIT_BOUNDARY_DESCRIPTION: the join notice in the channel, posted as a
   * platform notice: the name the person approved (not a display name that may
   * have moved since) and the owner's Slack id. It is marked before it is sent,
   * so it goes at most once. */
  announceJoin: (input: {
    teamId: string;
    channelId: string;
    slackUserId: string;
    /* UNIT_BOUNDARY_DESCRIPTION: the Agent just bound, by id and by the name the
     * person approved, so the notice can say whether a plain mention reaches it. */
    agentId: string;
    agentName: string;
  }) => Promise<{ ok: true } | { ok: false; reason: string }>;
  workspaceName: (teamId: string) => Promise<string | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: where a person manages Connections, the page a
   * refused credential is pointed at. */
  connectionsUrl: string;
  /* UNIT_BOUNDARY_DESCRIPTION: the agent's page in the web app, where a change
   * that was created but not connected is finished. */
  agentPageUrl: (agentId: string) => string;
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
    revision: string;
    threadTs: string | null;
  }): Promise<string | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: the proposal tool's one entry: validates the
   * closed input against the literal value, spends the capability, checks the
   * channel with the pinned workspace's bot token, posts the card and records
   * its message. The answer is the text the tool returns to the model. */
  propose(input: {
    agentId: string;
    capability: string;
    name: string;
    purpose: string;
    channelId: string;
  }): Promise<{ ok: true; text: string } | { ok: false; error: string }>;
  /* UNIT_BOUNDARY_DESCRIPTION: one click: it records the answer and runs the
   * work, or says it is not available here. */
  answer(input: {
    handle: string;
    teamId: string;
    imId: string;
    slackUserId: string;
    cardTs: string;
    answer: DmProposalAnswer;
  }): Promise<"done" | "unavailable">;
  /* UNIT_BOUNDARY_DESCRIPTION: an edit or a delete of the source message cancels
   * the offer it made, while no click has claimed it. */
  revokeSource(input: {
    agentId: string;
    imId: string;
    sourceTs: string;
  }): Promise<void>;
  expireTurn(capability: string): Promise<void>;
  /* UNIT_BOUNDARY_DESCRIPTION: what the leader reports without a click, for rows
   * the database already ended: an expired offer becomes an ended offer, and a
   * claim stranded mid-apply becomes a report-only outcome with its page. It
   * never creates, binds or deletes anything, and it redraws only for an owner
   * whose switch still allows this. */
  reportEnded(input: { expired: string[]; stranded: string[] }): Promise<void>;
}

/* UNIT_BOUNDARY_DESCRIPTION: what the card says when nothing was applied, in
 * plain words, from the code the row stores; the code never reaches the person
 * and the sentence names no other person's data. */
const FAILURE_COPY: Record<string, string> = {
  changed:
    "It changed since this card was drawn, so ask me again to see the new one.",
  revoked:
    "The channel or your Slack account no longer allows this. Ask me again, or use the web app.",
  "channel-changed":
    "The channel changed since this card was drawn, so ask me again to see the new one.",
  "source-changed":
    "The message this came from changed or was deleted, so ask me again.",
  "not-connected":
    "It was created but the channel could not be connected. Connect it in the web app.",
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
    let info: SlackConversationLookup;
    try {
      info = await gw.getConversationInfo(input.channelId, input.teamId);
    } catch {
      return { ok: false, refusal: "unavailable" };
    }
    if (info.kind !== "found") return { ok: false, refusal: "unavailable" };
    /* UNIT_BOUNDARY_DESCRIPTION: only Slack saying this is a channel counts; a
     * conversation whose kind it did not state is not offered, and neither is one
     * of the app's own DMs. */
    if (info.channelKind !== "channel")
      return { ok: false, refusal: "not-a-channel" };
    /* UNIT_BOUNDARY_DESCRIPTION: positive evidence only. A conversation Slack
     * does not describe as unshared, unarchived and one the bot is in is not
     * offered: unknown is a refusal for this broker, and it is not "invite the
     * app". */
    if (info.isShared !== false || info.isArchived !== false)
      return { ok: false, refusal: "not-a-channel" };
    if (info.isMember === null || info.isMember === undefined)
      return { ok: false, refusal: "unavailable" };
    if (!info.isMember) return { ok: false, refusal: "bot-absent" };
    const members = await gw
      .listConversationMembers(input.channelId, input.teamId)
      .catch(() => null);
    if (members === null) return { ok: false, refusal: "unavailable" };
    if (!members.includes(input.slackUserId))
      return { ok: false, refusal: "user-absent" };
    return { ok: true, channelName: info.name ?? input.channelId };
  }

  async function sourceMatches(input: {
    teamId: string;
    imId: string;
    slackUserId: string;
    sourceTs: string;
    threadTs: string | null;
    revision: string;
  }): Promise<boolean> {
    const gw = await ports.gateway();
    if (!gw) return false;
    const message = await gw
      .getMessage({
        channel: input.imId,
        ts: input.sourceTs,
        ...(input.threadTs ? { threadTs: input.threadTs } : {}),
        teamId: input.teamId,
      })
      .catch(() => null);
    return (
      message !== null &&
      message.edited !== true &&
      message.user === input.slackUserId &&
      revisionOf(message.text ?? "") === input.revision
    );
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the live authorization the proposal and the
   * commit both use, its remote proofs read outside any transaction: the
   * owner's switch, the assistant record, the exact link row, the DM binding and
   * its generation, the Bridge's closure, the account's Terms, the message still
   * reading as it did and — when a channel is named — the audience it will
   * have. */
  async function approve(
    input: Parameters<DmAuthorization["approve"]>[0],
  ): Promise<{ ok: true } | { ok: false; reason: DmActionRefusal }> {
    if (!(await ports.isOn(input.ownerSub).catch(() => false)))
      return { ok: false, reason: "off" };
    if (
      (await ports.assistantOf(input.ownerSub).catch(() => null)) !==
      input.agentId
    )
      return { ok: false, reason: "not-assistant" };
    const link = await ports
      .linkOf(input.ownerSub, input.teamId, input.slackUserId)
      .catch(() => null);
    if (!link || link.generation !== input.linkGeneration)
      return { ok: false, reason: "link" };
    if (
      !(await ports
        .ownsSlackAccount(input.ownerSub, input.teamId, input.slackUserId)
        .catch(() => false))
    )
      return { ok: false, reason: "proof" };
    const binding = await ports
      .bindingOf(input.agentId, input.teamId, input.imId)
      .catch(() => null);
    if (!binding || binding.generation !== input.bindingGeneration)
      return { ok: false, reason: "binding" };
    if (
      await ports
        .bridgeClosed(input.agentId, input.teamId, input.imId)
        .catch(() => true)
    )
      return { ok: false, reason: "bridge-closed" };
    if (!(await ports.termsAccepted(input.ownerSub).catch(() => false)))
      return { ok: false, reason: "terms" };
    const gw = await ports.gateway();
    if (!gw) return { ok: false, reason: "conversation" };
    const conversation = await gw
      .getConversationInfo(input.imId, input.teamId)
      .catch(() => null);
    if (
      !conversation ||
      conversation.kind !== "found" ||
      conversation.channelKind !== "im" ||
      acceptDirectMessage(conversation, input.slackUserId) !== null
    )
      return { ok: false, reason: "conversation" };
    if (!(await sourceMatches(input))) return { ok: false, reason: "source" };
    if (input.channelId !== undefined) {
      const channel = await channelCheck({
        teamId: input.teamId,
        slackUserId: input.slackUserId,
        channelId: input.channelId,
      });
      if (!channel.ok) return { ok: false, reason: "channel" };
      if (
        input.channelName !== undefined &&
        channel.channelName !== input.channelName
      )
        return { ok: false, reason: "destination" };
    }
    return { ok: true };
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
    outcome: Parameters<typeof channelAgentProposalOutcomeCard>[0] & {
      agentId?: string | null;
    },
  ): Promise<void> {
    if (!row.cardTs || !row.change) return;
    const gw = await ports.gateway();
    if (!gw) return;
    const card = channelAgentProposalOutcomeCard({
      ...outcome,
      agentUrl: outcome.agentId ? ports.agentPageUrl(outcome.agentId) : null,
    });
    await gw
      .updateMessage({
        channel: row.imId,
        ts: row.cardTs,
        text: card.text,
        blocks: card.blocks,
        metadata: { eventType: DM_PROPOSAL_METADATA, payload: {} },
        teamId: row.teamId,
      })
      .catch(() =>
        getLogger().warn(
          { proposalId: row.id },
          "slack.dm_action.card_update_failed",
        ),
      );
  }

  async function finished(
    row: SlackDmProposalRow,
    token: string,
    reason: string,
    cause = reason,
  ): Promise<void> {
    const done = await ports.proposals.finishClaimed({
      id: row.id,
      token,
      status: "failed",
      error: cause,
    });
    if (!done) return;
    await redraw(row, {
      answer:
        reason === "not-connected"
          ? "not-connected"
          : reason === "check"
            ? "check"
            : "failed",
      name: row.change?.name ?? "",
      channelName: row.change?.channelName ?? "",
      reason: FAILURE_COPY[reason] ?? null,
      agentId: row.reservedAgentId,
    });
    audit("channel.dm_action.refused", {
      ownerSub: row.ownerSub,
      agentId: row.agentId,
      slackUserId: row.slackUserId,
      teamId: row.teamId,
      imId: row.imId,
      proposalId: row.id,
      outcome: reason,
    });
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the work one recorded answer owns, run by the
   * click that recorded it. Every effect is idempotent — the reserved agent is
   * created or resumed, the binding is written once in a transaction that also
   * marks the row, the notice is marked before it is sent — and nothing is ever
   * deleted: a change that was created but could not be connected is reported
   * with the page where its owner finishes it. */
  async function execute(
    row: SlackDmProposalRow,
    token: string,
  ): Promise<void> {
    const change = row.change;
    if (!change || !row.reservedAgentId) {
      await finished(row, token, "revoked");
      return;
    }
    if (row.decision === "cancel") {
      /* UNIT_BOUNDARY_DESCRIPTION: a cancellation creates nothing, but it still
       * speaks for the person the card was drawn for, so it is refused once that
       * identity, the link or the DM binding has moved. */
      const stillTheirs = await approve({
        ownerSub: row.ownerSub,
        agentId: row.agentId,
        teamId: row.teamId,
        imId: row.imId,
        slackUserId: row.slackUserId,
        bindingGeneration: row.bindingGeneration,
        linkGeneration: row.linkGeneration,
        sourceTs: row.sourceTs,
        revision: row.revision,
        threadTs: row.threadTs,
      });
      if (!stillTheirs.ok) {
        await finished(row, token, "revoked");
        return;
      }
      const done = await ports.proposals.finishClaimed({
        id: row.id,
        token,
        status: "cancelled",
      });
      if (!done) return;
      await redraw(row, {
        answer: "cancel",
        name: change.name,
        channelName: change.channelName,
        reason: null,
      });
      audit("channel.dm_action.cancelled", {
        ownerSub: row.ownerSub,
        agentId: row.agentId,
        slackUserId: row.slackUserId,
        teamId: row.teamId,
        imId: row.imId,
        proposalId: row.id,
        outcome: "cancelled",
      });
      return;
    }
    const authorized = await approve({
      ownerSub: row.ownerSub,
      agentId: row.agentId,
      teamId: row.teamId,
      imId: row.imId,
      slackUserId: row.slackUserId,
      bindingGeneration: row.bindingGeneration,
      linkGeneration: row.linkGeneration,
      sourceTs: row.sourceTs,
      revision: row.revision,
      threadTs: row.threadTs,
      channelId: change.channelId,
      channelName: change.channelName,
    });
    if (!authorized.ok) {
      await finished(
        row,
        token,
        authorized.reason === "channel" || authorized.reason === "destination"
          ? "channel-changed"
          : authorized.reason === "source"
            ? "source-changed"
            : "revoked",
      );
      return;
    }
    const plan = await ports.planOf(row.ownerSub).catch(() => null);
    if (!plan || planFingerprint(plan) !== change.planFingerprint) {
      await finished(row, token, "changed");
      return;
    }
    /* UNIT_BOUNDARY_DESCRIPTION: the remote reads above took time, and the sweep
     * may have ended this claim meanwhile. One conditional update renews the
     * claim and answers whether it still owns the right to start the create;
     * when the sweep won, it has already reported the outcome, so nothing is
     * created here. */
    if (
      !(await ports.proposals
        .holdClaim({ id: row.id, token })
        .catch(() => false))
    )
      return;
    const created = await ports
      .createAgent({
        ownerSub: row.ownerSub,
        agentId: row.reservedAgentId,
        name: change.name,
        purpose: change.purpose,
        plan,
      })
      .catch(() => ({ ok: false as const, reason: "uncertain" }));
    if (!created.ok) {
      /* UNIT_BOUNDARY_DESCRIPTION: an Agent that exists already, one that was
       * persisted with something other than the plan, or a create that ended
       * without saying whether it persisted, is left to the web app: binding it
       * could share access the card never described, and no attempt here can tell
       * how far that create got. Nothing is deleted and nothing is retried. */
      await finished(row, token, "check");
      return;
    }
    /* UNIT_BOUNDARY_DESCRIPTION: the audience is read again now that the create
     * has taken its time, so a channel that became externally shared meanwhile
     * is not connected. */
    const stillAllowed = await approve({
      ownerSub: row.ownerSub,
      agentId: row.agentId,
      teamId: row.teamId,
      imId: row.imId,
      slackUserId: row.slackUserId,
      bindingGeneration: row.bindingGeneration,
      linkGeneration: row.linkGeneration,
      sourceTs: row.sourceTs,
      revision: row.revision,
      threadTs: row.threadTs,
      channelId: change.channelId,
      channelName: change.channelName,
    });
    if (!stillAllowed.ok) {
      /* UNIT_BOUNDARY_DESCRIPTION: the Agent exists already, so every refusal
       * from here reports exactly that, with its page, and keeps why it stopped
       * as the row's own reason. */
      await finished(
        row,
        token,
        "not-connected",
        stillAllowed.reason === "channel" ||
          stillAllowed.reason === "destination"
          ? "channel-changed"
          : stillAllowed.reason === "source"
            ? "source-changed"
            : stillAllowed.reason,
      );
      return;
    }
    const committed = await ports
      .commitApplied({
        ownerSub: row.ownerSub,
        assistantAgentId: row.agentId,
        destinationAgentId: row.reservedAgentId,
        teamId: row.teamId,
        channelId: change.channelId,
        proposalId: row.id,
        claimToken: token,
        bindingGeneration: row.bindingGeneration,
        linkGeneration: row.linkGeneration,
        plan,
        slackUserId: row.slackUserId,
        imId: row.imId,
      })
      .catch(() => ({ ok: false as const, reason: "write-failed" }));
    if (!committed.ok) {
      /* UNIT_BOUNDARY_DESCRIPTION: the Agent exists and nothing is connected, so
       * the person is told exactly that and where to finish it. Nothing is
       * deleted and nothing is retried behind their back. */
      await finished(row, token, "not-connected");
      return;
    }
    await redraw(row, {
      answer: "confirm",
      name: change.name,
      channelName: change.channelName,
      reason: null,
    });
    if (await ports.proposals.markNotified(row.id).catch(() => false)) {
      const posted = await ports
        .announceJoin({
          teamId: row.teamId,
          channelId: change.channelId,
          slackUserId: row.slackUserId,
          agentId: row.reservedAgentId,
          agentName: change.name,
        })
        .catch(() => ({ ok: false as const, reason: "unknown" }));
      if (!posted.ok)
        getLogger().warn(
          { proposalId: row.id, reason: posted.reason },
          "slack.dm_action.join_notice_failed",
        );
    }
    audit("channel.dm_action.applied", {
      ownerSub: row.ownerSub,
      agentId: row.agentId,
      slackUserId: row.slackUserId,
      teamId: row.teamId,
      imId: row.imId,
      proposalId: row.id,
      outcome: "applied",
    });
  }

  return {
    async mintCapability(input) {
      if (!(await ports.isOn(input.ownerSub).catch(() => false))) return null;
      if (
        (await ports.assistantOf(input.ownerSub).catch(() => null)) !==
        input.agentId
      )
        return null;
      const gw = await ports.gateway();
      if (!gw) return null;
      /* UNIT_BOUNDARY_DESCRIPTION: the conversation Slack reports must still be
       * the 1:1 DM with this person, and the IM binding's generation is what a
       * rebind moves. */
      const conversation = await gw
        .getConversationInfo(input.imId, input.teamId)
        .catch(() => null);
      if (
        !conversation ||
        conversation.kind !== "found" ||
        conversation.channelKind !== "im" ||
        acceptDirectMessage(conversation, input.slackUserId) !== null
      )
        return null;
      const link = await ports
        .linkOf(input.ownerSub, input.teamId, input.slackUserId)
        .catch(() => null);
      if (!link) return null;
      if (
        !(await ports
          .ownsSlackAccount(input.ownerSub, input.teamId, input.slackUserId)
          .catch(() => false))
      )
        return null;
      const binding = await ports
        .bindingOf(input.agentId, input.teamId, input.imId)
        .catch(() => null);
      if (!binding) return null;
      const minted = await ports.proposals
        .mintCapability({
          ...input,
          bindingGeneration: binding.generation,
          linkGeneration: link.generation,
          expiresAt: new Date(Date.now() + OFFER_TTL_MS),
        })
        .catch(() => null);
      return minted?.ok ? minted.row.id : null;
    },

    async propose(input) {
      const row = await ports.proposals.byId(input.capability);
      if (
        !row ||
        row.kind !== "capability" ||
        row.status !== "open" ||
        row.agentId !== input.agentId ||
        row.expiresAt <= new Date()
      )
        return {
          ok: false,
          error:
            "That offer is no longer open. Tell them to send the request in a new message.",
        };
      const validated = validateChannelAgentRequest(input);
      if (!validated.ok) {
        const copy: Record<typeof validated.reason, string> = {
          name: "That name cannot be used. Ask for another.",
          "name-too-long": "That name is too long. Ask for a shorter one.",
          "purpose-too-long":
            "That purpose is too long. Ask for a shorter one.",
          channel: "That is not a channel id. Ask which channel they mean.",
          credential: `That looks like a credential, so nothing was stored or shown. Tell them you will not use it, that they should revoke it, and link ${ports.connectionsUrl}.`,
        };
        return { ok: false, error: copy[validated.reason] };
      }
      const change = await channelCheck({
        teamId: row.teamId,
        slackUserId: row.slackUserId,
        channelId: validated.value.channelId,
      });
      if (!change.ok) {
        const copy: Record<typeof change.refusal, string> = {
          "not-a-channel":
            "An agent cannot be created for that conversation. Say so and offer the web app.",
          unavailable:
            "Slack did not confirm that channel, so nothing was proposed. Tell them to try again in a moment.",
          "bot-absent":
            "The app is not in that channel. Tell them to invite the app to the channel first, and ask for no confirmation.",
          "user-absent":
            "They are not a member of that channel, so no agent can be created for it there. Say so.",
        };
        return { ok: false, error: copy[change.refusal] };
      }
      const authorized = await approve({
        ownerSub: row.ownerSub,
        agentId: row.agentId,
        teamId: row.teamId,
        imId: row.imId,
        slackUserId: row.slackUserId,
        bindingGeneration: row.bindingGeneration,
        linkGeneration: row.linkGeneration,
        sourceTs: row.sourceTs,
        revision: row.revision,
        threadTs: row.threadTs,
        channelId: validated.value.channelId,
      });
      if (!authorized.ok)
        return {
          ok: false,
          error:
            "This DM no longer proves who they are here, so nothing was proposed. Point them to the web app.",
        };
      const plan = await ports.planOf(row.ownerSub).catch(() => null);
      if (!plan)
        return {
          ok: false,
          error:
            "Your default for new agents could not be read, so nothing was proposed. Tell them to try again, or use the web app.",
        };
      const proposal: ChannelAgentProposal = {
        name: validated.value.name,
        purpose: validated.value.purpose,
        channelId: validated.value.channelId,
        channelName: change.channelName,
        teamId: row.teamId,
        workspaceName: await ports.workspaceName(row.teamId).catch(() => null),
        plan,
        planFingerprint: planFingerprint(plan),
      };
      const consumed = await ports.proposals.propose({
        id: row.id,
        agentId: input.agentId,
        handle: newProposalHandle(),
        reservedAgentId: newReservedAgentId(),
        change: proposal,
        expiresAt: new Date(Date.now() + OFFER_TTL_MS),
        windowMs: CARD_WINDOW_MS,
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
      for (const replaced of consumed.replaced)
        if (replaced.change)
          await redraw(replaced, {
            answer: "cancel",
            name: replaced.change.name,
            channelName: replaced.change.channelName,
            reason: null,
          });
      const gw = await ports.gateway();
      if (!gw)
        return {
          ok: false,
          error: "Slack is not connected here, so nothing was proposed.",
        };
      const card = channelAgentProposalCard(proposal, consumed.row.handle!);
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
      } catch {
        posted = null;
      }
      if (!posted) {
        await ports.proposals.abandon(consumed.row.id, "card-post-failed");
        return {
          ok: false,
          error:
            "The card could not be posted, so nothing is waiting for a click.",
        };
      }
      const stillOpen = await ports.proposals.setCardTsIfOpen(
        consumed.row.id,
        posted.ts,
      );
      if (!stillOpen) {
        await redraw(
          { ...consumed.row, cardTs: posted.ts },
          {
            answer: "cancel",
            name: proposal.name,
            channelName: proposal.channelName,
            reason: null,
          },
        );
        return {
          ok: false,
          error: "That offer was withdrawn before its card could be recorded.",
        };
      }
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

    async answer(input) {
      const known = await ports.proposals.byHandle(input.handle);
      if (!known) return "done";
      if (!(await ports.isOn(known.ownerSub).catch(() => false)))
        return "unavailable";
      const claimed = await ports.proposals.claim({
        handle: input.handle,
        answer: input.answer,
        teamId: input.teamId,
        imId: input.imId,
        slackUserId: input.slackUserId,
        cardTs: input.cardTs,
      });
      if (!claimed?.claimToken) return "done";
      await execute(claimed, claimed.claimToken);
      return "done";
    },

    async revokeSource(input) {
      const revoked = await ports.proposals.revokeSource(input);
      for (const row of revoked)
        if (row.change && row.cardTs)
          await redraw(row, {
            answer: "cancel",
            name: row.change.name,
            channelName: row.change.channelName,
            reason: null,
          });
    },

    async expireTurn(capability) {
      await ports.proposals.expireTurn(capability);
    },

    async reportEnded({ expired, stranded }) {
      /* UNIT_BOUNDARY_DESCRIPTION: the row is ended in SQL whoever is running, so
       * this only speaks to Slack where a worker exists and the owner's switch is
       * still on; a person who turned the feature off gets no message from it. */
      for (const [ids, answer] of [
        [expired, "failed"],
        [stranded, "check"],
      ] as const)
        for (const id of ids) {
          const row = await ports.proposals.byId(id).catch(() => null);
          if (!row?.change || !row.cardTs) continue;
          if (!(await ports.isOn(row.ownerSub).catch(() => false))) continue;
          await redraw(row, {
            answer,
            name: row.change.name,
            channelName: row.change.channelName,
            reason: null,
            agentId: answer === "check" ? row.reservedAgentId : null,
          });
        }
    },
  };
}
