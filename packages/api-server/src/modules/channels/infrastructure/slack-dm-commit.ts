import { createHash } from "node:crypto";
import type { DbTx } from "db";
import {
  agents,
  and,
  channels,
  connectionGrants,
  connections,
  eq,
  identityLinks,
  slackDmBridges,
  sql,
} from "db";
import { ChannelType, DAM_TEMPLATE_ID } from "api-server-api";
import { isUniqueViolation } from "../../../core/db-errors.js";
import {
  savedPairMatches,
  type DmCreatePlan,
} from "../domain/slack-dm-actions.js";
import { lockSlackDm } from "./slack-dm-bridges-repository.js";
import { readIdentityLinkGeneration } from "./identity-links-repository.js";

/* UNIT_BOUNDARY_DESCRIPTION: what a DM change's binding is written under: the
 * identities the card was drawn with, the two Agents that must not be confused —
 * the assistant whose DM this is, whose binding is the proof the DM still
 * reaches it, and the reserved Agent the change creates, whose channel binding is
 * the change — and the plan it was approved with. */
export interface SlackDmCommitRef {
  ownerSub: string;
  assistantAgentId: string;
  destinationAgentId: string;
  teamId: string;
  channelId: string;
  imId: string;
  slackUserId: string;
  bindingGeneration: string;
  linkGeneration: string;
  plan: DmCreatePlan;
}

/* UNIT_BOUNDARY_DESCRIPTION: which live binding a decision was taken under: its
 * exact owner, workspace and conversation, the Agent it reaches, the time the row
 * was made, and the Bridge's own record, whose state and reconnect count move
 * when the pairing is reopened. A row rewritten in place (an owner, a workspace
 * or a post-only change keeps its creation time) and a reconnect are therefore
 * both a different generation, and a card drawn before either cannot commit. */
export function slackBindingGeneration(input: {
  agentId: string;
  owner: string;
  teamId: string;
  imId: string;
  createdAt: Date;
  bridge: { state: string; generation: number } | null;
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        input.agentId,
        input.owner,
        input.teamId,
        input.imId,
        input.createdAt.toISOString(),
        input.bridge?.state ?? "none",
        input.bridge?.generation ?? 0,
      ]),
    )
    .digest("hex");
}

/* UNIT_BOUNDARY_DESCRIPTION: the exact Connection set an Agent of this change may
 * hold: every Connection the card named, each with the Connection's own
 * credential and no scope of its own, and at most the ordinary platform grant —
 * the platform Connection with the reach that admits it to nothing but itself. A
 * wider platform reach, an unrelated Connection or a scoped grant of a named one
 * is a mismatch, and nothing is shared. */
async function grantsMatch(tx: DbTx, ref: SlackDmCommitRef): Promise<boolean> {
  const rows = await tx
    .select({
      connectionId: connectionGrants.connectionId,
      scope: connectionGrants.scope,
      toolAccess: connectionGrants.toolAccess,
      templateId: connections.templateId,
    })
    .from(connectionGrants)
    .innerJoin(connections, eq(connections.id, connectionGrants.connectionId))
    .where(eq(connectionGrants.agentId, ref.destinationAgentId));
  const promised = new Set(ref.plan.connectionIds);
  for (const row of rows) {
    if (promised.delete(row.connectionId)) {
      if (row.scope !== null || row.toolAccess !== null) return false;
      continue;
    }
    const scope = row.scope as { kind?: unknown; reach?: unknown } | null;
    const ordinary =
      row.templateId === DAM_TEMPLATE_ID &&
      row.toolAccess === null &&
      scope?.kind === "platform" &&
      scope.reach === "own";
    if (!ordinary) return false;
  }
  return promised.size === 0;
}

