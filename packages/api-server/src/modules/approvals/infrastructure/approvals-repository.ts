import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  lt,
  lte,
  ne,
  notInArray,
  or,
  sql,
  type Db,
} from "db";
import { pendingApprovals } from "db";
import type {
  ApprovalPayload,
  ApprovalStatus,
  ApprovalType,
  ApprovalVerdict,
  HeldPromptEnd,
  OwnerRoute,
} from "api-server-api";
import type { PendingApprovalRow } from "../domain/types.js";

export interface ListApprovalsRepoOpts {
  limit?: number;
  status?: ApprovalStatus;
}

export async function deletePendingSpendQuestions(
  db: Db,
  ownerSub: string,
  limitId: string,
): Promise<Array<{ id: string; agentId: string }>> {
  return db
    .delete(pendingApprovals)
    .where(
      and(
        eq(pendingApprovals.ownerSub, ownerSub),
        eq(pendingApprovals.type, "spend_limit"),
        eq(pendingApprovals.status, "pending"),
        sql`${pendingApprovals.payload}->>'limitId' = ${limitId}`,
      ),
    )
    .returning({ id: pendingApprovals.id, agentId: pendingApprovals.agentId });
}

const RUNTIME_GONE_AFTER_MS = 24 * 60 * 60 * 1000;

