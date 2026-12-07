import { randomBytes } from "node:crypto";
import {
  and,
  desc,
  eq,
  gt,
  gte,
  lte,
  ne,
  or,
  sql,
  type Db,
  slackDmProposals,
} from "db";
import type { ChannelAgentProposal } from "../domain/slack-dm-actions.js";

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
  threadTs: string | null;
  bindingCreatedAt: string;
  cardTs: string | null;
  reservedAgentId: string | null;
  change: ChannelAgentProposal | null;
  status:
    | "open"
    | "claimed"
    | "applied"
    | "failed"
    | "cancelled"
    | "expired"
    | "consumed";
  resultAgentId: string | null;
  error: string | null;
  createdAt: Date;
  expiresAt: Date;
  updatedAt: Date;
}

export interface SlackDmProposalsRepository {
  /* UNIT_BOUNDARY_DESCRIPTION: the capability an eligible turn carries, minted
   * once per source message so a redelivery of the same event reuses the row
   * instead of minting a second handle. It lives until the turn ends or its
   * ten minutes pass. */
  mintCapability(input: {
    ownerSub: string;
    agentId: string;
    teamId: string;
    imId: string;
    slackUserId: string;
    sourceTs: string;
    threadTs: string | null;
    bindingCreatedAt: string;
    expiresAt: Date;
  }): Promise<SlackDmProposalRow>;
  /* UNIT_BOUNDARY_DESCRIPTION: spends the capability and writes the proposal it
   * carries, all in one transaction: the row must still be an unused capability
   * of this agent and inside its time, the window's card count decides the
   * rate limit, and the card already open for the same channel is cancelled so
   * replacement, accounting and consumption cannot interleave. The first call
   * wins; a second sees no capability left to claim. */
  propose(input: {
    id: string;
    agentId: string;
    handle: string;
    reservedAgentId: string;
    change: ChannelAgentProposal;
    expiresAt: Date;
    now: Date;
    windowFrom: Date;
    cardsPerWindow: number;
  }): Promise<
    | { ok: true; row: SlackDmProposalRow; replaced: SlackDmProposalRow[] }
    | { ok: false; reason: "spent" | "rate-limit" }
  >;
  setCardTs(id: string, cardTs: string): Promise<void>;
  cardTsOf(id: string): Promise<string | null>;
  byId(id: string): Promise<SlackDmProposalRow | null>;
  byHandle(handle: string): Promise<SlackDmProposalRow | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: the one winner among a click, a Cancel, an
   * expiry and a replacement: a conditional transition from open to claimed
   * that also re-checks whose card it is, which message it is and that time has
   * not run out, so a duplicate delivery finds nothing to claim and reports the
   * outcome already recorded. A claim whose replica died before recording its
   * outcome is taken again once its lease is old, and the create it resumes
   * reuses the reserved agent id, so the repeat finishes the one agent. */
  claim(input: {
    handle: string;
    teamId: string;
    imId: string;
    slackUserId: string;
    cardTs: string;
    now: Date;
    staleClaimBefore: Date;
  }): Promise<SlackDmProposalRow | null>;
  finish(input: {
    id: string;
    status: "applied" | "failed" | "cancelled";
    resultAgentId?: string | null;
    error?: string | null;
  }): Promise<void>;
  /* UNIT_BOUNDARY_DESCRIPTION: an edit or a delete of the source message takes
   * back what that message asked for: its unused capability and any card still
   * open, so a replaced text is never applied. The cancelled proposal rows come
   * back so their cards can be redrawn without buttons. */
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
    threadTs: row.threadTs,
    bindingCreatedAt: row.bindingCreatedAt,
    cardTs: row.cardTs,
    reservedAgentId: row.reservedAgentId,
    change: (row.change as ChannelAgentProposal | null) ?? null,
    status: row.status as SlackDmProposalRow["status"],
    resultAgentId: row.resultAgentId,
    error: row.error,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    updatedAt: row.updatedAt,
  };
}

function opaqueHandle(): string {
  return randomBytes(16).toString("hex");
}

