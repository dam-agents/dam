import { randomBytes } from "node:crypto";
import {
  and,
  desc,
  eq,
  gte,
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
  bindingCreatedAt: string;
  linkCreatedAt: string;
  epoch: string;
  cardTs: string | null;
  reservedAgentId: string | null;
  change: ChannelAgentProposal | null;
  status: "open" | "claimed" | "applied" | "failed" | "cancelled" | "expired";
  decision: DmProposalAnswer | null;
  claimToken: string | null;
  claimedAt: Date | null;
  proposedAt: Date | null;
  joinNotified: boolean;
  error: string | null;
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date;
}

/* UNIT_BOUNDARY_DESCRIPTION: one owner's, team's and DM's proposals, taken as a
 * transaction-scoped advisory lock before anything is read or written. Two
 * cards for the same DM therefore serialize: the rate window, the replacement
 * of an older card and the mint and revocation of one source's capability each
 * see what the other did. */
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

export interface SlackDmProposalsRepository {
  /* UNIT_BOUNDARY_DESCRIPTION: the capability an eligible turn carries. One row
   * per source message, ever: a redelivery of the same message with the same
   * text gets the same live capability back, an edited one is refused, and one
   * whose capability was already spent or expired is refused too, so a source
   * can never be reissued. */
  mintCapability(input: {
    ownerSub: string;
    agentId: string;
    teamId: string;
    imId: string;
    slackUserId: string;
    sourceTs: string;
    revision: string;
    threadTs: string | null;
    bindingCreatedAt: string;
    linkCreatedAt: string;
    epoch: string;
    expiresAt: Date;
  }): Promise<MintOutcome>;
  /* UNIT_BOUNDARY_DESCRIPTION: spends the capability and reserves the card, in
   * one transaction under the DM's lock: the window's reservations are counted
   * before anything is consumed, so a refusal leaves the capability intact and
   * adds no row; the card already open for the same channel is cancelled in the
   * same step. `proposedAt` is when the reservation is made, which is what the
   * window counts. */
  propose(input: {
    id: string;
    agentId: string;
    handle: string;
    reservedAgentId: string;
    change: ChannelAgentProposal;
    expiresAt: Date;
    windowFrom: Date;
    cardsPerWindow: number;
  }): Promise<ProposeOutcome>;
  /* UNIT_BOUNDARY_DESCRIPTION: records Slack's message time for the card only
   * while the row is still open; false means a Cancel or a replacement got
   * there first, and the card that was just posted must be retired. */
  setCardTsIfOpen(id: string, cardTs: string): Promise<boolean>;
  byId(id: string): Promise<SlackDmProposalRow | null>;
  byHandle(handle: string): Promise<SlackDmProposalRow | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: the one winner among a click, a Cancel, an
   * expiry, a replacement and a takeover. The first click persists its answer;
   * later clicks of the other answer change nothing; a lease that ran out may
   * be taken again only to resume the answer already recorded, with a fresh
   * claim token that fences the previous executor's finish. */
  claim(input: {
    handle: string;
    answer: DmProposalAnswer;
    teamId: string;
    imId: string;
    slackUserId: string;
    cardTs: string;
    leaseMs: number;
  }): Promise<SlackDmProposalRow | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: finishes a claim this token holds; an executor
   * whose lease was taken over writes nothing. */
  finish(input: {
    id: string;
    token: string;
    status: "applied" | "failed" | "cancelled";
    error?: string | null;
  }): Promise<boolean>;
  markJoinNotified(id: string): Promise<void>;
  /* UNIT_BOUNDARY_DESCRIPTION: a card that never reached Slack, so nothing can
   * be clicked and no claim token exists to finish it with. */
  abandon(id: string, error: string): Promise<void>;
  /* UNIT_BOUNDARY_DESCRIPTION: rows past their own time end here, which is what
   * makes an expiry the database's clock rather than a time some caller read
   * before the Slack lookups it waited for. */
  expireStale(): Promise<number>;
  /* UNIT_BOUNDARY_DESCRIPTION: the work a leader finishes without another
   * click: claims whose executor is gone, applied rows whose join notice never
   * went out, and rows past their time. */
  recoverable(limit: number, leaseMs: number): Promise<SlackDmProposalRow[]>;
  /* UNIT_BOUNDARY_DESCRIPTION: takes a stale claim over from the executor that
   * held it, only while that executor's own token is still on the row, so two
   * recoveries cannot both continue one claim. */
  takeOver(
    id: string,
    previousToken: string,
    token: string,
  ): Promise<SlackDmProposalRow | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: bounded retention. A row past its day is gone,
   * and a row that ended loses the name and purpose it stored an hour after its
   * own time, so the proposal's text never outlives the offer it belonged to
   * while the one-per-source fence keeps holding while it matters. */
  purge(olderThan: Date, scrubEndedBefore: Date): Promise<{ deleted: number }>;
  /* UNIT_BOUNDARY_DESCRIPTION: an edit or a delete of the source message takes
   * back what that message asked for, under the same lock as minting: its
   * unused capability and any card still open. */
  revokeSource(input: {
    agentId: string;
    imId: string;
    sourceTs: string;
  }): Promise<SlackDmProposalRow[]>;
  expireTurn(id: string): Promise<void>;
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
    bindingCreatedAt: row.bindingCreatedAt,
    linkCreatedAt: row.linkCreatedAt,
    epoch: row.epoch,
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
    joinNotified: row.joinNotified,
    error: row.error,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    expiresAt: row.expiresAt,
  };
}

