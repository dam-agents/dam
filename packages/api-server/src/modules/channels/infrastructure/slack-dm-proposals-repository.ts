import { randomBytes } from "node:crypto";
import {
  and,
  eq,
  isNull,
  lt,
  ne,
  or,
  sql,
  type Db,
  type DbTx,
  slackDmProposals,
} from "db";
import type {
  ChannelAgentProposal,
  DmProposalAnswer,
} from "../domain/slack-dm-actions.js";

export interface SlackDmProposalRow {
  id: string;
  handle: string | null;
  kind: "capability" | "proposal";
  ownerSub: string;
  agentId: string;
  teamId: string;
  imId: string;
  slackUserId: string;
  sourceTs: string;
  revision: string;
  threadTs: string | null;
  bindingGeneration: string;
  linkGeneration: string;
  cardTs: string | null;
  reservedAgentId: string | null;
  change: ChannelAgentProposal | null;
  status: "open" | "claimed" | "applied" | "failed" | "cancelled" | "expired";
  decision: DmProposalAnswer | null;
  claimToken: string | null;
  claimedAt: Date | null;
  proposedAt: Date | null;
  notified: boolean;
  error: string | null;
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date;
}

/* UNIT_BOUNDARY_DESCRIPTION: one owner's, team's and DM's proposals, taken as a
 * transaction-scoped advisory lock before anything is read or written. Two cards
 * for the same DM therefore serialize: the rate window, the replacement of an
 * older card and the mint and revocation of one source's capability each see
 * what the other did. */
