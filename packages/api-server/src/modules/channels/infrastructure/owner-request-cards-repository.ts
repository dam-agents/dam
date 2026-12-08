import { randomUUID } from "node:crypto";
import type { FeatureId, FeatureMode } from "api-server-api";
import {
  and,
  eq,
  gte,
  identityLinks,
  inArray,
  isNotNull,
  isNull,
  or,
  ownerRequestCardItems,
  ownerRequestCards,
  ownerRequestDismissals,
  ownerRequestListButtons,
  slackInstalls,
  sql,
  userFeatures,
  type Db,
  type DbTx,
} from "db";
import type {
  OwnerCardKind,
  OwnerCardThread,
} from "../domain/owner-request-cards.js";

export interface OwnerCard {
  id: string;
  ownerSub: string;
  agentId: string;
  teamId: string;
  kind: OwnerCardKind;
  dmChannel: string | null;
  messageTs: string | null;
  postedAt: Date | null;
  threads: OwnerCardThread[];
  agentName: string | null;
  lastChange: Date;
  createdAt: Date;
  sealedAt: Date | null;
}

/* UNIT_BOUNDARY_DESCRIPTION: a drawing whose destination the platform has
 * forgotten — enough to redact the message where it stands and nothing else. */
export interface DetachedDrawing {
  cardId: string;
  ownerSub: string;
  teamId: string;
  agentId: string;
  kind: OwnerCardKind;
  dmChannel: string;
  messageTs: string;
}

function toDetachedDrawing(
  row: typeof ownerRequestCards.$inferSelect,
): DetachedDrawing {
  return {
    cardId: row.id,
    ownerSub: row.ownerSub,
    teamId: row.teamId,
    agentId: row.agentId,
    kind: row.kind as OwnerCardKind,
    dmChannel: row.dmChannel ?? "",
    messageTs: row.messageTs ?? "",
  };
}

export interface OwnerCardItem {
  cardId: string;
  requestKind: "approval" | "question";
  requestId: string;
  host: string | null;
  state: "waiting" | "rule" | "settled" | "answered" | "dismissed";
}