// UNIT_BOUNDARY_DESCRIPTION: one row per change asked for in a Slack DM, from the capability that lets the assistant propose it to the outcome of the person's click. It exists because the click arrives long after the turn, on whichever replica the socket landed on: only a conditional update there can make one click win over a Cancel, an expiry or a replacement, and only a stored reserved agent id can let a create that crashed halfway resume without a namesake.
export function createSlackDmProposalsRepository(
  db: Db,
): SlackDmProposalsRepository {
  return {
    async mintCapability(input) {
      const existing = await db
        .select()
        .from(slackDmProposals)
        .where(
          and(
            eq(slackDmProposals.agentId, input.agentId),
            eq(slackDmProposals.imId, input.imId),
            eq(slackDmProposals.sourceTs, input.sourceTs),
            eq(slackDmProposals.kind, "capability"),
            eq(slackDmProposals.status, "open"),
          ),
        )
        .orderBy(desc(slackDmProposals.createdAt))
        .limit(1);
      if (existing[0]) return toRow(existing[0]);
      const written = await db
        .insert(slackDmProposals)
        .values({
          id: opaqueHandle(),
          kind: "capability",
          status: "open",
          ...input,
        })
        .returning();
      return toRow(written[0]!);
    },

    async propose(input) {
      return db.transaction(async (tx) => {
        const spent = await tx
          .update(slackDmProposals)
          .set({
            kind: "proposal",
            handle: input.handle,
            reservedAgentId: input.reservedAgentId,
            change: input.change,
            expiresAt: input.expiresAt,
          })
          .where(
            and(
              eq(slackDmProposals.id, input.id),
              eq(slackDmProposals.agentId, input.agentId),
              eq(slackDmProposals.kind, "capability"),
              eq(slackDmProposals.status, "open"),
              gt(slackDmProposals.expiresAt, input.now),
            ),
          )
          .returning();
        const row = spent[0];
        if (!row) return { ok: false as const, reason: "spent" as const };
        const counted = await tx
          .select({ n: sql<number>`count(*)::int` })
          .from(slackDmProposals)
          .where(
            and(
              eq(slackDmProposals.ownerSub, row.ownerSub),
              eq(slackDmProposals.imId, row.imId),
              eq(slackDmProposals.kind, "proposal"),
              gte(slackDmProposals.createdAt, input.windowFrom),
            ),
          );
        if ((counted[0]?.n ?? 0) > input.cardsPerWindow) {
          await tx
            .update(slackDmProposals)
            .set({ status: "cancelled" })
            .where(eq(slackDmProposals.id, row.id));
          return { ok: false as const, reason: "rate-limit" as const };
        }
        const replaced = await tx
          .update(slackDmProposals)
          .set({ status: "cancelled" })
          .where(
            and(
              eq(slackDmProposals.ownerSub, row.ownerSub),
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

    async setCardTs(id, cardTs) {
      await db
        .update(slackDmProposals)
        .set({ cardTs })
        .where(eq(slackDmProposals.id, id));
    },

    async byId(id) {
      const rows = await db
        .select()
        .from(slackDmProposals)
        .where(eq(slackDmProposals.id, id))
        .limit(1);
      return rows[0] ? toRow(rows[0]) : null;
    },

    async cardTsOf(id) {
      const rows = await db
        .select({ cardTs: slackDmProposals.cardTs })
        .from(slackDmProposals)
        .where(eq(slackDmProposals.id, id))
        .limit(1);
      return rows[0]?.cardTs ?? null;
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
      const claimed = await db
        .update(slackDmProposals)
        .set({ status: "claimed", updatedAt: input.now })
        .where(
          and(
            eq(slackDmProposals.handle, input.handle),
            eq(slackDmProposals.kind, "proposal"),
            or(
              eq(slackDmProposals.status, "open"),
              and(
                eq(slackDmProposals.status, "claimed"),
                lte(slackDmProposals.updatedAt, input.staleClaimBefore),
              ),
            ),
            eq(slackDmProposals.teamId, input.teamId),
            eq(slackDmProposals.imId, input.imId),
            eq(slackDmProposals.slackUserId, input.slackUserId),
            eq(slackDmProposals.cardTs, input.cardTs),
            gt(slackDmProposals.expiresAt, input.now),
          ),
        )
        .returning();
      return claimed[0] ? toRow(claimed[0]) : null;
    },

    async finish({ id, status, resultAgentId, error }) {
      await db
        .update(slackDmProposals)
        .set({
          status,
          ...(resultAgentId !== undefined ? { resultAgentId } : {}),
          ...(error !== undefined ? { error } : {}),
        })
        .where(
          and(
            eq(slackDmProposals.id, id),
            ne(slackDmProposals.status, "applied"),
          ),
        );
    },

    async revokeSource({ agentId, imId, sourceTs }) {
      const revoked = await db
        .update(slackDmProposals)
        .set({ status: "cancelled" })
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
    },

    async expireTurn(id) {
      await db
        .update(slackDmProposals)
        .set({ status: "expired" })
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
  return opaqueHandle();
}