async function lockDm(tx: DbTx, key: string): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`slack-dm-actions:${key}`}, 0))`,
  );
}

export type MintOutcome =
  | { ok: true; row: SlackDmProposalRow }
  | { ok: false; reason: "reissued" | "edited" };

export type ProposeOutcome =
  | { ok: true; row: SlackDmProposalRow; replaced: SlackDmProposalRow[] }
  | { ok: false; reason: "spent" | "rate-limit" };

export type CommitOutcome =
  | { ok: true }
  | { ok: false; reason: "not-claimed" | "moved" | "write-failed" };

export interface SlackDmProposalsRepository {
  /* UNIT_BOUNDARY_DESCRIPTION: the capability an eligible turn carries. One row
   * per source message, ever: a redelivery of the same message with the same
   * text gets the same live capability back, an edited one is refused, and one
   * whose capability was already spent or expired is refused too. */
  mintCapability(input: {
    ownerSub: string;
    agentId: string;
    teamId: string;
    imId: string;
    slackUserId: string;
    sourceTs: string;
    revision: string;
    threadTs: string | null;
    bindingGeneration: string;
    linkGeneration: string;
    expiresAt: Date;
  }): Promise<MintOutcome>;
  /* UNIT_BOUNDARY_DESCRIPTION: spends the capability and reserves the card, in
   * one transaction under the DM's lock: the window's reservations are counted
   * before anything is consumed, so a refusal leaves the capability intact and
   * adds no row; the card already open for the same channel is cancelled in the
   * same step. Times come from the database after the lock is held. */
  propose(input: {
    id: string;
    agentId: string;
    handle: string;
    reservedAgentId: string;
    change: ChannelAgentProposal;
    expiresAt: Date;
    windowMs: number;
    cardsPerWindow: number;
  }): Promise<ProposeOutcome>;
  /* UNIT_BOUNDARY_DESCRIPTION: records Slack's message time for the card only
   * while the row is still open; false means a Cancel or a replacement got there
   * first, and the card that was just posted must be retired. */
  setCardTsIfOpen(id: string, cardTs: string): Promise<boolean>;
  byId(id: string): Promise<SlackDmProposalRow | null>;
  byHandle(handle: string): Promise<SlackDmProposalRow | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: the one winner among a click, a Cancel, an
   * expiry and a replacement. The first click persists its answer; a later click
   * of the other answer, or of the same one, changes nothing — a claim is never
   * taken over, because only the sweep ends a stranded one, and it ends it by
   * reporting rather than by running the work again. */
  claim(input: {
    handle: string;
    answer: DmProposalAnswer;
    teamId: string;
    imId: string;
    slackUserId: string;
    cardTs: string;
  }): Promise<SlackDmProposalRow | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: finishes a claim this token holds; an executor
   * whose claim was ended or voided writes nothing. */
  finishClaimed(input: {
    id: string;
    token: string;
    status: "failed" | "cancelled";
    error?: string | null;
  }): Promise<boolean>;
  /* UNIT_BOUNDARY_DESCRIPTION: the one transaction that commits an applied
   * change. It holds the row, requires it still claimed by this token, has the
   * caller prove on this same transaction that the identity link and the IM
   * binding are still the ones the card was drawn under, writes the binding and
   * marks the row applied — or aborts and touches nothing. */
  commitApplied(input: {
    id: string;
    token: string;
    verify: (tx: DbTx) => Promise<boolean>;
    write: (tx: DbTx) => Promise<void>;
  }): Promise<CommitOutcome>;
  /* UNIT_BOUNDARY_DESCRIPTION: marks the join notice before it is sent, for one
   * successful create. False means it was already marked, so nothing is resent. */
  markNotified(id: string): Promise<boolean>;
  /* UNIT_BOUNDARY_DESCRIPTION: a card that never reached Slack, so nothing can be
   * clicked and there is no claim token to finish it with. */
  abandon(id: string, error: string): Promise<void>;
  /* UNIT_BOUNDARY_DESCRIPTION: the live claim's own right to keep going, renewed
   * by one conditional update after the remote reads a click waits on. False
   * means the lease ran out or the sweep ended the row, so the caller must not
   * start an effect. */
  holdClaim(input: { id: string; token: string }): Promise<boolean>;
  /* UNIT_BOUNDARY_DESCRIPTION: the rows whose time is up, as the ids a caller may
   * report on: offers that expired before a click, and claims whose lease ran
   * out. It ends both in SQL alone, invalidating a stranded claim's token, and
   * touches nothing else; whether a card is redrawn is the caller's business. */
  endStale(): Promise<{ expired: string[]; stranded: string[] }>;
  /* UNIT_BOUNDARY_DESCRIPTION: an edit or a delete of the source message takes
   * back the offer it made, under the same lock as minting, while no click has
   * claimed it. */
  revokeSource(input: {
    agentId: string;
    imId: string;
    sourceTs: string;
  }): Promise<SlackDmProposalRow[]>;
  expireTurn(id: string): Promise<void>;
  /* UNIT_BOUNDARY_DESCRIPTION: bounded retention. A terminal row loses the name
   * and purpose it stored an hour after its offer and the row itself a day
   * after; a row that is open or claimed is never touched, because its card or
   * its click still means something. */
  purge(olderThan: Date, scrubBefore: Date): Promise<{ deleted: number }>;
}

function toRow(row: typeof slackDmProposals.$inferSelect): SlackDmProposalRow {
  return {
    id: row.id,
    handle: row.handle,
    kind: row.kind === "proposal" ? "proposal" : "capability",
    ownerSub: row.ownerSub,
    agentId: row.agentId,
    teamId: row.teamId,
    imId: row.imId,
    slackUserId: row.slackUserId,
    sourceTs: row.sourceTs,
    revision: row.revision,
    threadTs: row.threadTs,
    bindingGeneration: row.bindingGeneration,
    linkGeneration: row.linkGeneration,
    cardTs: row.cardTs,
    reservedAgentId: row.reservedAgentId,
    change: (row.change as ChannelAgentProposal | null) ?? null,
    status: row.status as SlackDmProposalRow["status"],
    decision:
      row.decision === "confirm" || row.decision === "cancel"
        ? row.decision
        : null,
    claimToken: row.claimToken,
    claimedAt: row.claimedAt,
    proposedAt: row.proposedAt,
    notified: row.notified,
    error: row.error,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    expiresAt: row.expiresAt,
  };
}

function opaqueId(): string {
  return randomBytes(16).toString("hex");
}

const TERMINAL = ["applied", "failed", "cancelled", "expired"] as const;

/* UNIT_BOUNDARY_DESCRIPTION: how long a claim may stay unfinished before the
 * retention pass declares it stranded. Long enough that a create and its bind
 * finish inside it, short enough that a replica that died mid-apply stops
 * holding its row, and its private text, indefinitely. */
const CLAIM_LEASE_SECONDS = 600;

// UNIT_BOUNDARY_DESCRIPTION: one row per change asked for in a Slack DM, from the capability that lets the assistant propose it to the outcome of the person's click. It exists because the click arrives long after the turn, on whichever replica the socket landed on: only a conditional update there can make one click win over a Cancel, an expiry or a replacement, and only one transaction can write the binding and the outcome together.
export function createSlackDmProposalsRepository(
  db: Db,
): SlackDmProposalsRepository {
  return {
    async mintCapability(input) {
      return db.transaction(async (tx) => {
        await lockDm(tx, `${input.agentId}:${input.imId}:${input.sourceTs}`);
        const written = await tx
          .insert(slackDmProposals)
          .values({
            id: opaqueId(),
            kind: "capability",
            status: "open",
            ...input,
          })
          .onConflictDoNothing()
          .returning();
        if (written[0]) return { ok: true as const, row: toRow(written[0]) };
        const existing = (
          await tx
            .select()
            .from(slackDmProposals)
            .where(
              and(
                eq(slackDmProposals.agentId, input.agentId),
                eq(slackDmProposals.imId, input.imId),
                eq(slackDmProposals.sourceTs, input.sourceTs),
              ),
            )
            .limit(1)
        )[0];
        if (!existing)
          return { ok: false as const, reason: "reissued" as const };
        if (existing.revision !== input.revision)
          return { ok: false as const, reason: "edited" as const };
        const live =
          existing.kind === "capability" &&
          existing.status === "open" &&
          existing.expiresAt.getTime() > Date.now();
        return live
          ? { ok: true as const, row: toRow(existing) }
          : { ok: false as const, reason: "reissued" as const };
      });
    },

    async propose(input) {
      return db.transaction(async (tx) => {
        const current = (
          await tx
            .select()
            .from(slackDmProposals)
            .where(eq(slackDmProposals.id, input.id))
            .limit(1)
        )[0];
        if (
          !current ||
          current.kind !== "capability" ||
          current.status !== "open" ||
          current.agentId !== input.agentId
        )
          return { ok: false as const, reason: "spent" as const };
        await lockDm(
          tx,
          `${current.ownerSub}:${current.teamId}:${current.imId}`,
        );
        const counted = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(slackDmProposals)
          .where(
            and(
              eq(slackDmProposals.ownerSub, current.ownerSub),
              eq(slackDmProposals.teamId, current.teamId),
              eq(slackDmProposals.imId, current.imId),
              eq(slackDmProposals.kind, "proposal"),
              sql`${slackDmProposals.proposedAt} > clock_timestamp() - make_interval(secs => ${input.windowMs / 1000})`,
            ),
          );
        if ((counted[0]?.n ?? 0) >= input.cardsPerWindow)
          return { ok: false as const, reason: "rate-limit" as const };
        const spent = await tx
          .update(slackDmProposals)
          .set({
            kind: "proposal",
            handle: input.handle,
            reservedAgentId: input.reservedAgentId,
            change: input.change,
            expiresAt: input.expiresAt,
            proposedAt: sql`clock_timestamp()`,
            updatedAt: sql`clock_timestamp()`,
          })
          .where(
            and(
              eq(slackDmProposals.id, input.id),
              eq(slackDmProposals.agentId, input.agentId),
              eq(slackDmProposals.kind, "capability"),
              eq(slackDmProposals.status, "open"),
              sql`${slackDmProposals.expiresAt} > clock_timestamp()`,
            ),
          )
          .returning();
        const row = spent[0];
        if (!row) return { ok: false as const, reason: "spent" as const };
        const replaced = await tx
          .update(slackDmProposals)
          .set({ status: "cancelled", updatedAt: sql`clock_timestamp()` })
          .where(
            and(
              eq(slackDmProposals.ownerSub, row.ownerSub),
              eq(slackDmProposals.teamId, row.teamId),
              eq(slackDmProposals.imId, row.imId),
              eq(slackDmProposals.kind, "proposal"),
              eq(slackDmProposals.status, "open"),
              ne(slackDmProposals.id, row.id),
              sql`${slackDmProposals.change}->>'channelId' = ${input.change.channelId}`,
            ),
          )
          .returning();
        return {
          ok: true as const,
          row: toRow(row),
          replaced: replaced.map(toRow),
        };
      });
    },

    async setCardTsIfOpen(id, cardTs) {
      const updated = await db
        .update(slackDmProposals)
        .set({ cardTs, updatedAt: sql`clock_timestamp()` })
        .where(
          and(
            eq(slackDmProposals.id, id),
            eq(slackDmProposals.status, "open"),
            isNull(slackDmProposals.cardTs),
          ),
        )
        .returning({ id: slackDmProposals.id });
      return updated.length > 0;
    },

    async byId(id) {
      const rows = await db
        .select()
        .from(slackDmProposals)
        .where(eq(slackDmProposals.id, id))
        .limit(1);
      return rows[0] ? toRow(rows[0]) : null;
    },

    async byHandle(handle) {
      const rows = await db
        .select()
        .from(slackDmProposals)
        .where(eq(slackDmProposals.handle, handle))
        .limit(1);
      return rows[0] ? toRow(rows[0]) : null;
    },

    async claim(input) {
      return db.transaction(async (tx) => {
        await lockDm(tx, `claim:${input.handle}`);
        const updated = await tx
          .update(slackDmProposals)
          .set({
            decision: input.answer,
            status: "claimed",
            claimToken: opaqueId(),
            claimedAt: sql`clock_timestamp()`,
            updatedAt: sql`clock_timestamp()`,
          })
          .where(
            and(
              eq(slackDmProposals.handle, input.handle),
              eq(slackDmProposals.kind, "proposal"),
              eq(slackDmProposals.status, "open"),
              eq(slackDmProposals.teamId, input.teamId),
              eq(slackDmProposals.imId, input.imId),
              eq(slackDmProposals.slackUserId, input.slackUserId),
              eq(slackDmProposals.cardTs, input.cardTs),
              sql`${slackDmProposals.expiresAt} > clock_timestamp()`,
            ),
          )
          .returning();
        return updated[0] ? toRow(updated[0]) : null;
      });
    },

    async finishClaimed({ id, token, status, error }) {
      const updated = await db
        .update(slackDmProposals)
        .set({
          status,
          ...(error !== undefined ? { error } : {}),
          updatedAt: sql`clock_timestamp()`,
        })
        .where(
          and(
            eq(slackDmProposals.id, id),
            eq(slackDmProposals.claimToken, token),
            eq(slackDmProposals.status, "claimed"),
          ),
        )
        .returning({ id: slackDmProposals.id });
      return updated.length > 0;
    },

    async commitApplied({ id, token, verify, write }) {
      try {
        /* UNIT_BOUNDARY_DESCRIPTION: serializable, because the proof reads rows a
         * concurrent writer may add to — a grant on the new Agent — without taking
         * a lock this transaction could hold; a conflicting write aborts the commit
         * instead of being shared unseen. */
        return await db.transaction(
          async (tx) => {
            const held = (
              await tx
                .select({ id: slackDmProposals.id })
                .from(slackDmProposals)
                .where(
                  and(
                    eq(slackDmProposals.id, id),
                    eq(slackDmProposals.status, "claimed"),
                    eq(slackDmProposals.claimToken, token),
                  ),
                )
                .limit(1)
                .for("update")
            )[0];
            if (!held)
              return { ok: false as const, reason: "not-claimed" as const };
            if (!(await verify(tx)))
              return { ok: false as const, reason: "moved" as const };
            await write(tx);
            await tx
              .update(slackDmProposals)
              .set({ status: "applied", updatedAt: sql`clock_timestamp()` })
              .where(eq(slackDmProposals.id, id));
            return { ok: true as const };
          },
          { isolationLevel: "serializable" },
        );
      } catch {
        return { ok: false as const, reason: "write-failed" as const };
      }
    },

    async abandon(id, error) {
      await db
        .update(slackDmProposals)
        .set({ status: "failed", error, updatedAt: sql`clock_timestamp()` })
        .where(
          and(eq(slackDmProposals.id, id), eq(slackDmProposals.status, "open")),
        );
    },

    async holdClaim({ id, token }) {
      const held = await db
        .update(slackDmProposals)
        .set({
          claimedAt: sql`clock_timestamp()`,
          updatedAt: sql`clock_timestamp()`,
        })
        .where(
          and(
            eq(slackDmProposals.id, id),
            eq(slackDmProposals.status, "claimed"),
            eq(slackDmProposals.claimToken, token),
            sql`${slackDmProposals.claimedAt} > clock_timestamp() - make_interval(secs => ${CLAIM_LEASE_SECONDS})`,
          ),
        )
        .returning({ id: slackDmProposals.id });
      return held.length > 0;
    },

    async endStale() {
      const expired = await db
        .update(slackDmProposals)
        .set({ status: "expired", updatedAt: sql`clock_timestamp()` })
        .where(
          and(
            eq(slackDmProposals.status, "open"),
            sql`${slackDmProposals.expiresAt} < clock_timestamp()`,
          ),
        )
        .returning({ id: slackDmProposals.id });
      /* UNIT_BOUNDARY_DESCRIPTION: the lease is the claim's own, counted from the
       * moment it was taken, so a long create cannot be declared stranded while
       * it is still running and a replica that died mid-apply ends here. */
      const stranded = await db
        .update(slackDmProposals)
        .set({
          status: "failed",
          error: "check",
          claimToken: null,
          updatedAt: sql`clock_timestamp()`,
        })
        .where(
          and(
            eq(slackDmProposals.status, "claimed"),
            sql`${slackDmProposals.claimedAt} < clock_timestamp() - make_interval(secs => ${CLAIM_LEASE_SECONDS})`,
          ),
        )
        .returning({ id: slackDmProposals.id });
      return {
        expired: expired.map((row) => row.id),
        stranded: stranded.map((row) => row.id),
      };
    },

    async markNotified(id) {
      const marked = await db
        .update(slackDmProposals)
        .set({ notified: true, updatedAt: sql`clock_timestamp()` })
        .where(
          and(
            eq(slackDmProposals.id, id),
            eq(slackDmProposals.notified, false),
          ),
        )
        .returning({ id: slackDmProposals.id });
      return marked.length > 0;
    },

    async revokeSource({ agentId, imId, sourceTs }) {
      return db.transaction(async (tx) => {
        await lockDm(tx, `${agentId}:${imId}:${sourceTs}`);
        const revoked = await tx
          .update(slackDmProposals)
          .set({ status: "cancelled", updatedAt: sql`clock_timestamp()` })
          .where(
            and(
              eq(slackDmProposals.agentId, agentId),
              eq(slackDmProposals.imId, imId),
              eq(slackDmProposals.sourceTs, sourceTs),
              eq(slackDmProposals.status, "open"),
            ),
          )
          .returning();
        return revoked.map(toRow);
      });
    },

    async expireTurn(id) {
      await db
        .update(slackDmProposals)
        .set({ status: "expired", updatedAt: sql`clock_timestamp()` })
        .where(
          and(
            eq(slackDmProposals.id, id),
            eq(slackDmProposals.kind, "capability"),
            eq(slackDmProposals.status, "open"),
          ),
        );
    },

    async purge(olderThan, scrubBefore) {
      await db
        .update(slackDmProposals)
        .set({ change: null, handle: null })
        .where(
          and(
            or(
              eq(slackDmProposals.status, TERMINAL[0]),
              eq(slackDmProposals.status, TERMINAL[1]),
              eq(slackDmProposals.status, TERMINAL[2]),
              eq(slackDmProposals.status, TERMINAL[3]),
            ),
            sql`${slackDmProposals.change} is not null`,
            lt(slackDmProposals.updatedAt, scrubBefore),
          ),
        );
      const removed = await db
        .delete(slackDmProposals)
        .where(
          and(
            or(
              eq(slackDmProposals.status, TERMINAL[0]),
              eq(slackDmProposals.status, TERMINAL[1]),
              eq(slackDmProposals.status, TERMINAL[2]),
              eq(slackDmProposals.status, TERMINAL[3]),
            ),
            lt(slackDmProposals.createdAt, olderThan),
          ),
        )
        .returning({ id: slackDmProposals.id });
      return { deleted: removed.length };
    },
  };
}

export function newProposalHandle(): string {
  return opaqueId();
}