export interface OwnerRequestCardsRepository {
  openCard(input: {
    ownerSub: string;
    agentId: string;
    teamId: string;
    kind: OwnerCardKind;
  }): Promise<OwnerCard>;
  findOpenCards(input: {
    ownerSub: string;
    agentId: string;
    kind: OwnerCardKind;
  }): Promise<OwnerCard[]>;
  addItem(
    cardId: string,
    item: Omit<OwnerCardItem, "cardId" | "state">,
  ): Promise<boolean>;
  removeItem(cardId: string, requestId: string): Promise<boolean>;
  createCard(input: {
    ownerSub: string;
    agentId: string;
    teamId: string;
    kind: OwnerCardKind;
  }): Promise<OwnerCard>;
  cardsOfRequest(requestId: string): Promise<OwnerCard[]>;
  items(cardId: string): Promise<OwnerCardItem[]>;
  /* UNIT_BOUNDARY_DESCRIPTION: records where a card just drew itself, but only
   * while the drawing it replaced is still the one on the row: a press that
   * detached the card in between leaves the row without a destination, and the
   * post it could not be told about is not written back. */
  setPosted(
    cardId: string,
    posted: { dmChannel: string; messageTs: string; postedAt: Date },
    replaced: { dmChannel: string | null; messageTs: string | null },
  ): Promise<boolean>;
  setThreads(cardId: string, threads: OwnerCardThread[]): Promise<void>;
  /* UNIT_BOUNDARY_DESCRIPTION: records a drawing of the card before it goes to Slack: the request ids of each answer button by its key, which replace those of the drawing before, and the agent's name as drawn. */
  setDrawn(
    cardId: string,
    drawn: { buttons: Record<string, string[]>; agentName: string },
  ): Promise<void>;
  /* UNIT_BOUNDARY_DESCRIPTION: the request ids that a button of the card's last drawing names by its key, also on a closed card; null when the card or the key is gone, such as after the card was drawn again without that button. */
  buttonRequests(cardId: string, key: string): Promise<string[] | null>;
  openCardsOfAgent(agentId: string): Promise<OwnerCard[]>;
  /* UNIT_BOUNDARY_DESCRIPTION: records a drawing of the owner's approvals list: the request ids of each answer button by its key, kept for a day from the last drawing that showed them, so an older list on the owner's screen still answers what it showed. Keys of an earlier day go. */
  saveListButtons(
    ownerSub: string,
    buttons: Record<string, string[]>,
  ): Promise<void>;
  listButtonRequests(ownerSub: string, key: string): Promise<string[] | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: records a change of the card's rows: a row joined, left or settled. Only such a change restarts the 24 hours after which a card that nothing waits on closes; a redraw, a post or a thread's line does not, so a card that keeps being redrawn still closes. */
  touch(cardId: string): Promise<void>;
  setItemState(
    cardId: string,
    requestId: string,
    state: OwnerCardItem["state"],
  ): Promise<void>;
  dismiss(input: {
    ownerSub: string;
    agentId: string;
    host: string;
    until: Date;
  }): Promise<void>;
  dismissed(input: {
    ownerSub: string;
    agentId: string;
    host: string;
  }): Promise<boolean>;
  seal(cardId: string): Promise<void>;
  close(cardId: string): Promise<void>;
  openCards(limit: number): Promise<OwnerCard[]>;
  openCardsInTeam(ownerSub: string, teamId: string): Promise<OwnerCard[]>;
  /* UNIT_BOUNDARY_DESCRIPTION: forget where every open drawing in one workspace's
   * DM last drew itself, inside the caller's transaction, and answer the
   * coordinates it had: the card is sealed, so no request joins it afterwards and
   * its requests still count as placed, and no later update can be written back
   * into that conversation. */
  detachDrawingsInDm(
    tx: DbTx,
    input: { teamId: string; dmChannelId: string },
  ): Promise<DetachedDrawing[]>;
  /* UNIT_BOUNDARY_DESCRIPTION: whether this request was already delivered in a
   * drawing a press withdrew — the only fact that keeps a replacement nobody can
   * receive from deciding a request the person has already seen. */
  deliveredOnSealed(requestId: string): Promise<boolean>;
  openCardsOf(ownerSub: string): Promise<OwnerCard[]>;
  deleteEndedDismissals(): Promise<number>;
  hostsBlockedSince(input: {
    ownerSub: string;
    agentId: string;
    since: Date;
  }): Promise<number>;
  listAgentIds(): Promise<string[]>;
  deleteForAgent(agentId: string): Promise<void>;
  /* UNIT_BOUNDARY_DESCRIPTION: every owner who can get cards, read in one query for the sweep: owner requests in Slack on for the owner, and a Slack link that a sign-in made in a workspace whose install is active, or such a link with no workspace while exactly one install is active. It is the same rule as the owner's reach, so the sweep reads only the requests that a card can reach. */
  ownersWhoGetCards(): Promise<string[]>;
  /* UNIT_BOUNDARY_DESCRIPTION: the requests that joined an open card since a time, so the sweep does not read them again as requests that still need a card. */
  placedSince(since: Date): Promise<string[]>;
}

/* UNIT_BOUNDARY_DESCRIPTION: who has owner requests in Slack on, in the form the sweep's query reads it: from the install's mode for the feature. In `user`, it is on only for the owners who stored it on. */
export type OwnerRequestsAudience = "everyone" | "stored-on" | "nobody";

export function ownerRequestsAudience(
  mode: FeatureMode,
): OwnerRequestsAudience {
  if (mode === "on") return "everyone";
  if (mode === "off") return "nobody";
  return "stored-on";
}