export interface ApprovalsRepository {
  insertPending(row: NewPendingApproval): Promise<boolean>;
  insertIfAbsent(row: NewPendingApproval): Promise<boolean>;
  insertSettled(
    row: NewPendingApproval,
    settlement:
      { status: "expired" } | { status: "resolved"; verdict: ApprovalVerdict },
  ): Promise<boolean>;
  getPending(id: string): Promise<PendingApprovalRow | null>;
  findActivePendingExtAuthz(input: {
    agentId: string;
    host: string;
    port: number | undefined;
    method: string;
    path: string;
  }): Promise<PendingApprovalRow | null>;
  findActivePendingWebSearch(input: {
    agentId: string;
    key: string;
  }): Promise<PendingApprovalRow | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: the newest pending approval of a tool call, by its key, whose hold window has not ended. A pending approval past its window can no longer be approved, so a call sent again files a new one instead of joining it. */
  findActivePendingMcpToolCall(input: {
    agentId: string;
    key: string;
  }): Promise<PendingApprovalRow | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: the ids of routed approvals that still wait and have not expired, filed since a time by one of `ownerSubs` and not in `excluding`, oldest first and at most `limit`, for the sweep that keeps the owner's Slack cards true. A harness prompt counts at any age, because a runtime's report can give a route to a prompt that a viewer's client filed long before, and its expiry is then a hold window from that report at most. The sweep passes the owners who can get cards and the requests already on a card, so the batch holds only requests that still need a card, and a newer request is not crowded out by older ones that never will. */
  listPendingRouted(input: {
    since: Date;
    limit: number;
    ownerSubs: readonly string[];
    excluding: readonly string[];
  }): Promise<string[]>;
  /* UNIT_BOUNDARY_DESCRIPTION: how many approvals of one type an agent filed since a time, in every state: for a network request only those of one host, for a web search all of them. A request that joined a waiting approval filed none, so it does not count. */
  countSince(input: {
    agentId: string;
    type: "ext_authz" | "web_search";
    host: string | null;
    since: Date;
  }): Promise<number>;
  /* UNIT_BOUNDARY_DESCRIPTION: the pending approval of a post outside the Agent's connected conversations, by its key, whose window has not ended, so the same post asked again joins it. */
  findActivePendingSlackPost(input: {
    agentId: string;
    key: string;
  }): Promise<PendingApprovalRow | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: uses up one approve once, so a request the client sent again after it gave up can pass once. By shape, it takes the oldest unused approve once of that request (a network request by host, port, method and path; a web search or a tool call by its key) answered after `answeredSince`, so an answer stays usable for a hold window after it was given; with `unexpired`, only one whose approval has not reached its expiry. By id, it takes that approval, for the held request it released. It returns the id it used, or null when there was none to use, such as when another request got there first. */
  consumeAllowOnce(
    target:
      | {
          agentId: string;
          shape: AllowOnceShape;
          answeredSince: Date;
          unexpired?: boolean;
        }
      | { id: string },
  ): Promise<string | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: uses up one deny once of a platform search, by its key: the oldest one that no call has read and whose approval has not reached its expiry. A platform search's tool call stops waiting before its approval ends, so a deny given while no call waits has only the next call with that query to reach. It returns the id it used, or null when there was none. */
  consumeDenyOnce(target: {
    agentId: string;
    key: string;
  }): Promise<string | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: moves a waiting request to the `turn` route and gives it a new expiry, when a request of an addressed Slack turn joins it. With `unrouted`, only a waiting request with no route changes, to that route: a harness prompt that a viewer's client filed before the runtime's report or the Slack relay named a route for it. A route is never lowered or replaced, so a row already on `turn`, or on any route with `unrouted`, is left as it is; it returns whether the row changed. The same update drops where the gate refused the request at once, because a request that joins it now waits. */
  raiseRoute(
    id: string,
    expiresAt: Date,
    unrouted?: OwnerRoute,
  ): Promise<boolean>;
  /* UNIT_BOUNDARY_DESCRIPTION: drops where the gate refused a waiting request at once, when a request that the gate holds joins it, so the request reads as waiting again. It returns whether the row changed. */
  clearRefusal(id: string): Promise<boolean>;
  listPendingForOwner(
    ownerSub: string,
    opts?: ListApprovalsRepoOpts,
  ): Promise<PendingApprovalRow[]>;
  listPendingForInstance(
    agentId: string,
    opts?: ListApprovalsRepoOpts,
  ): Promise<PendingApprovalRow[]>;
  /* UNIT_BOUNDARY_DESCRIPTION: every waiting egress request a driver filed on its child, unpaged, so a dedupe or a withdraw sees each one; a driver replaces the whole set on each update, so it stays as large as the driver's last rules. */
  listPendingChildEgressRequests(
    childId: string,
  ): Promise<PendingApprovalRow[]>;
  /* UNIT_BOUNDARY_DESCRIPTION: every waiting request, of any owner, for a child's rule that is wider than its driver's own, for the switch that answers them all at once when it turns on. */
  listPendingWiderChildEgressRequests(): Promise<PendingApprovalRow[]>;
  listAgentsWithPendingChildEgressRequests(
    agentIds: readonly string[],
  ): Promise<string[]>;
  resolvePending(
    id: string,
    verdict: "allow_once" | "allow" | "deny_once" | "deny",
    decidedBy: string,
    opts?: { markDelivered?: boolean },
  ): Promise<boolean>;
  resolveExpired(
    id: string,
    verdict: "allow" | "deny",
    decidedBy: string,
  ): Promise<boolean>;
  markDelivered(id: string): Promise<void>;
  correctResolvedVerdict(
    id: string,
    verdict: ApprovalVerdict,
  ): Promise<boolean>;
  listResolvedUndelivered(opts: {
    staleMs: number;
    limit: number;
  }): Promise<PendingApprovalRow[]>;
  /* UNIT_BOUNDARY_DESCRIPTION: expires a pending approval; `ended` records on a held prompt why it ended without an answer. */
  expirePending(
    id: string,
    opts?: { onlyIfDue?: boolean; ended?: HeldPromptEnd },
  ): Promise<boolean>;
  /* UNIT_BOUNDARY_DESCRIPTION: expires every pending approval whose expiry has passed, except a harness prompt the runtime reported: the runtime holds that prompt and reports how it ended, and it starts a new wait when a viewer leaves without answering, so such a prompt expires here only a day after its expiry, when its runtime is gone. */
  expireOverdue(now: Date): Promise<
    Array<{
      id: string;
      agentId: string;
      ownerSub: string;
      ownerRoute: OwnerRoute | null;
    }>
  >;
  deleteForAgent(agentId: string): Promise<void>;
  listDistinctAgentIds(): Promise<string[]>;
}

export interface NewPendingApproval {
  id: string;
  type: ApprovalType;
  agentId: string;
  ownerSub: string;
  sessionId: string | null;
  payload: ApprovalPayload;
  expiresAt: Date;
  ownerRoute?: OwnerRoute | null;
}

