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
  newClaimToken,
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

/* UNIT_BOUNDARY_DESCRIPTION: how long a claim may sit before recovery resumes
 * it. A claim is written before any effect, so a replica that dies leaves one
 * behind; resuming it finishes the same reserved agent instead of a second. */
const CLAIM_LEASE_MS = 2 * 60 * 1000;

/* UNIT_BOUNDARY_DESCRIPTION: bounded retention. A row keeps its deduplication
 * fence for a day and loses the name and purpose it stored an hour after its
 * offer ended; the audit line names ids and outcome codes only. */
const ROW_TTL_MS = 24 * 60 * 60 * 1000;
const SCRUB_AFTER_MS = 60 * 60 * 1000;

const RECOVERY_BATCH = 20;

export type DmActionRefusal =
  | "off"
  | "not-assistant"
  | "link"
  | "binding"
  | "bridge-closed"
  | "terms"
  | "conversation"
  | "channel"
  | "source"
  | "epoch";

export interface DmAuthorization {
  approve(input: {
    ownerSub: string;
    agentId: string;
    teamId: string;
    imId: string;
    slackUserId: string;
    bindingCreatedAt: string;
    linkCreatedAt: string;
    sourceTs: string;
    revision: string;
    threadTs: string | null;
    channelId?: string;
  }): Promise<{ ok: true } | { ok: false; reason: DmActionRefusal }>;
}