/* UNIT_BOUNDARY_DESCRIPTION: the commit's proof, read on its own transaction
 * after taking the lock every writer of this person's identity takes, so a
 * concurrent unlink, reassignment, reconnect or grant change cannot slip between
 * this read and the binding: the live identity link as the incarnation the card
 * stored, the assistant's live binding to this DM as the generation the card
 * stored, and the Agent's saved configuration and exact grants as the plan the
 * card showed. False aborts the transaction and nothing is written. */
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
  if (
    (await readIdentityLinkGeneration(tx, "slack", ref.slackUserId)) !==
    ref.linkGeneration
  )
    return false;

  const saved = (
    await tx
      .select({
        sessionPair: agents.sessionPair,
        channelSessionPair: agents.channelSessionPair,
      })
      .from(agents)
      .where(eq(agents.id, ref.destinationAgentId))
      .limit(1)
      .for("update")
  )[0];
  if (
    !saved ||
    saved.channelSessionPair !== null ||
    !savedPairMatches(saved.sessionPair, ref.plan)
  )
    return false;
  if (!(await grantsMatch(tx, ref))) return false;

  const binding = (
    await tx
      .select({ owner: channels.owner, createdAt: channels.createdAt })
      .from(channels)
      .where(
        and(
          eq(channels.agentId, ref.assistantAgentId),
          eq(channels.owner, ref.ownerSub),
          eq(channels.type, ChannelType.Slack),
          sql`${channels.config}->>'slackChannelId' = ${ref.imId}`,
          sql`${channels.config}->>'teamId' = ${ref.teamId}`,
          sql`coalesce(${channels.config}->>'postOnly', 'false') <> 'true'`,
        ),
      )
      .limit(1)
      .for("update")
  )[0];
  if (!binding) return false;
  const bridge = (
    await tx
      .select({
        state: slackDmBridges.state,
        generation: slackDmBridges.generation,
      })
      .from(slackDmBridges)
      .where(
        and(
          eq(slackDmBridges.agentId, ref.assistantAgentId),
          eq(slackDmBridges.teamId, ref.teamId),
          eq(slackDmBridges.dmChannelId, ref.imId),
        ),
      )
      .limit(1)
      .for("update")
  )[0];
  return (
    slackBindingGeneration({
      agentId: ref.assistantAgentId,
      owner: binding.owner,
      teamId: ref.teamId,
      imId: ref.imId,
      createdAt: binding.createdAt,
      bridge: bridge
        ? { state: bridge.state, generation: bridge.generation }
        : null,
    }) === ref.bindingGeneration
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: the change itself: the reserved Agent is bound to the
 * channel in that workspace, and becomes its default there only when this
 * workspace's conversation has none. The binding is inserted, never written over:
 * a row already holding that Agent and conversation means the change is no longer
 * the one the card showed, so the transaction refuses instead of replacing what
 * someone else connected. */
export async function writeSlackDmCommit(
  tx: DbTx,
  ref: SlackDmCommitRef,
): Promise<void> {
  const inserted = await tx
    .insert(channels)
    .values({
      agentId: ref.destinationAgentId,
      owner: ref.ownerSub,
      type: ChannelType.Slack,
      config: { slackChannelId: ref.channelId, teamId: ref.teamId },
    })
    .onConflictDoNothing()
    .returning({ agentId: channels.agentId });
  if (inserted.length === 0)
    throw new Error("the channel already has a binding");
  try {
    await tx
      .update(channels)
      .set({ config: sql`${channels.config} || '{"default": true}'::jsonb` })
      .where(
        and(
          eq(channels.agentId, ref.destinationAgentId),
          eq(channels.owner, ref.ownerSub),
          eq(channels.type, ChannelType.Slack),
          sql`${channels.config}->>'slackChannelId' = ${ref.channelId}`,
          sql`${channels.config}->>'teamId' = ${ref.teamId}`,
          sql`NOT EXISTS (
            SELECT 1 FROM channels d
            WHERE d.type = ${ChannelType.Slack}
              AND d.config->>'slackChannelId' = ${ref.channelId}
              AND d.config->>'teamId' = ${ref.teamId}
              AND d.config->>'default' = 'true'
          )`,
        ),
      );
  } catch (err) {
    if (!isUniqueViolation(err, "channels_slack_default_agent_idx")) throw err;
  }
}