function opaqueId(): string {
  return randomBytes(16).toString("hex");
}

// UNIT_BOUNDARY_DESCRIPTION: one row per change asked for in a Slack DM, from the capability that lets the assistant propose it to the outcome of the person's click. It exists because the click arrives long after the turn, on whichever replica the socket landed on: only a conditional update there can make one click win over a Cancel, an expiry or a replacement, and only a persisted decision can let recovery finish work whose click was already acknowledged.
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
          existing.epoch === input.epoch &&
          existing.expiresAt > new Date();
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
          current.agentId !== input.agentId ||
          current.expiresAt.getTime() <= Date.now()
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
              gte(slackDmProposals.proposedAt, input.windowFrom),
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
            proposedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(slackDmProposals.id, input.id),
              eq(slackDmProposals.kind, "capability"),
              eq(slackDmProposals.status, "open"),
              sql`${slackDmProposals.expiresAt} > now()`,
            ),
          )
          .returning();
        if (!spent[0]) return { ok: false as const, reason: "spent" as const };
        const replaced = await tx
          .update(slackDmProposals)
          .set({ status: "cancelled", updatedAt: new Date() })
          .where(
            and(
              eq(slackDmProposals.ownerSub, current.ownerSub),
              eq(slackDmProposals.teamId, current.teamId),
              eq(slackDmProposals.imId, current.imId),
              eq(slackDmProposals.kind, "proposal"),
              eq(slackDmProposals.status, "open"),
              ne(slackDmProposals.id, current.id),
              sql`${slackDmProposals.change}->>'channelId' = ${input.change.channelId}`,
            ),
          )
          .returning();
        return {
          ok: true as const,
          row: toRow(spent[0]),
          replaced: replaced.map(toRow),
        };
      });
    },

    async setCardTsIfOpen(id, cardTs) {
      const updated = await db
        .update(slackDmProposals)
        .set({ cardTs, updatedAt: new Date() })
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
            decision: sql`coalesce(${slackDmProposals.decision}, ${input.answer})`,
            status: "claimed",
            claimToken: opaqueId(),
            claimedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(slackDmProposals.handle, input.handle),
              eq(slackDmProposals.kind, "proposal"),
              or(
                eq(slackDmProposals.status, "open"),
                and(
                  eq(slackDmProposals.status, "claimed"),
                  lt(
                    slackDmProposals.claimedAt,
                    new Date(Date.now() - input.leaseMs),
                  ),
                ),
              ),
              or(
                isNull(slackDmProposals.decision),
                eq(slackDmProposals.decision, input.answer),
              ),
              eq(slackDmProposals.teamId, input.teamId),
              eq(slackDmProposals.imId, input.imId),
              eq(slackDmProposals.slackUserId, input.slackUserId),
              eq(slackDmProposals.cardTs, input.cardTs),
              sql`${slackDmProposals.expiresAt} > now()`,
            ),
          )
          .returning();
        return updated[0] ? toRow(updated[0]) : null;
      });
    },

    async finish({ id, token, status, error }) {
      const updated = await db
        .update(slackDmProposals)
        .set({
          status,
          ...(error !== undefined ? { error } : {}),
          updatedAt: new Date(),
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

    async markJoinNotified(id) {
      await db
        .update(slackDmProposals)
        .set({ joinNotified: true, updatedAt: new Date() })
        .where(eq(slackDmProposals.id, id));
    },

    async abandon(id, error) {
      await db
        .update(slackDmProposals)
        .set({ status: "failed", error, updatedAt: new Date() })
        .where(
          and(eq(slackDmProposals.id, id), eq(slackDmProposals.status, "open")),
        );
    },

    async expireStale() {
      const expired = await db
        .update(slackDmProposals)
        .set({ status: "expired", updatedAt: new Date() })
        .where(
          and(
            eq(slackDmProposals.status, "open"),
            sql`${slackDmProposals.expiresAt} < now()`,
          ),
        )
        .returning({ id: slackDmProposals.id });
      return expired.length;
    },

    async recoverable(limit, leaseMs) {
      const rows = await db
        .select()
        .from(slackDmProposals)
        .where(
          or(
            and(
              eq(slackDmProposals.status, "claimed"),
              lt(slackDmProposals.claimedAt, new Date(Date.now() - leaseMs)),
            ),
            and(
              eq(slackDmProposals.status, "applied"),
              eq(slackDmProposals.joinNotified, false),
            ),
          ),
        )
        .orderBy(desc(slackDmProposals.updatedAt))
        .limit(limit);
      return rows.map(toRow);
    },

    async takeOver(id, previousToken, token) {
      const updated = await db
        .update(slackDmProposals)
        .set({
          claimToken: token,
          claimedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(slackDmProposals.id, id),
            eq(slackDmProposals.status, "claimed"),
            eq(slackDmProposals.claimToken, previousToken),
          ),
        )
        .returning();
      return updated[0] ? toRow(updated[0]) : null;
    },

    async purge(olderThan, scrubEndedBefore) {
      await db
        .update(slackDmProposals)
        .set({ change: null, handle: null })
        .where(
          and(
            ne(slackDmProposals.kind, "capability"),
            ne(slackDmProposals.status, "open"),
            ne(slackDmProposals.status, "claimed"),
            lt(slackDmProposals.expiresAt, scrubEndedBefore),
          ),
        );
      const removed = await db
        .delete(slackDmProposals)
        .where(lt(slackDmProposals.createdAt, olderThan))
        .returning({ id: slackDmProposals.id });
      return { deleted: removed.length };
    },

    async revokeSource({ agentId, imId, sourceTs }) {
      return db.transaction(async (tx) => {
        await lockDm(tx, `${agentId}:${imId}:${sourceTs}`);
        const revoked = await tx
          .update(slackDmProposals)
          .set({ status: "cancelled", updatedAt: new Date() })
          .where(
            and(
              eq(slackDmProposals.agentId, agentId),
              eq(slackDmProposals.imId, imId),
              eq(slackDmProposals.sourceTs, sourceTs),
              or(
                eq(slackDmProposals.status, "open"),
                eq(slackDmProposals.status, "claimed"),
              ),
            ),
          )
          .returning();
        return revoked.map(toRow);
      });
    },

    async expireTurn(id) {
      await db
        .update(slackDmProposals)
        .set({ status: "expired", updatedAt: new Date() })
        .where(
          and(
            eq(slackDmProposals.id, id),
            eq(slackDmProposals.kind, "capability"),
            eq(slackDmProposals.status, "open"),
          ),
        );
    },
  };
}

export function newProposalHandle(): string {
  return opaqueId();
}

export function newClaimToken(): string {
  return opaqueId();
}