export type AllowOnceShape =
  | {
      type: "ext_authz";
      host: string;
      port: number | undefined;
      method: string;
      path: string;
    }
  | { type: "web_search" | "mcp_tool_call"; key: string };

interface RawPending {
  id: string;
  type: string;
  agentId: string;
  ownerSub: string;
  sessionId: string | null;
  payload: unknown;
  createdAt: Date | string;
  expiresAt: Date | string;
  resolvedAt: Date | string | null;
  verdict: string | null;
  decidedBy: string | null;
  status: string;
  deliveredAt: Date | string | null;
  ownerRoute: string | null;
}

const DEFAULT_LIST_LIMIT = 100;
const MAX_LIST_LIMIT = 500;

function clampLimit(requested: number | undefined): number {
  if (requested === undefined) return DEFAULT_LIST_LIMIT;
  if (requested < 1) return DEFAULT_LIST_LIMIT;
  return Math.min(requested, MAX_LIST_LIMIT);
}

const toDate = (v: Date | string): Date =>
  v instanceof Date ? v : new Date(v);

function toPendingRow(r: RawPending): PendingApprovalRow {
  return {
    id: r.id,
    type: r.type as ApprovalType,
    agentId: r.agentId,
    ownerSub: r.ownerSub,
    sessionId: r.sessionId,
    payload: r.payload as ApprovalPayload,
    createdAt: toDate(r.createdAt),
    expiresAt: toDate(r.expiresAt),
    resolvedAt: r.resolvedAt === null ? null : toDate(r.resolvedAt),
    verdict: r.verdict as PendingApprovalRow["verdict"],
    decidedBy: r.decidedBy,
    status: r.status as ApprovalStatus,
    deliveredAt: r.deliveredAt === null ? null : toDate(r.deliveredAt),
    ownerRoute: (r.ownerRoute ?? null) as OwnerRoute | null,
  };
}

const payloadLeavingPending = sql`CASE WHEN ${pendingApprovals.type} = 'mcp_tool_call' THEN ${pendingApprovals.payload} - 'arguments' WHEN ${pendingApprovals.type} = 'slack_post' THEN ${pendingApprovals.payload} - 'text' ELSE ${pendingApprovals.payload} END`;

function sameShape(shape: AllowOnceShape) {
  if (shape.type !== "ext_authz")
    return and(
      eq(pendingApprovals.type, shape.type),
      sql`${pendingApprovals.payload}->>'key' = ${shape.key}`,
    );
  return and(
    eq(pendingApprovals.type, "ext_authz"),
    sql`${pendingApprovals.payload}->>'host' = ${shape.host}`,
    sql`${pendingApprovals.payload}->>'port' IS NOT DISTINCT FROM ${shape.port === undefined ? null : String(shape.port)}`,
    sql`${pendingApprovals.payload}->>'method' = ${shape.method}`,
    sql`${pendingApprovals.payload}->>'path' = ${shape.path}`,
  );
}