const OWNER_REQUESTS_FEATURE: FeatureId = "slack-owner-requests";

type CardRow = typeof ownerRequestCards.$inferSelect;

function toCard(row: CardRow): OwnerCard {
  return {
    id: row.id,
    ownerSub: row.ownerSub,
    agentId: row.agentId,
    teamId: row.teamId,
    kind: row.kind as OwnerCardKind,
    dmChannel: row.dmChannel,
    messageTs: row.messageTs,
    postedAt: row.postedAt,
    threads: (row.threads as OwnerCardThread[] | null) ?? [],
    agentName: row.agentName,
    lastChange: row.lastChange,
    createdAt: row.createdAt,
    sealedAt: row.sealedAt,
  };
}

// UNIT_BOUNDARY_DESCRIPTION: the owner's request cards in Slack and what each one holds. One open turn card and one open background card exist per owner, agent and workspace, which a unique index holds even when two placements race; a request is an item of a card until the card closes. A card's row is written before its post, so a post that fails leaves a row the sweep can post later. A dismissal keeps new background rows of one agent and host off the owner's cards until it ends. A sealed card stays open for its buttons but takes no new rows, so the next request opens a new card. Deleting an agent deletes its cards, their items and its dismissals.
export function createOwnerRequestCardsRepository(
  db: Db,
  audience: OwnerRequestsAudience,
): OwnerRequestCardsRepository {
  async function findOpen(input: {
    ownerSub: string;
    agentId: string;
    teamId: string;
    kind: OwnerCardKind;
  }): Promise<OwnerCard | null> {
    const rows = await db
      .select()
      .from(ownerRequestCards)
      .where(
        and(
          eq(ownerRequestCards.ownerSub, input.ownerSub),
          eq(ownerRequestCards.agentId, input.agentId),
          eq(ownerRequestCards.teamId, input.teamId),
          eq(ownerRequestCards.kind, input.kind),
          isNull(ownerRequestCards.closedAt),
          isNull(ownerRequestCards.sealedAt),
        ),
      )
      .limit(1);
    return rows[0] ? toCard(rows[0]) : null;
  }

  return {
    async openCard(input) {
      const existing = await findOpen(input);
      if (existing) return existing;
      await db
        .insert(ownerRequestCards)
        .values({ id: randomUUID(), ...input, threads: [] })
        .onConflictDoNothing();
      const card = await findOpen(input);
      if (!card) throw new Error("owner request card was not written");
      return card;
    },

    async findOpenCards({ ownerSub, agentId, kind }) {
      const rows = await db
        .select()
        .from(ownerRequestCards)
        .where(
          and(
            eq(ownerRequestCards.ownerSub, ownerSub),
            eq(ownerRequestCards.agentId, agentId),
            eq(ownerRequestCards.kind, kind),
            isNull(ownerRequestCards.closedAt),
          ),
        );
      return rows.map(toCard);
    },

    async addItem(cardId, item) {
      const written = await db
        .insert(ownerRequestCardItems)
        .values({ cardId, ...item })
        .onConflictDoNothing()
        .returning({ requestId: ownerRequestCardItems.requestId });
      return written.length > 0;
    },

    async createCard(input) {
      const id = randomUUID();
      await db.insert(ownerRequestCards).values({ id, ...input, threads: [] });
      const rows = await db
        .select()
        .from(ownerRequestCards)
        .where(eq(ownerRequestCards.id, id));
      return toCard(rows[0]!);
    },

    async cardsOfRequest(requestId) {
      const rows = await db
        .select({ card: ownerRequestCards })
        .from(ownerRequestCardItems)
        .innerJoin(
          ownerRequestCards,
          eq(ownerRequestCardItems.cardId, ownerRequestCards.id),
        )
        .where(
          and(
            eq(ownerRequestCardItems.requestId, requestId),
            isNull(ownerRequestCards.closedAt),
          ),
        );
      return rows.map((row) => toCard(row.card));
    },

    async removeItem(cardId, requestId) {
      const removed = await db
        .delete(ownerRequestCardItems)
        .where(
          and(
            eq(ownerRequestCardItems.cardId, cardId),
            eq(ownerRequestCardItems.requestId, requestId),
          ),
        )
        .returning({ requestId: ownerRequestCardItems.requestId });
      return removed.length > 0;
    },

    async items(cardId) {
      const rows = await db
        .select()
        .from(ownerRequestCardItems)
        .where(eq(ownerRequestCardItems.cardId, cardId))
        .orderBy(ownerRequestCardItems.createdAt);
      return rows.map((row) => ({
        cardId: row.cardId,
        requestKind: row.requestKind as OwnerCardItem["requestKind"],
        requestId: row.requestId,
        host: row.host,
        state: row.state as OwnerCardItem["state"],
      }));
    },

    async setPosted(cardId, posted, replaced) {
      const written = await db
        .update(ownerRequestCards)
        .set(posted)
        .where(
          and(
            eq(ownerRequestCards.id, cardId),
            sql`${ownerRequestCards.dmChannel} is not distinct from ${replaced.dmChannel}`,
            sql`${ownerRequestCards.messageTs} is not distinct from ${replaced.messageTs}`,
          ),
        )
        .returning({ cardId: ownerRequestCards.id });
      return written.length > 0;
    },

    async setThreads(cardId, threads) {
      await db
        .update(ownerRequestCards)
        .set({ threads })
        .where(eq(ownerRequestCards.id, cardId));
    },

    async setDrawn(cardId, drawn) {
      await db
        .update(ownerRequestCards)
        .set(drawn)
        .where(eq(ownerRequestCards.id, cardId));
    },

    async buttonRequests(cardId, key) {
      const rows = await db
        .select({ buttons: ownerRequestCards.buttons })
        .from(ownerRequestCards)
        .where(eq(ownerRequestCards.id, cardId))
        .limit(1);
      const ids = (rows[0]?.buttons as Record<string, unknown> | undefined)?.[
        key
      ];
      return Array.isArray(ids) && ids.every((id) => typeof id === "string")
        ? (ids as string[])
        : null;
    },

    async saveListButtons(ownerSub, buttons) {
      await db
        .delete(ownerRequestListButtons)
        .where(
          and(
            eq(ownerRequestListButtons.ownerSub, ownerSub),
            sql`${ownerRequestListButtons.drawnAt} < now() - interval '1 day'`,
          ),
        );
      const rows = Object.entries(buttons).map(([key, requestIds]) => ({
        ownerSub,
        key,
        requestIds,
      }));
      if (rows.length === 0) return;
      await db
        .insert(ownerRequestListButtons)
        .values(rows)
        .onConflictDoUpdate({
          target: [
            ownerRequestListButtons.ownerSub,
            ownerRequestListButtons.key,
          ],
          set: { drawnAt: sql`now()` },
        });
    },

    async listButtonRequests(ownerSub, key) {
      const rows = await db
        .select({ requestIds: ownerRequestListButtons.requestIds })
        .from(ownerRequestListButtons)
        .where(
          and(
            eq(ownerRequestListButtons.ownerSub, ownerSub),
            eq(ownerRequestListButtons.key, key),
            sql`${ownerRequestListButtons.drawnAt} >= now() - interval '1 day'`,
          ),
        )
        .limit(1);
      const ids: unknown = rows[0]?.requestIds;
      return Array.isArray(ids) && ids.every((id) => typeof id === "string")
        ? (ids as string[])
        : null;
    },

    async openCardsOfAgent(agentId) {
      const rows = await db
        .select()
        .from(ownerRequestCards)
        .where(
          and(
            eq(ownerRequestCards.agentId, agentId),
            isNull(ownerRequestCards.closedAt),
          ),
        );
      return rows.map(toCard);
    },

    async touch(cardId) {
      await db
        .update(ownerRequestCards)
        .set({ lastChange: new Date() })
        .where(eq(ownerRequestCards.id, cardId));
    },

    async setItemState(cardId, requestId, state) {
      await db
        .update(ownerRequestCardItems)
        .set({ state })
        .where(
          and(
            eq(ownerRequestCardItems.cardId, cardId),
            eq(ownerRequestCardItems.requestId, requestId),
          ),
        );
    },

    async dismiss({ ownerSub, agentId, host, until }) {
      await db
        .insert(ownerRequestDismissals)
        .values({ ownerSub, agentId, host, until })
        .onConflictDoUpdate({
          target: [
            ownerRequestDismissals.ownerSub,
            ownerRequestDismissals.agentId,
            ownerRequestDismissals.host,
          ],
          set: { until },
        });
    },

    async seal(cardId) {
      await db
        .update(ownerRequestCards)
        .set({ sealedAt: new Date() })
        .where(
          and(
            eq(ownerRequestCards.id, cardId),
            isNull(ownerRequestCards.sealedAt),
          ),
        );
    },

    async close(cardId) {
      await db
        .update(ownerRequestCards)
        .set({ closedAt: new Date() })
        .where(
          and(
            eq(ownerRequestCards.id, cardId),
            isNull(ownerRequestCards.closedAt),
          ),
        );
    },

    async openCards(limit) {
      const rows = await db
        .select()
        .from(ownerRequestCards)
        .where(isNull(ownerRequestCards.closedAt))
        .orderBy(ownerRequestCards.lastChange)
        .limit(limit);
      return rows.map(toCard);
    },

    async openCardsInTeam(ownerSub, teamId) {
      const rows = await db
        .select()
        .from(ownerRequestCards)
        .where(
          and(
            eq(ownerRequestCards.ownerSub, ownerSub),
            eq(ownerRequestCards.teamId, teamId),
            isNull(ownerRequestCards.closedAt),
          ),
        );
      return rows.map(toCard);
    },

    async detachDrawingsInDm(tx, input) {
      /* UNIT_BOUNDARY_DESCRIPTION: the rows are read and locked before they are
       * cleared, because what the Slack redaction needs is where they were, and an
       * update answers only what it wrote. */
      const rows = await tx
        .select()
        .from(ownerRequestCards)
        .where(
          and(
            eq(ownerRequestCards.teamId, input.teamId),
            eq(ownerRequestCards.dmChannel, input.dmChannelId),
            isNull(ownerRequestCards.closedAt),
          ),
        )
        .for("update");
      if (rows.length === 0) return [];
      await tx
        .update(ownerRequestCards)
        .set({ dmChannel: null, messageTs: null, sealedAt: new Date() })
        .where(
          inArray(
            ownerRequestCards.id,
            rows.map((row) => row.id),
          ),
        );
      return rows.map(toDetachedDrawing);
    },

    async deliveredOnSealed(requestId) {
      const rows = await db
        .select({ cardId: ownerRequestCardItems.cardId })
        .from(ownerRequestCardItems)
        .innerJoin(
          ownerRequestCards,
          eq(ownerRequestCardItems.cardId, ownerRequestCards.id),
        )
        .where(
          and(
            eq(ownerRequestCardItems.requestId, requestId),
            isNotNull(ownerRequestCards.sealedAt),
          ),
        )
        .limit(1);
      return rows.length > 0;
    },

    async openCardsOf(ownerSub) {
      const rows = await db
        .select()
        .from(ownerRequestCards)
        .where(
          and(
            eq(ownerRequestCards.ownerSub, ownerSub),
            isNull(ownerRequestCards.closedAt),
          ),
        );
      return rows.map(toCard);
    },

    async deleteEndedDismissals() {
      const removed = await db
        .delete(ownerRequestDismissals)
        .where(sql`${ownerRequestDismissals.until} <= now()`)
        .returning({ host: ownerRequestDismissals.host });
      return removed.length;
    },

    async hostsBlockedSince({ ownerSub, agentId, since }) {
      const rows = await db
        .select({
          n: sql<number>`count(distinct ${ownerRequestCardItems.host})::int`,
        })
        .from(ownerRequestCardItems)
        .innerJoin(
          ownerRequestCards,
          eq(ownerRequestCardItems.cardId, ownerRequestCards.id),
        )
        .where(
          and(
            eq(ownerRequestCards.ownerSub, ownerSub),
            eq(ownerRequestCards.agentId, agentId),
            sql`${ownerRequestCardItems.host} IS NOT NULL`,
            sql`${ownerRequestCardItems.host} <> 'web search'`,
            sql`${ownerRequestCardItems.createdAt} >= ${since.toISOString()}::timestamptz`,
          ),
        );
      return rows[0]?.n ?? 0;
    },

    async ownersWhoGetCards() {
      if (audience === "nobody") return [];
      const optedIn =
        audience === "stored-on"
          ? sql`EXISTS (SELECT 1 FROM ${userFeatures} WHERE ${userFeatures.owner} = ${identityLinks.keycloakSub} AND ${userFeatures.feature} = ${OWNER_REQUESTS_FEATURE} AND ${userFeatures.enabled} = true)`
          : undefined;
      const active = db
        .select({ teamId: slackInstalls.teamId })
        .from(slackInstalls)
        .where(eq(slackInstalls.credentialState, "active"));
      const rows = await db
        .selectDistinct({ ownerSub: identityLinks.keycloakSub })
        .from(identityLinks)
        .where(
          and(
            eq(identityLinks.provider, "slack"),
            eq(identityLinks.source, "oauth"),
            or(
              inArray(identityLinks.teamId, active),
              and(
                isNull(identityLinks.teamId),
                sql`(SELECT count(*) FROM ${slackInstalls} WHERE ${slackInstalls.credentialState} = 'active') = 1`,
              ),
            ),
            optedIn,
          ),
        );
      return rows.map((row) => row.ownerSub);
    },

    async placedSince(since) {
      const rows = await db
        .selectDistinct({ requestId: ownerRequestCardItems.requestId })
        .from(ownerRequestCardItems)
        .innerJoin(
          ownerRequestCards,
          eq(ownerRequestCardItems.cardId, ownerRequestCards.id),
        )
        .where(
          and(
            eq(ownerRequestCardItems.requestKind, "approval"),
            isNull(ownerRequestCards.closedAt),
            gte(ownerRequestCardItems.createdAt, since),
          ),
        );
      return rows.map((row) => row.requestId);
    },

    async listAgentIds() {
      const cardAgents = await db
        .selectDistinct({ agentId: ownerRequestCards.agentId })
        .from(ownerRequestCards);
      const dismissalAgents = await db
        .selectDistinct({ agentId: ownerRequestDismissals.agentId })
        .from(ownerRequestDismissals);
      return [
        ...new Set(
          [...cardAgents, ...dismissalAgents].map((row) => row.agentId),
        ),
      ];
    },

    async deleteForAgent(agentId) {
      await db
        .delete(ownerRequestCards)
        .where(eq(ownerRequestCards.agentId, agentId));
      await db
        .delete(ownerRequestDismissals)
        .where(eq(ownerRequestDismissals.agentId, agentId));
    },

    async dismissed({ ownerSub, agentId, host }) {
      const rows = await db
        .select({ host: ownerRequestDismissals.host })
        .from(ownerRequestDismissals)
        .where(
          and(
            eq(ownerRequestDismissals.ownerSub, ownerSub),
            eq(ownerRequestDismissals.agentId, agentId),
            eq(ownerRequestDismissals.host, host),
            sql`${ownerRequestDismissals.until} > now()`,
          ),
        )
        .limit(1);
      return rows.length > 0;
    },
  };
}
