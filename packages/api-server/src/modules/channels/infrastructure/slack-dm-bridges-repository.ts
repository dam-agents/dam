import type { Db, DbTx } from "db";
import {
  and,
  channels,
  eq,
  identityLinks,
  slackDmBridges,
  slackDmOptOuts,
  slackInstalls,
  slackOwnedThreads,
  sql,
} from "db";
import { ChannelType } from "api-server-api";
import {
  insertEmailIdentityLinkIfAbsent,
  type IdentityLinkSource,
} from "./identity-links-repository.js";

export type SlackDmBridgeState = "active" | "revoking" | "revoked";

export interface SlackDmBridge {
  agentId: string;
  teamId: string;
  dmChannelId: string;
  ownerSub: string;
  slackUserId: string;
  state: SlackDmBridgeState;
  generation: number;
  /* UNIT_BOUNDARY_DESCRIPTION: the row's own birthday. A revoke computed from a
   * record names it as well as the generation, so a row recreated after the read
   * — one that starts its own generations — is told apart from the one read. */
  createdAt: Date;
  helloClaimedAt: Date | null;
  helloClaimToken: string | null;
  helloPostedAt: Date | null;
}

export interface SlackDmLink {
  keycloakSub: string;
  source: IdentityLinkSource;
  teamId: string | null;
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: What a connect settled, and whether this call was
 * the one that made it. A refusal still reports the link it found, because the
 * caller must never overwrite or delete a link another person proved. A person
 * who pressed Disconnect has no link to report: nothing was read for them.
 */
export type SlackDmSettleResult =
  | {
      ok: true;
      link: SlackDmLink;
      linkCreated: boolean;
      binding: { created: boolean; isDefault: boolean };
      bridge: {
        created: boolean;
        state: SlackDmBridgeState;
        generation: number;
      };
    }
  | {
      ok: false;
      code: "linked-to-another-account" | "linked-to-another-workspace";
      link: SlackDmLink;
    }
  | { ok: false; code: "opted-out" };

/** UNIT_BOUNDARY_DESCRIPTION: what a connect asks the store to settle;
 *  `insertEmailLink` is the pairing writing the link it found the person by,
 *  which only ever inserts. */
export interface SlackDmSettleInput {
  ownerSub: string;
  agentId: string;
  teamId: string;
  dmChannelId: string;
  slackUserId: string;
  insertEmailLink: boolean;
}

/** UNIT_BOUNDARY_DESCRIPTION: a binding is its (Agent, workspace, conversation)
 *  triple, so every Bridge read, claim and delete names the workspace too: two
 *  workspaces may share a conversation id, and releasing one must not release
 *  the other. Exported for the check that renders it. */
export const slackBindingInConversation = (
  teamId: string,
  dmChannelId: string,
) =>
  and(
    eq(channels.type, ChannelType.Slack),
    sql`coalesce(${channels.config}->>'teamId', '') = ${teamId}`,
    sql`${channels.config}->>'slackChannelId' = ${dmChannelId}`,
  );

/** UNIT_BOUNDARY_DESCRIPTION: when this person closed their DM with the app in
 *  this workspace, or null when they never did, so a bind can tell an
 *  authorization minted after the press from one that predates it. */
export function findDmOptOutSince(db: Db | DbTx) {
  return async (teamId: string, slackUserId: string): Promise<Date | null> => {
    const rows = await db
      .select({ createdAt: slackDmOptOuts.createdAt })
      .from(slackDmOptOuts)
      .where(
        and(
          eq(slackDmOptOuts.teamId, teamId),
          eq(slackDmOptOuts.slackUserId, slackUserId),
        ),
      )
      .limit(1);
    return rows[0]?.createdAt ?? null;
  };
}

/** UNIT_BOUNDARY_DESCRIPTION: whether this person closed their DM with the app in
 *  this workspace. It is the one read the pairing, the one-click proof and an
 *  explicit connect share, so a person who pressed Disconnect is not paired back
 *  by their mailbox; with no row it answers no and nothing changes. */
export function findDmOptOut(db: Db | DbTx) {
  return async (teamId: string, slackUserId: string): Promise<boolean> =>
    (
      await db
        .select({ slackUserId: slackDmOptOuts.slackUserId })
        .from(slackDmOptOuts)
        .where(
          and(
            eq(slackDmOptOuts.teamId, teamId),
            eq(slackDmOptOuts.slackUserId, slackUserId),
          ),
        )
        .limit(1)
    ).length > 0;
}

function toBridge(row: typeof slackDmBridges.$inferSelect): SlackDmBridge {
  return {
    agentId: row.agentId,
    teamId: row.teamId,
    dmChannelId: row.dmChannelId,
    ownerSub: row.ownerSub,
    slackUserId: row.slackUserId,
    state: row.state,
    generation: row.generation,
    createdAt: row.createdAt,
    helloClaimedAt: row.helloClaimedAt,
    helloClaimToken: row.helloClaimToken,
    helloPostedAt: row.helloPostedAt,
  };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The one serialization point for a Slack identity.
 * A Slack user id is the identity's real key — `identity_links` is keyed by it
 * alone, across workspaces — so the lock is taken on the user, not on the
 * workspace and user together: otherwise a revoke in one workspace and a
 * sign-in in another, for the same person, take different locks while touching
 * the same identity row.
 *
 * Every write to that person's link, Bridge state or opt-out mark takes it
 * first, and a write to a DM's bindings or records takes the conversation's lock
 * after it — never before it, and never instead of it. The locks exist before
 * any row does, which is what serializes a connect that inserts the first link
 * against a sign-in that proves a different owner, and a Disconnect against the
 * bind, the revoke or the settings change that touches the same DM. Row order
 * matters only inside one such write: the press and the bind move the identity
 * row, then the records, then the bindings, then the threads. A write that is one
 * row of one table — a hello claim, the in-chat unbind's deletion — is not
 * serialized against the conversation, because nothing reads that row back
 * before writing it.
 */
export async function lockSlackDm(
  tx: DbTx,
  slackUserId: string,
): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`slack-dm:${slackUserId}`}, 0))`,
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the second lock of a DM's writers, taken after the
 * person's and never instead of it: a writer that knows which conversation it
 * writes but not which Slack person the DM reaches — a connect from the web app
 * — still queues behind the Disconnect that closes that same conversation. The
 * key is the conversation alone, because the app's 1:1 DM with a person is one
 * conversation whatever workspace a binding recorded, and the press closes it
 * in every workspace that holds it.
 */
export async function lockSlackDmConversation(
  tx: DbTx,
  dmChannelId: string,
): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`slack-dm-conv:${dmChannelId}`}, 0))`,
  );
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: The Bridge's own record of what it settled, and
 * the writes that keep undoing it possible. The record exists because a revoke
 * must not depend on live Slack answers, on a binding another path may have
 * deleted, or on a link a logout already removed: it names the exact
 * destination — agent, workspace, DM, person — and its state is what stops
 * turns and delivery there, including after a revoke that failed halfway.
 *
 * A connect settles under one transaction and one row lock: the link is
 * inserted or read `for update`, so a concurrent Keycloak sign-in cannot swap
 * the owner underneath it; the binding is created only when absent, inside the
 * workspace it was proven in; and the record's insert answers whether this call
 * created it, which is the only caller that may greet.
 */