// UNIT_BOUNDARY_DESCRIPTION: the approvals store. A tool-call approval keeps the call's arguments only while it waits, and an approval of a post outside the connected conversations keeps its text only while it waits: every update that moves a row out of `pending` (a verdict or an expiry) drops `arguments` or `text` from its payload in the same statement. For a network, web-search or tool-call approval, `delivered_at` marks an approve once that a request has used up, and for a platform search also a deny once that a call has read; no frame is ever delivered for one, so nothing else reads or sets it on such a row.
export function createApprovalsRepository(db: Db): ApprovalsRepository {
  return {
    async insertPending(row) {
      const written = await db
        .insert(pendingApprovals)
        .values({
          id: row.id,
          type: row.type,
          agentId: row.agentId,
          ownerSub: row.ownerSub,
          sessionId: row.sessionId,
          payload: row.payload,
          expiresAt: row.expiresAt,
          ownerRoute: row.ownerRoute ?? null,
        })
        .onConflictDoUpdate({
          target: pendingApprovals.id,
          set: {
            type: row.type,
            agentId: row.agentId,
            ownerSub: row.ownerSub,
            sessionId: row.sessionId,
            payload: row.payload,
            expiresAt: row.expiresAt,
            ownerRoute: row.ownerRoute ?? null,
            createdAt: new Date(),
            status: "pending",
            resolvedAt: null,
            verdict: null,
            decidedBy: null,
            deliveredAt: null,
          },
          setWhere: sql`${pendingApprovals.status} = 'expired' OR (${pendingApprovals.status} = 'resolved' AND ${pendingApprovals.deliveredAt} IS NOT NULL)`,
        })
        .returning({ id: pendingApprovals.id });
      return written.length > 0;
    },

    async insertIfAbsent(row) {
      const written = await db
        .insert(pendingApprovals)
        .values({
          id: row.id,
          type: row.type,
          agentId: row.agentId,
          ownerSub: row.ownerSub,
          sessionId: row.sessionId,
          payload: row.payload,
          expiresAt: row.expiresAt,
          ownerRoute: row.ownerRoute ?? null,
        })
        .onConflictDoNothing({ target: pendingApprovals.id })
        .returning({ id: pendingApprovals.id });
      return written.length > 0;
    },

    async insertSettled(row, settlement) {
      const now = new Date();
      const written = await db
        .insert(pendingApprovals)
        .values({
          id: row.id,
          type: row.type,
          agentId: row.agentId,
          ownerSub: row.ownerSub,
          sessionId: row.sessionId,
          payload: row.payload,
          expiresAt: row.expiresAt,
          status: settlement.status,
          verdict: settlement.status === "resolved" ? settlement.verdict : null,
          decidedBy: "in-session",
          resolvedAt: now,
          deliveredAt: now,
        })
        .onConflictDoNothing({ target: pendingApprovals.id })
        .returning({ id: pendingApprovals.id });
      return written.length > 0;
    },

    async getPending(id) {
      const rows = await db
        .select()
        .from(pendingApprovals)
        .where(eq(pendingApprovals.id, id));
      return rows.length ? toPendingRow(rows[0] as RawPending) : null;
    },

    async findActivePendingExtAuthz({ agentId, host, port, method, path }) {
      const rows = await db.execute(sql`
        SELECT id, type, agent_id AS "agentId",
               owner_sub AS "ownerSub", session_id AS "sessionId", payload,
               created_at AS "createdAt", expires_at AS "expiresAt",
               resolved_at AS "resolvedAt", verdict, decided_by AS "decidedBy",
               status, delivered_at AS "deliveredAt",
               owner_route AS "ownerRoute"
        FROM ${pendingApprovals}
        WHERE agent_id = ${agentId}
          AND status = 'pending'
          AND type = 'ext_authz'
          AND payload->>'host' = ${host}
          AND payload->>'port' IS NOT DISTINCT FROM ${port === undefined ? null : String(port)}
          AND payload->>'method' = ${method}
          AND payload->>'path' = ${path}
        ORDER BY created_at DESC
        LIMIT 1
      `);
      const list = rows as unknown as RawPending[];
      return list.length ? toPendingRow(list[0]) : null;
    },

    async findActivePendingWebSearch({ agentId, key }) {
      const rows = await db
        .select()
        .from(pendingApprovals)
        .where(
          and(
            eq(pendingApprovals.agentId, agentId),
            eq(pendingApprovals.status, "pending"),
            eq(pendingApprovals.type, "web_search"),
            sql`${pendingApprovals.payload}->>'key' = ${key}`,
          ),
        )
        .orderBy(desc(pendingApprovals.createdAt))
        .limit(1);
      return rows.length ? toPendingRow(rows[0] as RawPending) : null;
    },

    async findActivePendingMcpToolCall({ agentId, key }) {
      const rows = await db
        .select()
        .from(pendingApprovals)
        .where(
          and(
            eq(pendingApprovals.agentId, agentId),
            eq(pendingApprovals.status, "pending"),
            eq(pendingApprovals.type, "mcp_tool_call"),
            sql`${pendingApprovals.payload}->>'key' = ${key}`,
            sql`${pendingApprovals.expiresAt} > now()`,
          ),
        )
        .orderBy(desc(pendingApprovals.createdAt))
        .limit(1);
      return rows.length ? toPendingRow(rows[0] as RawPending) : null;
    },

    async listPendingRouted({ since, limit, ownerSubs, excluding }) {
      if (ownerSubs.length === 0) return [];
      const rows = await db
        .select({ id: pendingApprovals.id })
        .from(pendingApprovals)
        .where(
          and(
            inArray(pendingApprovals.ownerRoute, ["turn", "background"]),
            eq(pendingApprovals.status, "pending"),
            or(
              sql`${pendingApprovals.createdAt} >= ${since.toISOString()}::timestamptz`,
              eq(pendingApprovals.type, "acp_native"),
            ),
            sql`${pendingApprovals.expiresAt} > now()`,
            inArray(pendingApprovals.ownerSub, [...ownerSubs]),
            excluding.length > 0
              ? notInArray(pendingApprovals.id, [...excluding])
              : undefined,
          ),
        )
        .orderBy(asc(pendingApprovals.createdAt))
        .limit(limit);
      return rows.map((row) => row.id);
    },

    async countSince({ agentId, type, host, since }) {
      const rows = await db
        .select({ n: sql<number>`count(*)::int` })
        .from(pendingApprovals)
        .where(
          and(
            eq(pendingApprovals.agentId, agentId),
            eq(pendingApprovals.type, type),
            sql`${pendingApprovals.createdAt} >= ${since.toISOString()}::timestamptz`,
            ...(host === null
              ? []
              : [sql`${pendingApprovals.payload}->>'host' = ${host}`]),
          ),
        );
      return rows[0]?.n ?? 0;
    },

    async findActivePendingSlackPost({ agentId, key }) {
      const rows = await db
        .select()
        .from(pendingApprovals)
        .where(
          and(
            eq(pendingApprovals.agentId, agentId),
            eq(pendingApprovals.status, "pending"),
            eq(pendingApprovals.type, "slack_post"),
            sql`${pendingApprovals.payload}->>'key' = ${key}`,
            sql`${pendingApprovals.expiresAt} > now()`,
          ),
        )
        .orderBy(desc(pendingApprovals.createdAt))
        .limit(1);
      return rows.length ? toPendingRow(rows[0] as RawPending) : null;
    },

    async consumeAllowOnce(target) {
      const unused = and(
        eq(pendingApprovals.status, "resolved"),
        eq(pendingApprovals.verdict, "allow_once"),
        isNull(pendingApprovals.deliveredAt),
      );
      const which =
        "id" in target
          ? eq(pendingApprovals.id, target.id)
          : inArray(
              pendingApprovals.id,
              db
                .select({ id: pendingApprovals.id })
                .from(pendingApprovals)
                .where(
                  and(
                    unused,
                    eq(pendingApprovals.agentId, target.agentId),
                    sameShape(target.shape),
                    sql`${pendingApprovals.resolvedAt} > ${target.answeredSince.toISOString()}::timestamptz`,
                    target.unexpired
                      ? sql`${pendingApprovals.expiresAt} > now()`
                      : undefined,
                  ),
                )
                .orderBy(asc(pendingApprovals.createdAt))
                .limit(1)
                .for("update", { skipLocked: true }),
            );
      const rows = await db
        .update(pendingApprovals)
        .set({ deliveredAt: new Date() })
        .where(and(which, unused))
        .returning({ id: pendingApprovals.id });
      return rows[0]?.id ?? null;
    },

    async consumeDenyOnce({ agentId, key }) {
      const unread = and(
        eq(pendingApprovals.status, "resolved"),
        eq(pendingApprovals.verdict, "deny_once"),
        isNull(pendingApprovals.deliveredAt),
      );
      const rows = await db
        .update(pendingApprovals)
        .set({ deliveredAt: new Date() })
        .where(
          and(
            unread,
            inArray(
              pendingApprovals.id,
              db
                .select({ id: pendingApprovals.id })
                .from(pendingApprovals)
                .where(
                  and(
                    unread,
                    eq(pendingApprovals.agentId, agentId),
                    sameShape({ type: "web_search", key }),
                    sql`${pendingApprovals.expiresAt} > now()`,
                  ),
                )
                .orderBy(asc(pendingApprovals.createdAt))
                .limit(1)
                .for("update", { skipLocked: true }),
            ),
          ),
        )
        .returning({ id: pendingApprovals.id });
      return rows[0]?.id ?? null;
    },

    async raiseRoute(id, expiresAt, unrouted) {
      const rows = await db
        .update(pendingApprovals)
        .set({
          ownerRoute: unrouted ?? "turn",
          expiresAt,
          payload: sql`${pendingApprovals.payload} - 'refusedIn'`,
        })
        .where(
          and(
            eq(pendingApprovals.id, id),
            eq(pendingApprovals.status, "pending"),
            unrouted
              ? isNull(pendingApprovals.ownerRoute)
              : sql`${pendingApprovals.ownerRoute} IS DISTINCT FROM 'turn'`,
          ),
        )
        .returning({ id: pendingApprovals.id });
      return rows.length > 0;
    },

    async clearRefusal(id) {
      const rows = await db
        .update(pendingApprovals)
        .set({ payload: sql`${pendingApprovals.payload} - 'refusedIn'` })
        .where(
          and(
            eq(pendingApprovals.id, id),
            eq(pendingApprovals.status, "pending"),
            sql`${pendingApprovals.payload}->>'refusedIn' IS NOT NULL`,
          ),
        )
        .returning({ id: pendingApprovals.id });
      return rows.length > 0;
    },

    async listPendingForOwner(ownerSub, opts) {
      const limit = clampLimit(opts?.limit);
      const where = opts?.status
        ? and(
            eq(pendingApprovals.ownerSub, ownerSub),
            eq(pendingApprovals.status, opts.status),
          )
        : eq(pendingApprovals.ownerSub, ownerSub);
      const rows = await db
        .select()
        .from(pendingApprovals)
        .where(where)
        .orderBy(desc(pendingApprovals.createdAt))
        .limit(limit);
      return rows.map((r) => toPendingRow(r as RawPending));
    },

    async listPendingForInstance(agentId, opts) {
      const limit = clampLimit(opts?.limit);
      const forInstance = or(
        eq(pendingApprovals.agentId, agentId),
        sql`${pendingApprovals.payload}->>'forAgentId' = ${agentId}`,
      );
      const where = opts?.status
        ? and(forInstance, eq(pendingApprovals.status, opts.status))
        : forInstance;
      const rows = await db
        .select()
        .from(pendingApprovals)
        .where(where)
        .orderBy(desc(pendingApprovals.createdAt))
        .limit(limit);
      return rows.map((r) => toPendingRow(r as RawPending));
    },

    async listPendingChildEgressRequests(childId) {
      const rows = await db
        .select()
        .from(pendingApprovals)
        .where(
          and(
            eq(pendingApprovals.agentId, childId),
            eq(pendingApprovals.status, "pending"),
            eq(pendingApprovals.type, "egress_proposal"),
            sql`${pendingApprovals.payload}->>'forAgentId' is not null`,
          ),
        );
      return rows.map((r) => toPendingRow(r as RawPending));
    },

    async listAgentsWithPendingChildEgressRequests(agentIds) {
      if (agentIds.length === 0) return [];
      const rows = await db
        .selectDistinct({ agentId: pendingApprovals.agentId })
        .from(pendingApprovals)
        .where(
          and(
            inArray(pendingApprovals.agentId, [...agentIds]),
            eq(pendingApprovals.status, "pending"),
            eq(pendingApprovals.type, "egress_proposal"),
            sql`${pendingApprovals.payload}->>'forAgentId' is not null`,
          ),
        );
      return rows.map((r) => r.agentId);
    },

    async listPendingWiderChildEgressRequests() {
      const rows = await db
        .select()
        .from(pendingApprovals)
        .where(
          and(
            eq(pendingApprovals.status, "pending"),
            eq(pendingApprovals.type, "egress_proposal"),
            sql`${pendingApprovals.payload}->>'widerThanDriver' = 'true'`,
          ),
        );
      return rows.map((r) => toPendingRow(r as RawPending));
    },

    async resolvePending(id, verdict, decidedBy, opts) {
      const now = new Date();
      const rows = await db
        .update(pendingApprovals)
        .set({
          status: "resolved",
          verdict,
          decidedBy,
          resolvedAt: now,
          payload: payloadLeavingPending,
          ...(opts?.markDelivered ? { deliveredAt: now } : {}),
        })
        .where(
          and(
            eq(pendingApprovals.id, id),
            eq(pendingApprovals.status, "pending"),
          ),
        )
        .returning({ id: pendingApprovals.id });
      return rows.length > 0;
    },

    async resolveExpired(id, verdict, decidedBy) {
      const now = new Date();
      const rows = await db
        .update(pendingApprovals)
        .set({
          status: "resolved",
          verdict,
          decidedBy,
          resolvedAt: now,
          deliveredAt: now,
        })
        .where(
          and(
            eq(pendingApprovals.id, id),
            eq(pendingApprovals.status, "expired"),
          ),
        )
        .returning({ id: pendingApprovals.id });
      return rows.length > 0;
    },

    async markDelivered(id) {
      await db
        .update(pendingApprovals)
        .set({ deliveredAt: new Date() })
        .where(
          and(
            eq(pendingApprovals.id, id),
            eq(pendingApprovals.status, "resolved"),
            isNull(pendingApprovals.deliveredAt),
          ),
        );
    },

    async correctResolvedVerdict(id, verdict) {
      const rows = await db
        .update(pendingApprovals)
        .set({ verdict, resolvedAt: new Date() })
        .where(
          and(
            eq(pendingApprovals.id, id),
            eq(pendingApprovals.status, "resolved"),
            ne(pendingApprovals.verdict, verdict),
          ),
        )
        .returning({ id: pendingApprovals.id });
      return rows.length > 0;
    },

    async listResolvedUndelivered({ staleMs, limit }) {
      const cutoff = new Date(Date.now() - staleMs);
      const rows = await db
        .select()
        .from(pendingApprovals)
        .where(
          and(
            eq(pendingApprovals.status, "resolved"),
            isNull(pendingApprovals.deliveredAt),
            lt(pendingApprovals.resolvedAt, cutoff),
          ),
        )
        .orderBy(asc(pendingApprovals.resolvedAt))
        .limit(limit);
      return rows.map((r) => toPendingRow(r as RawPending));
    },

    async expirePending(id, opts) {
      const now = new Date();
      const rows = await db
        .update(pendingApprovals)
        .set({
          status: "expired",
          resolvedAt: now,
          payload: opts?.ended
            ? sql`${payloadLeavingPending} || jsonb_build_object('ended', ${opts.ended}::text)`
            : payloadLeavingPending,
        })
        .where(
          and(
            eq(pendingApprovals.id, id),
            eq(pendingApprovals.status, "pending"),
            opts?.onlyIfDue ? lte(pendingApprovals.expiresAt, now) : undefined,
          ),
        )
        .returning({ id: pendingApprovals.id });
      return rows.length > 0;
    },

    async expireOverdue(now) {
      const rows = await db
        .update(pendingApprovals)
        .set({
          status: "expired",
          resolvedAt: now,
          payload: payloadLeavingPending,
        })
        .where(
          and(
            eq(pendingApprovals.status, "pending"),
            lt(pendingApprovals.expiresAt, now),
            or(
              ne(pendingApprovals.type, "acp_native"),
              isNull(pendingApprovals.ownerRoute),
              lt(
                pendingApprovals.expiresAt,
                new Date(now.getTime() - RUNTIME_GONE_AFTER_MS),
              ),
            ),
          ),
        )
        .returning({
          id: pendingApprovals.id,
          agentId: pendingApprovals.agentId,
          ownerSub: pendingApprovals.ownerSub,
          ownerRoute: pendingApprovals.ownerRoute,
        });
      return rows.map((row) => ({
        ...row,
        ownerRoute: row.ownerRoute as OwnerRoute | null,
      }));
    },

    async deleteForAgent(agentId) {
      await db
        .delete(pendingApprovals)
        .where(eq(pendingApprovals.agentId, agentId));
    },

    async listDistinctAgentIds() {
      const rows = await db.execute<{ agent_id: string }>(sql`
        SELECT DISTINCT agent_id FROM ${pendingApprovals}
      `);
      return (rows as unknown as Array<{ agent_id: string }>).map(
        (r) => r.agent_id,
      );
    },
  };
}