export interface SlackDmActionsPorts {
  proposals: SlackDmProposalsRepository;
  gateway: () => Promise<SlackGateway | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: the process that mints capabilities and the
   * answer whether it still leads. A capability from another process is
   * refused, so a failover cannot be outlived. */
  epoch: string;
  isLeader: () => boolean;
  /* UNIT_BOUNDARY_DESCRIPTION: the install's mode and the owner's switch, the
   * one answer that gates the tool, the card and the click. */
  isOn: (ownerSub: string) => Promise<boolean>;
  /* UNIT_BOUNDARY_DESCRIPTION: the provisioning record, never a name, says
   * which Agent is the owner's assistant. */
  assistantOf: (ownerSub: string) => Promise<string | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: the live identity link of exactly this person in
   * exactly this workspace, with the generation a relink moves. */
  linkOf: (
    ownerSub: string,
    teamId: string,
    slackUserId: string,
  ) => Promise<{ createdAt: string } | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: the assistant's binding to this DM and its
   * generation, only while it is live and not post-only. */
  bindingOf: (
    agentId: string,
    teamId: string,
    imId: string,
  ) => Promise<{ createdAt: string } | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: whether the DM Bridge's record for this
   * destination is closed, which admits nothing to or from the agent there. */
  bridgeClosed: (
    agentId: string,
    teamId: string,
    imId: string,
  ) => Promise<boolean>;
  termsAccepted: (ownerSub: string) => Promise<boolean>;
  /* UNIT_BOUNDARY_DESCRIPTION: the owner's create defaults as they stand now,
   * which the create applies unchanged and the click compares. */
  planOf: (ownerSub: string) => Promise<DmCreatePlan | null>;
  createAgent: (input: {
    ownerSub: string;
    agentId: string;
    name: string;
    purpose: string;
    plan: DmCreatePlan;
  }) => Promise<{ ok: true } | { ok: false; reason: string }>;
  /* UNIT_BOUNDARY_DESCRIPTION: binds the created Agent to the channel in the
   * pinned workspace, re-running the same authorization inside the binding's own
   * transaction and lock. `refused` is a definite no from that check; `unknown`
   * is an outcome nobody saw, which is left for recovery rather than undone. */
  bindChannel: (input: {
    ownerSub: string;
    agentId: string;
    teamId: string;
    channelId: string;
    slackUserId: string;
    approve: () => Promise<
      { ok: true } | { ok: false; reason: DmActionRefusal }
    >;
  }) => Promise<{ ok: true } | { ok: false; outcome: "refused" | "unknown" }>;
  deleteAgent: (ownerSub: string, agentId: string) => Promise<boolean>;
  /* UNIT_BOUNDARY_DESCRIPTION: the join notice in the channel — the agent's
   * name, the owner's mention and the usage line — and whether Slack took it. */
  announceJoin: (input: {
    ownerSub: string;
    agentId: string;
    teamId: string;
    channelId: string;
    slackUserId: string;
  }) => Promise<{ ok: true } | { ok: false; reason: string }>;
  workspaceName: (teamId: string) => Promise<string | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: where a person manages Connections, the page a
   * refused credential is pointed at. */
  connectionsUrl: string;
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
  /* UNIT_BOUNDARY_DESCRIPTION: one click: it persists the answer and runs the
   * chosen work. A second click of the other answer changes nothing. */
  answer(input: {
    handle: string;
    teamId: string;
    imId: string;
    slackUserId: string;
    cardTs: string;
    answer: DmProposalAnswer;
  }): Promise<void>;
  /* UNIT_BOUNDARY_DESCRIPTION: what the leader finishes without another click:
   * a claim whose executor is gone resumes the answer it already recorded, an
   * applied row posts the join notice it still owes, and rows past their time
   * end. Also the retention sweep. */
  recover(): Promise<void>;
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
  "channel-changed":
    "The channel changed since this card was drawn, so ask me again to see the new one.",
  "source-changed":
    "The message this came from changed or was deleted, so ask me again.",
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
    if (info.isDirectMessage || info.isGroupDirectMessage)
      return { ok: false, refusal: "not-a-channel" };
    /* UNIT_BOUNDARY_DESCRIPTION: positive evidence only. A conversation Slack
     * does not describe as unshared, unarchived and one the bot is in is not
     * offered: unknown is a refusal, and it is not "invite the app". */
    if (info.isShared !== false || info.isArchived !== false)
      return { ok: false, refusal: "not-a-channel" };
    if (info.isMember === null) return { ok: false, refusal: "unavailable" };
    if (!info.isMember) return { ok: false, refusal: "bot-absent" };
    const members = await gw
      .listConversationMembers(input.channelId, input.teamId)
      .catch(() => null);
    if (members === null) return { ok: false, refusal: "unavailable" };
    if (!members.includes(input.slackUserId))
      return { ok: false, refusal: "user-absent" };
    return { ok: true, channelName: info.name ?? input.channelId };
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the one live authorization the proposal and the
   * commit both use. It re-reads the owner's switch, the assistant record, the
   * identity link and its generation, the DM binding and its generation, the
   * Bridge's closure, the account's Terms, the message still reading as it did
   * and — when a channel is named — the audience it will have. */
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
    if (!link || link.createdAt !== input.linkCreatedAt)
      return { ok: false, reason: "link" };
    const binding = await ports
      .bindingOf(input.agentId, input.teamId, input.imId)
      .catch(() => null);
    if (!binding || binding.createdAt !== input.bindingCreatedAt)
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
    }
    return { ok: true };
  }

  async function sourceMatches(
    input: Parameters<DmAuthorization["approve"]>[0],
  ): Promise<boolean> {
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
      message !== null && revisionOf(message.text ?? "") === input.revision
    );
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
      .catch(() =>
        getLogger().warn(
          { proposalId: row.id },
          "slack.dm_action.card_update_failed",
        ),
      );
  }

  async function announce(row: SlackDmProposalRow): Promise<void> {
    if (!row.change || row.joinNotified) return;
    const posted = await ports
      .announceJoin({
        ownerSub: row.ownerSub,
        agentId: row.reservedAgentId ?? "",
        teamId: row.teamId,
        channelId: row.change.channelId,
        slackUserId: row.slackUserId,
      })
      .catch(() => ({ ok: false as const, reason: "unknown" }));
    if (!posted.ok) {
      getLogger().warn(
        { proposalId: row.id, reason: posted.reason },
        "slack.dm_action.join_notice_failed",
      );
      return;
    }
    await ports.proposals.markJoinNotified(row.id);
  }

  /* UNIT_BOUNDARY_DESCRIPTION: only an agent this operation created, is still
   * unbound and nobody used is deleted; anything else is reported and left. */
  async function undoCreate(row: SlackDmProposalRow): Promise<boolean> {
    if (!row.reservedAgentId) return true;
    return ports
      .deleteAgent(row.ownerSub, row.reservedAgentId)
      .catch(() => false);
  }

  async function fail(
    row: SlackDmProposalRow,
    token: string,
    reason: string,
  ): Promise<void> {
    const finished = await ports.proposals.finish({
      id: row.id,
      token,
      status: "failed",
      error: reason,
    });
    if (!finished) return;
    await redraw(row, {
      answer: "failed",
      name: row.change?.name ?? "",
      channelName: row.change?.channelName ?? "",
      reason: FAILURE_COPY[reason] ?? null,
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
   * click that recorded it or by recovery after a lease ran out. Every effect is
   * idempotent — the reserved agent is created, the binding is upserted, the
   * notice is marked once posted — so resuming is safe, and the claim token
   * fences this executor's own finish against a takeover. */
  async function execute(
    row: SlackDmProposalRow,
    token: string,
  ): Promise<void> {
    const change = row.change;
    if (!change || !row.reservedAgentId) {
      await fail(row, token, "revoked");
      return;
    }
    if (row.decision === "cancel") {
      const finished = await ports.proposals.finish({
        id: row.id,
        token,
        status: "cancelled",
      });
      if (!finished) return;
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
      bindingCreatedAt: row.bindingCreatedAt,
      linkCreatedAt: row.linkCreatedAt,
      sourceTs: row.sourceTs,
      revision: row.revision,
      threadTs: row.threadTs,
      channelId: change.channelId,
    });
    if (!authorized.ok) {
      await undoCreate(row);
      await fail(
        row,
        token,
        authorized.reason === "channel"
          ? "channel-changed"
          : authorized.reason === "source"
            ? "source-changed"
            : "revoked",
      );
      return;
    }
    const plan = await ports.planOf(row.ownerSub).catch(() => null);
    if (!plan || planFingerprint(plan) !== change.planFingerprint) {
      await undoCreate(row);
      await fail(row, token, "changed");
      return;
    }
    const created = await ports
      .createAgent({
        ownerSub: row.ownerSub,
        agentId: row.reservedAgentId,
        name: change.name,
        purpose: change.purpose,
        plan,
      })
      .catch(() => ({ ok: false as const, reason: "create-failed" }));
    if (!created.ok) {
      await fail(row, token, "create-failed");
      return;
    }
    const bound = await ports
      .bindChannel({
        ownerSub: row.ownerSub,
        agentId: row.reservedAgentId,
        teamId: row.teamId,
        channelId: change.channelId,
        slackUserId: row.slackUserId,
        approve: () =>
          approve({
            ownerSub: row.ownerSub,
            agentId: row.agentId,
            teamId: row.teamId,
            imId: row.imId,
            slackUserId: row.slackUserId,
            bindingCreatedAt: row.bindingCreatedAt,
            linkCreatedAt: row.linkCreatedAt,
            sourceTs: row.sourceTs,
            revision: row.revision,
            threadTs: row.threadTs,
            channelId: change.channelId,
          }),
      })
      .catch(() => ({ ok: false as const, outcome: "unknown" as const }));
    if (!bound.ok) {
      if (bound.outcome === "refused") {
        const undone = await undoCreate(row);
        await fail(row, token, undone ? "revoked" : "bind-failed");
        return;
      }
      /* UNIT_BOUNDARY_DESCRIPTION: nobody saw what the bind did, so nothing is
       * undone and nothing is promised. The row stays claimed, and recovery
       * reads the channel back and finishes it: an agent that was created is
       * resumed, never duplicated. */
      getLogger().warn(
        { proposalId: row.id },
        "slack.dm_action.bind_outcome_unknown",
      );
      return;
    }
    const finished = await ports.proposals.finish({
      id: row.id,
      token,
      status: "applied",
    });
    if (!finished) return;
    await redraw(row, {
      answer: "confirm",
      name: change.name,
      channelName: change.channelName,
      reason: null,
    });
    await announce({ ...row, joinNotified: false });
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
      if (!ports.isLeader()) return null;
      if (!(await ports.isOn(input.ownerSub).catch(() => false))) return null;
      if (
        (await ports.assistantOf(input.ownerSub).catch(() => null)) !==
        input.agentId
      )
        return null;
      const link = await ports
        .linkOf(input.ownerSub, input.teamId, input.slackUserId)
        .catch(() => null);
      if (!link) return null;
      const binding = await ports
        .bindingOf(input.agentId, input.teamId, input.imId)
        .catch(() => null);
      if (!binding) return null;
      const minted = await ports.proposals
        .mintCapability({
          ...input,
          bindingCreatedAt: binding.createdAt,
          linkCreatedAt: link.createdAt,
          epoch: ports.epoch,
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
        row.epoch !== ports.epoch ||
        !ports.isLeader() ||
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
        bindingCreatedAt: row.bindingCreatedAt,
        linkCreatedAt: row.linkCreatedAt,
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
      const now = Date.now();
      const consumed = await ports.proposals.propose({
        id: row.id,
        agentId: input.agentId,
        handle: newProposalHandle(),
        reservedAgentId: newReservedAgentId(),
        change: proposal,
        expiresAt: new Date(now + OFFER_TTL_MS),
        windowFrom: new Date(now - CARD_WINDOW_MS),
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
      if (!stillOpen)
        await redraw(
          { ...consumed.row, cardTs: posted.ts },
          {
            answer: "cancel",
            name: proposal.name,
            channelName: proposal.channelName,
            reason: null,
          },
        );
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
      if (!ports.isLeader()) return;
      const claimed = await ports.proposals.claim({
        handle: input.handle,
        answer: input.answer,
        teamId: input.teamId,
        imId: input.imId,
        slackUserId: input.slackUserId,
        cardTs: input.cardTs,
        leaseMs: CLAIM_LEASE_MS,
      });
      if (!claimed || !claimed.claimToken) return;
      await execute(claimed, claimed.claimToken);
    },

    async recover() {
      if (!ports.isLeader()) return;
      await ports.proposals
        .purge(
          new Date(Date.now() - ROW_TTL_MS),
          new Date(Date.now() - SCRUB_AFTER_MS),
        )
        .catch(() => ({ deleted: 0 }));
      await ports.proposals.expireStale().catch(() => 0);
      for (const row of await ports.proposals
        .recoverable(RECOVERY_BATCH, CLAIM_LEASE_MS)
        .catch(() => [])) {
        if (row.status === "applied") {
          await announce(row);
          continue;
        }
        if (!row.claimToken) continue;
        const takenOver = await ports.proposals.takeOver(
          row.id,
          row.claimToken,
          newClaimToken(),
        );
        if (!takenOver?.claimToken) continue;
        await execute(takenOver, takenOver.claimToken);
      }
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
  };
}