export function createSlackDmBridgesRepository(db: Db) {
  const tx = <T>(fn: (tx: DbTx) => Promise<T>) => db.transaction(fn);

  async function settleConnect(
    input: SlackDmSettleInput,
  ): Promise<SlackDmSettleResult> {
    try {
      const settled = await tx(async (t) => {
        await lockSlackDm(t, input.slackUserId);
        await lockSlackDmConversation(t, input.dmChannelId);
        /* UNIT_BOUNDARY_DESCRIPTION: Disconnect's mark is read under the same
         * locks the Get started bind clears it under, so a pairing that starts
         * as the person closes the DM either sees the mark or runs before it,
         * and never slips between the two. */
        if (await findDmOptOut(t)(input.teamId, input.slackUserId))
          throw new OptedOut();
        const linkCreated = input.insertEmailLink
          ? await insertEmailIdentityLinkIfAbsent(t)(
              "slack",
              input.slackUserId,
              input.ownerSub,
              input.teamId,
            )
          : false;
        const locked = (
          await t
            .select({
              keycloakSub: identityLinks.keycloakSub,
              source: identityLinks.source,
              teamId: identityLinks.teamId,
            })
            .from(identityLinks)
            .where(
              and(
                eq(identityLinks.provider, "slack"),
                eq(identityLinks.externalUserId, input.slackUserId),
              ),
            )
            .limit(1)
            .for("update")
        )[0];
        if (!locked)
          throw new Error("identity link vanished under the connect");
        const link: SlackDmLink = {
          keycloakSub: locked.keycloakSub,
          source: locked.source === "email" ? "email" : "oauth",
          teamId: locked.teamId,
        };
        if (link.keycloakSub !== input.ownerSub)
          throw new LinkedElsewhere("linked-to-another-account", link);
        if (link.teamId !== null && link.teamId !== input.teamId)
          throw new LinkedElsewhere("linked-to-another-workspace", link);

        const existing = (
          await t
            .select({ config: channels.config })
            .from(channels)
            .where(
              and(
                eq(channels.agentId, input.agentId),
                slackBindingInConversation(input.teamId, input.dmChannelId),
              ),
            )
            .limit(1)
        )[0];
        let created = false;
        if (!existing) {
          const inserted = await t
            .insert(channels)
            .values({
              agentId: input.agentId,
              owner: input.ownerSub,
              type: ChannelType.Slack,
              config: {
                slackChannelId: input.dmChannelId,
                teamId: input.teamId,
              },
            })
            .onConflictDoNothing()
            .returning({ agentId: channels.agentId });
          created = inserted.length > 0;
        }
        const isDefault = await claimDefaultIfVacant(
          t,
          input.agentId,
          input.teamId,
          input.dmChannelId,
        );

        /* UNIT_BOUNDARY_DESCRIPTION: whatever this person's other records say,
         * only the identity just settled here may keep one: a record settled by
         * an owner or workspace that no longer holds the link is retired in the
         * same transaction, so a disproved pairing cannot stay open. */
        await t
          .update(slackDmBridges)
          .set({ state: "revoking", updatedAt: sql`now()` })
          .where(
            and(
              eq(slackDmBridges.slackUserId, input.slackUserId),
              sql`(${slackDmBridges.ownerSub} <> ${input.ownerSub} or ${slackDmBridges.teamId} <> ${input.teamId})`,
              sql`${slackDmBridges.state} <> 'revoked'`,
            ),
          );

        const bridge = (
          await t
            .insert(slackDmBridges)
            .values({
              agentId: input.agentId,
              teamId: input.teamId,
              dmChannelId: input.dmChannelId,
              ownerSub: input.ownerSub,
              slackUserId: input.slackUserId,
              state: "active",
            })
            .onConflictDoUpdate({
              target: [
                slackDmBridges.agentId,
                slackDmBridges.teamId,
                slackDmBridges.dmChannelId,
              ],
              set: {
                ownerSub: input.ownerSub,
                slackUserId: input.slackUserId,
                state: "active",
                generation: sql`${slackDmBridges.generation} + 1`,
                /* UNIT_BOUNDARY_DESCRIPTION: a reopen greets again, since the
                 * DM was closed and is being handed back; a re-connect of a DM
                 * that stayed open keeps the greeting it already posted. */
                helloPostedAt: sql`case when ${slackDmBridges.state} = 'active' then ${slackDmBridges.helloPostedAt} else null end`,
                helloClaimedAt: sql`case when ${slackDmBridges.state} = 'active' then ${slackDmBridges.helloClaimedAt} else null end`,
                helloClaimToken: sql`case when ${slackDmBridges.state} = 'active' then ${slackDmBridges.helloClaimToken} else null end`,
                updatedAt: sql`now()`,
              },
            })
            .returning({
              inserted: sql<boolean>`xmax = 0`,
              state: slackDmBridges.state,
              generation: slackDmBridges.generation,
            })
        )[0]!;

        return {
          link,
          linkCreated,
          binding: { created, isDefault },
          bridge: {
            created: bridge.inserted,
            state: bridge.state,
            generation: bridge.generation,
          },
        };
      });
      return { ok: true, ...settled };
    } catch (err) {
      if (err instanceof OptedOut) return { ok: false, code: "opted-out" };
      if (err instanceof LinkedElsewhere)
        return { ok: false, code: err.code, link: err.link };
      throw err;
    }
  }

  async function claimDefaultIfVacant(
    t: DbTx,
    agentId: string,
    teamId: string,
    dmChannelId: string,
  ): Promise<boolean> {
    const taken = (
      await t
        .select({ agentId: channels.agentId })
        .from(channels)
        .where(
          and(
            slackBindingInConversation(teamId, dmChannelId),
            sql`${channels.config}->>'default' = 'true'`,
          ),
        )
        .limit(1)
    )[0];
    if (taken) return taken.agentId === agentId;
    const claimed = await t
      .update(channels)
      .set({ config: sql`${channels.config} || '{"default": true}'::jsonb` })
      .where(
        and(
          eq(channels.agentId, agentId),
          slackBindingInConversation(teamId, dmChannelId),
        ),
      )
      .returning({ agentId: channels.agentId });
    return claimed.length > 0;
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: Release one recorded pairing in one transaction
   * under the user's lock: the generation this revoke was read from is checked,
   * every delete runs while nothing else can write, and only then is the record
   * marked. A revoke that started before a reconnect therefore deletes nothing
   * at all, and a failed transaction leaves the record exactly as it was, so
   * nobody reports a closure or a cleanup that did not happen.
   */
  async function revokeBridge(input: {
    agentId: string;
    teamId: string;
    dmChannelId: string;
    slackUserId: string;
    ownerSub: string;
    generation: number;
    /* UNIT_BOUNDARY_DESCRIPTION: the row the revoke was computed from, so a row
     * created after it — a recreated pairing starts at its own generation and
     * keeps its own birthday — is told apart from the one it read. */
    createdAt: Date;
  }): Promise<
    | { outcome: "revoked"; threadsReleased: number; linksRemoved: number }
    | { outcome: "superseded" | "absent" }
  > {
    return tx(async (t) => {
      await lockSlackDm(t, input.slackUserId);
      await lockSlackDmConversation(t, input.dmChannelId);
      /* UNIT_BOUNDARY_DESCRIPTION: the identity row is taken before the Bridge
       * row on every path, so a sign-in waiting to rewrite the link and a
       * revoke waiting to delete it queue in one order instead of deadlocking. */
      await t
        .select({ keycloakSub: identityLinks.keycloakSub })
        .from(identityLinks)
        .where(
          and(
            eq(identityLinks.provider, "slack"),
            eq(identityLinks.externalUserId, input.slackUserId),
          ),
        )
        .limit(1)
        .for("update");
      const record = (
        await t
          .select()
          .from(slackDmBridges)
          .where(
            and(
              eq(slackDmBridges.agentId, input.agentId),
              eq(slackDmBridges.teamId, input.teamId),
              eq(slackDmBridges.dmChannelId, input.dmChannelId),
            ),
          )
          .limit(1)
          .for("update")
      )[0];
      if (!record) return { outcome: "absent" as const };
      if (
        record.generation !== input.generation ||
        record.createdAt.getTime() !== input.createdAt.getTime() ||
        record.state === "revoked"
      )
        return { outcome: "superseded" as const };

      await t
        .update(slackDmBridges)
        .set({ state: "revoking", updatedAt: sql`now()` })
        .where(
          and(
            eq(slackDmBridges.agentId, input.agentId),
            eq(slackDmBridges.teamId, input.teamId),
            eq(slackDmBridges.dmChannelId, input.dmChannelId),
          ),
        );
      await t
        .delete(channels)
        .where(
          and(
            eq(channels.agentId, input.agentId),
            slackBindingInConversation(input.teamId, input.dmChannelId),
          ),
        );
      const threads = await t
        .delete(slackOwnedThreads)
        .where(
          and(
            eq(slackOwnedThreads.agentId, input.agentId),
            eq(slackOwnedThreads.channelId, input.dmChannelId),
            eq(slackOwnedThreads.teamId, input.teamId),
          ),
        )
        .returning({ threadTs: slackOwnedThreads.threadTs });
      const left = await t
        .select({ agentId: channels.agentId })
        .from(channels)
        .where(slackBindingInConversation(input.teamId, input.dmChannelId));
      const links =
        left.length === 0
          ? await t
              .delete(identityLinks)
              .where(
                and(
                  eq(identityLinks.provider, "slack"),
                  eq(identityLinks.externalUserId, input.slackUserId),
                  eq(identityLinks.source, "email"),
                  eq(identityLinks.teamId, input.teamId),
                  eq(identityLinks.keycloakSub, input.ownerSub),
                ),
              )
              .returning({ externalUserId: identityLinks.externalUserId })
          : [];
      await t
        .update(slackDmBridges)
        .set({ state: "revoked", updatedAt: sql`now()` })
        .where(
          and(
            eq(slackDmBridges.agentId, input.agentId),
            eq(slackDmBridges.teamId, input.teamId),
            eq(slackDmBridges.dmChannelId, input.dmChannelId),
          ),
        );
      return {
        outcome: "revoked" as const,
        threadsReleased: threads.length,
        linksRemoved: links.length,
      };
    });
  }

  /* UNIT_BOUNDARY_DESCRIPTION: the workspace the one link of a Slack person
   * names, read under the transaction that is about to act on it: the workspace
   * it recorded, or — only while this install set serves exactly one workspace —
   * the link that recorded none. A link proven elsewhere names nobody here, so a
   * sign-in that moved the same person to another workspace between the Home
   * page and the write is refused rather than acted on. */
  async function linkNamesWorkspace(
    t: DbTx,
    input: {
      slackUserId: string;
      ownerSub: string;
      teamId: string;
    },
  ): Promise<boolean> {
    if (input.ownerSub === "") return false;
    const link = (
      await t
        .select({
          keycloakSub: identityLinks.keycloakSub,
          teamId: identityLinks.teamId,
        })
        .from(identityLinks)
        .where(
          and(
            eq(identityLinks.provider, "slack"),
            eq(identityLinks.externalUserId, input.slackUserId),
          ),
        )
        .limit(1)
        .for("update")
    )[0];
    if (link === undefined || link.keycloakSub !== input.ownerSub) return false;
    if (link.teamId === input.teamId) return true;
    if (link.teamId !== null) return false;
    const served = await t
      .select({ teamId: slackInstalls.teamId })
      .from(slackInstalls)
      .where(eq(slackInstalls.credentialState, "active"));
    return served.length === 1 && served[0]!.teamId === input.teamId;
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: Disconnect, pressed on the Home tab: one
   * transaction, under the person's lock and then the conversation's. The
   * app's DM with that person is one conversation, so every Agent's binding to
   * it goes, whatever workspace or owner recorded it, together with the threads
   * those Agents opened there; only the clicker's own link goes, and only in
   * the workspace the press was made in. The DM's *active* Bridge records go with
   * it — a record released by another command is that Agent's own veto and stays
   * — so the press closes this DM without refusing that Agent anywhere else.
   * A mark remembers the press, and a second press of the same person's button
   * answers that the DM was already closed rather than failing, so a retried
   * press can finish what an earlier one could not.
   */
  async function disconnectDm(input: {
    teamId: string;
    dmChannelId: string;
    slackUserId: string;
    ownerSub: string;
  }): Promise<"closed" | "was-closed"> {
    return tx(async (t) => {
      await lockSlackDm(t, input.slackUserId);
      await lockSlackDmConversation(t, input.dmChannelId);
      const marked = await findDmOptOut(t)(input.teamId, input.slackUserId);
      if (marked) return "was-closed" as const;
      if (!(await linkNamesWorkspace(t, input))) throw new LinkGone();
      await t
        .delete(slackDmBridges)
        .where(
          and(
            eq(slackDmBridges.dmChannelId, input.dmChannelId),
            eq(slackDmBridges.state, "active"),
          ),
        );
      await t
        .delete(channels)
        .where(
          and(
            eq(channels.type, ChannelType.Slack),
            sql`${channels.config}->>'slackChannelId' = ${input.dmChannelId}`,
          ),
        );
      await t
        .delete(slackOwnedThreads)
        .where(eq(slackOwnedThreads.channelId, input.dmChannelId));
      await t
        .delete(identityLinks)
        .where(
          and(
            eq(identityLinks.provider, "slack"),
            eq(identityLinks.externalUserId, input.slackUserId),
            eq(identityLinks.keycloakSub, input.ownerSub),
          ),
        );
      await t
        .insert(slackDmOptOuts)
        .values({
          teamId: input.teamId,
          slackUserId: input.slackUserId,
        })
        .onConflictDoNothing();
      return "closed" as const;
    });
  }

  /* UNIT_BOUNDARY_DESCRIPTION: how a person comes back after Disconnect, in the
   * bind's own transaction: first a read-only decision under both locks — no
   * mark means this bind is an ordinary one and nothing of the press is touched,
   * a mark the flow predates or a person the link no longer names is a refusal,
   * and only a current authorization answers `reopen` — and then, once the
   * binding itself stands, the mark is consumed. A bind that fails between the
   * two leaves the mark exactly where the person left it. */
  async function rejoinEligible(
    t: DbTx,
    input: {
      teamId: string;
      dmChannelId: string;
      slackUserId: string;
      ownerSub: string;
      /* UNIT_BOUNDARY_DESCRIPTION: when the flow that names this bind was
       * minted: a press after it means the flow is an old authorization, and an
       * old authorization never undoes a newer one. */
      authorizedAt: number;
    },
  ): Promise<"reopen" | "none" | "refuse"> {
    await lockSlackDm(t, input.slackUserId);
    await lockSlackDmConversation(t, input.dmChannelId);
    const mark = await findDmOptOutSince(t)(input.teamId, input.slackUserId);
    if (mark === null) return "none";
    if (mark.getTime() > input.authorizedAt) return "refuse";
    if (!(await linkNamesWorkspace(t, input))) return "refuse";
    return "reopen";
  }

  async function rejoinConsume(
    t: DbTx,
    input: { teamId: string; slackUserId: string },
  ): Promise<void> {
    await lockSlackDm(t, input.slackUserId);
    await t
      .delete(slackDmOptOuts)
      .where(
        and(
          eq(slackDmOptOuts.teamId, input.teamId),
          eq(slackDmOptOuts.slackUserId, input.slackUserId),
        ),
      );
  }

  /* UNIT_BOUNDARY_DESCRIPTION: whether this owner still holds a Slack identity in
   * that workspace, asked inside the write that is about to bind their DM: a
   * preflight can pass a moment before a Disconnect removes the link, and a bind
   * that waited for it must not install what that press closed. */
  async function ownerLinkedIn(
    t: DbTx,
    input: { ownerSub: string; teamId: string },
  ): Promise<boolean> {
    const rows = await t
      .select({ teamId: identityLinks.teamId })
      .from(identityLinks)
      .where(
        and(
          eq(identityLinks.provider, "slack"),
          eq(identityLinks.keycloakSub, input.ownerSub),
        ),
      );
    if (rows.some((row) => row.teamId === input.teamId)) return true;
    if (!rows.some((row) => row.teamId === null)) return false;
    const served = await t
      .select({ teamId: slackInstalls.teamId })
      .from(slackInstalls)
      .where(eq(slackInstalls.credentialState, "active"));
    return served.length === 1 && served[0]!.teamId === input.teamId;
  }

  const dmBound = {
    lock: (t: DbTx, input: { dmChannelId: string }) =>
      lockSlackDmConversation(t, input.dmChannelId),
    eligible: rejoinEligible,
    consume: rejoinConsume,
    ownerLinked: ownerLinkedIn,
  };

  return {
    settleConnect,
    revokeBridge,
    disconnectDm,
    dmBound,
    optedOut: findDmOptOut(db),

    async find(
      agentId: string,
      teamId: string,
      dmChannelId: string,
    ): Promise<SlackDmBridge | null> {
      const rows = await db
        .select()
        .from(slackDmBridges)
        .where(
          and(
            eq(slackDmBridges.agentId, agentId),
            eq(slackDmBridges.teamId, teamId),
            eq(slackDmBridges.dmChannelId, dmChannelId),
          ),
        )
        .limit(1);
      return rows[0] ? toBridge(rows[0]) : null;
    },

    async listForAgent(agentId: string): Promise<SlackDmBridge[]> {
      const rows = await db
        .select()
        .from(slackDmBridges)
        .where(eq(slackDmBridges.agentId, agentId));
      return rows.map(toBridge);
    },

    async closedFor(
      agentId: string,
      channelId: string,
    ): Promise<{ teamId: string; dmChannelId: string }[]> {
      const rows = await db
        .select({
          teamId: slackDmBridges.teamId,
          dmChannelId: slackDmBridges.dmChannelId,
        })
        .from(slackDmBridges)
        .where(
          and(
            eq(slackDmBridges.agentId, agentId),
            eq(slackDmBridges.dmChannelId, channelId),
            sql`${slackDmBridges.state} <> 'active'`,
          ),
        );
      return rows;
    },

    async listForConversation(
      teamId: string,
      dmChannelId: string,
    ): Promise<SlackDmBridge[]> {
      const rows = await db
        .select()
        .from(slackDmBridges)
        .where(
          and(
            eq(slackDmBridges.teamId, teamId),
            eq(slackDmBridges.dmChannelId, dmChannelId),
          ),
        );
      return rows.map(toBridge);
    },

    /** UNIT_BOUNDARY_DESCRIPTION: whether turns and delivery into that DM are
     *  closed. A record that is not `active` — or one this call could not read
     *  at all — answers closed. */
    async blocked(
      agentId: string,
      teamId: string,
      dmChannelId: string,
    ): Promise<boolean> {
      const rows = await db
        .select({ state: slackDmBridges.state })
        .from(slackDmBridges)
        .where(
          and(
            eq(slackDmBridges.agentId, agentId),
            eq(slackDmBridges.teamId, teamId),
            eq(slackDmBridges.dmChannelId, dmChannelId),
          ),
        )
        .limit(1);
      return rows[0] === undefined ? false : rows[0].state !== "active";
    },

    /** UNIT_BOUNDARY_DESCRIPTION: the greeting is claimed, recorded and
     *  released under the user's lock and owned by the token the claim returns,
     *  so exactly one attempt may finish: a claim taken over after going stale
     *  leaves the earlier sender unable to record or release anything, and a
     *  reconnect's fresh generation cannot have its greeting bookkeeping
     *  overwritten by the attempt it superseded. */
    async claimHello(
      agentId: string,
      teamId: string,
      dmChannelId: string,
      slackUserId: string,
    ): Promise<string | null> {
      return tx(async (t) => {
        await lockSlackDm(t, slackUserId);
        const token = crypto.randomUUID();
        const claimed = await t
          .update(slackDmBridges)
          .set({
            helloClaimedAt: sql`now()`,
            helloClaimToken: token,
            updatedAt: sql`now()`,
          })
          .where(
            and(
              eq(slackDmBridges.agentId, agentId),
              eq(slackDmBridges.teamId, teamId),
              eq(slackDmBridges.dmChannelId, dmChannelId),
              eq(slackDmBridges.state, "active"),
              sql`${slackDmBridges.helloPostedAt} is null`,
              sql`(${slackDmBridges.helloClaimedAt} is null or ${slackDmBridges.helloClaimedAt} < now() - interval '5 minutes')`,
            ),
          )
          .returning({ agentId: slackDmBridges.agentId });
        return claimed.length > 0 ? token : null;
      });
    },

    async recordHello(
      agentId: string,
      teamId: string,
      dmChannelId: string,
      slackUserId: string,
      token: string,
    ): Promise<boolean> {
      return tx(async (t) => {
        await lockSlackDm(t, slackUserId);
        const recorded = await t
          .update(slackDmBridges)
          .set({
            helloPostedAt: sql`now()`,
            helloClaimedAt: null,
            helloClaimToken: null,
            updatedAt: sql`now()`,
          })
          .where(
            and(
              eq(slackDmBridges.agentId, agentId),
              eq(slackDmBridges.teamId, teamId),
              eq(slackDmBridges.dmChannelId, dmChannelId),
              eq(slackDmBridges.helloClaimToken, token),
            ),
          )
          .returning({ agentId: slackDmBridges.agentId });
        return recorded.length > 0;
      });
    },

    async releaseHello(
      agentId: string,
      teamId: string,
      dmChannelId: string,
      slackUserId: string,
      token: string,
    ): Promise<boolean> {
      return tx(async (t) => {
        await lockSlackDm(t, slackUserId);
        const released = await t
          .update(slackDmBridges)
          .set({
            helloClaimedAt: null,
            helloClaimToken: null,
            updatedAt: sql`now()`,
          })
          .where(
            and(
              eq(slackDmBridges.agentId, agentId),
              eq(slackDmBridges.teamId, teamId),
              eq(slackDmBridges.dmChannelId, dmChannelId),
              eq(slackDmBridges.helloClaimToken, token),
              sql`${slackDmBridges.helloPostedAt} is null`,
            ),
          )
          .returning({ agentId: slackDmBridges.agentId });
        return released.length > 0;
      });
    },

    /** UNIT_BOUNDARY_DESCRIPTION: the binding release a revoke needs, scoped by
     *  the workspace it was proven in, so a conversation id two workspaces
     *  share loses only its own row. */
    async releaseBinding(
      agentId: string,
      teamId: string,
      dmChannelId: string,
    ): Promise<void> {
      await db
        .delete(channels)
        .where(
          and(
            eq(channels.agentId, agentId),
            slackBindingInConversation(teamId, dmChannelId),
          ),
        );
    },

    async bindingsInConversation(
      teamId: string,
      dmChannelId: string,
    ): Promise<{ agentId: string; owner: string }[]> {
      const rows = await db
        .select({ agentId: channels.agentId, owner: channels.owner })
        .from(channels)
        .where(slackBindingInConversation(teamId, dmChannelId));
      return rows;
    },
  };
}

class LinkedElsewhere extends Error {
  constructor(
    readonly code: "linked-to-another-account" | "linked-to-another-workspace",
    readonly link: SlackDmLink,
  ) {
    super(code);
  }
}

/** UNIT_BOUNDARY_DESCRIPTION: the locked link no longer names the person Disconnect
 *  or the bind was resolved for, in the workspace it was resolved in, so the
 *  transaction is refused rather than acting on what a concurrent sign-in
 *  settled. */
class LinkGone extends Error {
  constructor() {
    super("the link this write was resolved for is gone");
  }
}

/** UNIT_BOUNDARY_DESCRIPTION: the person pressed Disconnect, so a pairing must
 *  leave them exactly as they are until a completed Get started bind brings
 *  them back. */
class OptedOut extends Error {
  constructor() {
    super("the person closed this DM");
  }
}

export type SlackDmBridgesRepository = ReturnType<
  typeof createSlackDmBridgesRepository
>;
