import type { DbTx } from "db";
import { and, channels, eq, identityLinks, sql } from "db";
import { ChannelType } from "api-server-api";
import {
  claimSlackDefaultIfVacantTx,
  upsertChannelTx,
} from "../../agents/infrastructure/channel-bindings-repository.js";
import { lockSlackDm } from "./slack-dm-bridges-repository.js";
import { identityLinkGeneration } from "./identity-links-repository.js";

/* UNIT_BOUNDARY_DESCRIPTION: what a DM change's binding is written under: the
 * identities the card was drawn with, and the two Agents that must not be
 * confused — the assistant whose DM this is, whose binding is the proof the DM
 * still reaches it, and the reserved Agent the change creates, whose channel
 * binding is the change. */
export interface SlackDmCommitRef {
  ownerSub: string;
  assistantAgentId: string;
  destinationAgentId: string;
  teamId: string;
  channelId: string;
  imId: string;
  slackUserId: string;
  bindingCreatedAt: string;
  linkGeneration: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: the commit's proof, read on its own transaction
 * after taking the lock every writer of this person's identity takes, so a
 * concurrent unlink or reassignment cannot slip between this read and the
 * binding: the exact link row as the generation the card stored, and the
 * assistant's live binding to this DM as the creation time the card stored.
 * False aborts the transaction and nothing is written. */
export async function verifySlackDmCommit(
  tx: DbTx,
  ref: SlackDmCommitRef,
): Promise<boolean> {
  await lockSlackDm(tx, ref.slackUserId);
  const link = (
    await tx
      .select({
        keycloakSub: identityLinks.keycloakSub,
        teamId: identityLinks.teamId,
        createdAt: identityLinks.createdAt,
      })
      .from(identityLinks)
      .where(
        and(
          eq(identityLinks.provider, "slack"),
          eq(identityLinks.externalUserId, ref.slackUserId),
        ),
      )
      .limit(1)
      .for("update")
  )[0];
  if (!link || link.keycloakSub !== ref.ownerSub || link.teamId !== ref.teamId)
    return false;
  if (identityLinkGeneration(link) !== ref.linkGeneration) return false;
  const binding = (
    await tx
      .select({ createdAt: channels.createdAt })
      .from(channels)
      .where(
        and(
          eq(channels.agentId, ref.assistantAgentId),
          eq(channels.type, ChannelType.Slack),
          sql`${channels.config}->>'slackChannelId' = ${ref.imId}`,
          sql`coalesce(${channels.config}->>'postOnly', 'false') <> 'true'`,
        ),
      )
      .limit(1)
      .for("update")
  )[0];
  return binding?.createdAt.toISOString() === ref.bindingCreatedAt;
}

/* UNIT_BOUNDARY_DESCRIPTION: the change itself: the reserved Agent is bound to
 * the channel, as the owner's own connect does, and becomes its default there
 * only when the channel has none. It is the destination Agent that is written,
 * never the assistant whose DM the card was answered in. */
export async function writeSlackDmCommit(
  tx: DbTx,
  ref: SlackDmCommitRef,
): Promise<void> {
  await upsertChannelTx(tx, ref.ownerSub, ref.destinationAgentId, {
    type: ChannelType.Slack,
    slackChannelId: ref.channelId,
    teamId: ref.teamId,
  });
  await claimSlackDefaultIfVacantTx(
    tx,
    ref.ownerSub,
    ref.destinationAgentId,
    ref.channelId,
  );
}
