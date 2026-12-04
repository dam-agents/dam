import {
  and,
  desc,
  eq,
  inArray,
  isNull,
  lt,
  or,
  sql,
  type Db,
  type DbTx,
  runtimeStateOutbox,
  runtimeEvents,
  agents as agentsTable,
} from "db";
import type {
  ContributionKind,
  DriverFailure,
  RuntimeEventKind,
  WorkspaceFailure,
  WorkspaceMutationKind,
} from "api-server-api";
import {
  runtimeFeaturesOf,
  workspaceMutationEventKinds,
  type RuntimeFeatures,
} from "agent-runtime-api";
import { kindSetChanged } from "../domain/capability-filter.js";

export interface OutboxRow {
  agentId: string;
  version: number;
  lastEnqueuedAt: Date;
  lastSettledVersion: number;
  lastAppliedVersion: number;
  lastAppliedHash: string | null;
  lastAppliedAt: Date | null;
  applyFailures: DriverFailure[];
  applyAttempts: number;
  droppedContributionKinds: ContributionKind[];
}

export interface PendingEventRow {
  id: string;
  agentId: string;
  kind: RuntimeEventKind;
  payload: unknown;
  version: number;
  expiresAt: Date;
}

const MAX_APPLY_ATTEMPTS = 8;

const pendingEventColumns = {
  id: runtimeEvents.id,
  agentId: runtimeEvents.agentId,
  kind: runtimeEvents.kind,
  payload: runtimeEvents.payload,
  version: runtimeEvents.version,
  expiresAt: runtimeEvents.expiresAt,
};

export interface EventGiveUp {
  id: string;
  kind: RuntimeEventKind;
}

export type TriggerEventState = "pending" | "settled" | "expired";

export interface ApplyTransitions {
  newlyFailed: DriverFailure[];
  recovered: string[];
  gaveUp: DriverFailure[];
  eventsGaveUp: EventGiveUp[];
  settledEvents: PendingEventRow[];
  droppedKindsChanged: boolean;
}

export interface OutboxRepo {
  getRow(agentId: string, tx?: Db | DbTx): Promise<OutboxRow | null>;
  getRows(agentIds: string[]): Promise<OutboxRow[]>;
  runtimeFeaturesMany(
    agentIds: string[],
  ): Promise<Map<string, RuntimeFeatures>>;
  bumpVersion(
    agentId: string,
    tx?: Db | DbTx,
    resetContributionErrors?: boolean,
  ): Promise<number>;
  pendingEvents(agentId: string): Promise<PendingEventRow[]>;
  claimEventReport(
    eventId: string,
    agentId: string,
    detail: string | null,
  ): Promise<PendingEventRow | null>;
  readEventReport(
    agentId: string,
    eventId: string,
  ): Promise<{ reportedAt: Date | null; error: string | null } | null>;
  recordOutcome(
    agentId: string,
    settledVersion: number,
    result: {
      appliedVersion: number;
      appliedHash: string | null;
      failures: DriverFailure[];
      settledEventIds: string[];
      deliveredEventIds: string[];
      droppedContributionKinds: ContributionKind[];
    },
  ): Promise<ApplyTransitions>;
  listRetryable(): Promise<OutboxRow[]>;
  preparingWorkspaceAgentIds(agentIds: string[]): Promise<Set<string>>;
  workspaceFailures(
    agentIds: string[],
  ): Promise<Map<string, WorkspaceFailure[]>>;
  latestWorkspaceEvent(
    agentId: string,
    kind: WorkspaceMutationKind,
  ): Promise<PendingEventRow | null>;
  markEventsUndeliverable(
    agentId: string,
    kinds: RuntimeEventKind[],
  ): Promise<number>;
  supersedePending(
    agentId: string,
    kind: RuntimeEventKind,
    tx?: Db | DbTx,
  ): Promise<void>;
  deleteExpiredEvents(): Promise<PendingEventRow[]>;
  triggerEventState(
    agentId: string,
    scheduleId: string,
  ): Promise<TriggerEventState>;
  deleteForAgent(agentId: string): Promise<void>;
  listAgentIds(): Promise<string[]>;
  insertEvent(
    input: PendingEventRow & { createdAt?: Date },
    tx?: Db | DbTx,
  ): Promise<void>;
}

export function createOutboxRepo(db: Db): OutboxRepo {
  return {
    async getRow(agentId, tx = db): Promise<OutboxRow | null> {
      const rows = (await tx
        .select()
        .from(runtimeStateOutbox)
        .where(eq(runtimeStateOutbox.agentId, agentId))) as OutboxRow[];
      return rows[0] ?? null;
    },

    async runtimeFeaturesMany(agentIds): Promise<Map<string, RuntimeFeatures>> {
      const result = new Map<string, RuntimeFeatures>();
      if (agentIds.length === 0) return result;
      const rows = await db
        .select({
          id: agentsTable.id,
          caps: agentsTable.runtimeCapabilities,
        })
        .from(agentsTable)
        .where(inArray(agentsTable.id, agentIds));
      for (const row of rows) {
        result.set(row.id, runtimeFeaturesOf(row.caps));
      }
      return result;
    },

    async getRows(agentIds): Promise<OutboxRow[]> {
      if (agentIds.length === 0) return [];
      const rows = (await db
        .select()
        .from(runtimeStateOutbox)
        .where(inArray(runtimeStateOutbox.agentId, agentIds))) as OutboxRow[];
      return rows;
    },

    async bumpVersion(
      agentId,
      tx = db,
      resetContributionErrors = true,
    ): Promise<number> {
      const clearErrors = resetContributionErrors
        ? sql`, apply_attempts = 0, apply_failures = '[]'::jsonb`
        : sql``;
      const result = (await tx.execute(
        sql`
          INSERT INTO runtime_state_outbox (agent_id, version, last_enqueued_at)
          VALUES (${agentId}, 1, now())
          ON CONFLICT (agent_id) DO UPDATE
            SET version = runtime_state_outbox.version + 1,
                last_enqueued_at = now()${clearErrors}
          RETURNING version
        `,
      )) as unknown as { version: number }[];
      return result[0]!.version;
    },

    async claimEventReport(
      eventId,
      agentId,
      detail,
    ): Promise<PendingEventRow | null> {
      const rows = (await db
        .update(runtimeEvents)
        .set({ error: detail, reportedAt: new Date() })
        .where(
          and(
            eq(runtimeEvents.id, eventId),
            eq(runtimeEvents.agentId, agentId),
            isNull(runtimeEvents.reportedAt),
          ),
        )
        .returning()) as PendingEventRow[];
      return rows[0] ?? null;
    },

    async readEventReport(agentId, eventId) {
      const rows = await db
        .select({
          reportedAt: runtimeEvents.reportedAt,
          error: runtimeEvents.error,
        })
        .from(runtimeEvents)
        .where(
          and(
            eq(runtimeEvents.id, eventId),
            eq(runtimeEvents.agentId, agentId),
          ),
        )
        .limit(1);
      return rows[0] ?? null;
    },

    async pendingEvents(agentId): Promise<PendingEventRow[]> {
      const rows = (await db
        .select()
        .from(runtimeEvents)
        .where(
          and(
            eq(runtimeEvents.agentId, agentId),
            isNull(runtimeEvents.dispatchedAt),
            sql`${runtimeEvents.expiresAt} > now()`,
          ),
        )
        .orderBy(runtimeEvents.version)) as {
        id: string;
        agentId: string;
        kind: string;
        payload: unknown;
        version: number;
        expiresAt: Date;
      }[];
      return rows.map((r) => ({
        id: r.id,
        agentId: r.agentId,
        kind: r.kind as RuntimeEventKind,
        payload: r.payload,
        version: r.version,
        expiresAt: r.expiresAt,
      }));
    },

    async recordOutcome(
      agentId,
      settledVersion,
      result,
    ): Promise<ApplyTransitions> {
      const clean = result.failures.length === 0 && result.appliedHash !== null;
      return db.transaction(async (tx) => {
        const locked = (await tx
          .select()
          .from(runtimeStateOutbox)
          .where(eq(runtimeStateOutbox.agentId, agentId))
          .for("update")) as OutboxRow[];
        const prev = locked[0];
        if (!prev) {
          return {
            newlyFailed: [],
            recovered: [],
            gaveUp: [],
            eventsGaveUp: [],
            settledEvents: [],
            droppedKindsChanged: false,
          };
        }

        const prevKinds = new Set(prev.applyFailures.map((f) => f.kind));
        const currKinds = new Set(result.failures.map((f) => f.kind));
        const newlyFailed = result.failures.filter(
          (f) => !prevKinds.has(f.kind),
        );
        const recovered = [...prevKinds].filter((k) => !currKinds.has(k));
        const droppedKindsChanged = kindSetChanged(
          prev.droppedContributionKinds,
          result.droppedContributionKinds,
        );

        let settledEvents: PendingEventRow[] = [];
        if (result.settledEventIds.length > 0) {
          settledEvents = (await tx
            .update(runtimeEvents)
            .set({ dispatchedAt: new Date() })
            .where(
              and(
                eq(runtimeEvents.agentId, agentId),
                inArray(runtimeEvents.id, result.settledEventIds),
                isNull(runtimeEvents.dispatchedAt),
              ),
            )
            .returning(pendingEventColumns)) as PendingEventRow[];
          await tx
            .update(runtimeEvents)
            .set({ error: null })
            .where(
              and(
                eq(runtimeEvents.agentId, agentId),
                inArray(runtimeEvents.id, result.settledEventIds),
                inArray(runtimeEvents.kind, [...workspaceMutationEventKinds]),
              ),
            );
        }

        const settledIds = new Set(result.settledEventIds);
        const unsettledIds = result.deliveredEventIds.filter(
          (id) => !settledIds.has(id),
        );
        let eventsGaveUp: EventGiveUp[] = [];
        if (unsettledIds.length > 0) {
          const bumped = (await tx
            .update(runtimeEvents)
            .set({ attempts: sql`${runtimeEvents.attempts} + 1` })
            .where(
              and(
                eq(runtimeEvents.agentId, agentId),
                inArray(runtimeEvents.id, unsettledIds),
                inArray(runtimeEvents.kind, [...workspaceMutationEventKinds]),
                isNull(runtimeEvents.dispatchedAt),
              ),
            )
            .returning({
              id: runtimeEvents.id,
              kind: runtimeEvents.kind,
              attempts: runtimeEvents.attempts,
            })) as { id: string; kind: string; attempts: number }[];
          const exhausted = bumped.filter(
            (r) => r.attempts >= MAX_APPLY_ATTEMPTS,
          );
          if (exhausted.length > 0) {
            await tx
              .update(runtimeEvents)
              .set({
                dispatchedAt: new Date(),
                error: sql`coalesce(${runtimeEvents.error} || ' — ', '') || ${`gave up after ${MAX_APPLY_ATTEMPTS} delivery attempts`}`,
              })
              .where(
                and(
                  eq(runtimeEvents.agentId, agentId),
                  inArray(
                    runtimeEvents.id,
                    exhausted.map((r) => r.id),
                  ),
                ),
              );
            eventsGaveUp = exhausted.map((r) => ({
              id: r.id,
              kind: r.kind as RuntimeEventKind,
            }));
          }
        }

        if (prev.lastSettledVersion > settledVersion) {
          return {
            newlyFailed: [],
            recovered: [],
            gaveUp: [],
            eventsGaveUp,
            settledEvents,
            droppedKindsChanged: false,
          };
        }

        if (!clean) {
          const nextAttempts = prev.applyAttempts + 1;
          await tx
            .update(runtimeStateOutbox)
            .set({
              lastSettledVersion: settledVersion,
              applyFailures: result.failures,
              applyAttempts: nextAttempts,
              droppedContributionKinds: result.droppedContributionKinds,
            })
            .where(eq(runtimeStateOutbox.agentId, agentId));
          const gaveUp =
            prev.applyAttempts < MAX_APPLY_ATTEMPTS &&
            nextAttempts >= MAX_APPLY_ATTEMPTS
              ? result.failures
              : [];
          return {
            newlyFailed,
            recovered,
            gaveUp,
            eventsGaveUp,
            settledEvents,
            droppedKindsChanged,
          };
        }

        await tx
          .update(runtimeStateOutbox)
          .set({
            lastSettledVersion: settledVersion,
            lastAppliedVersion: result.appliedVersion,
            lastAppliedHash: result.appliedHash,
            lastAppliedAt: new Date(),
            applyFailures: [],
            applyAttempts: 0,
            droppedContributionKinds: result.droppedContributionKinds,
          })
          .where(eq(runtimeStateOutbox.agentId, agentId));
        return {
          newlyFailed,
          recovered,
          gaveUp: [],
          eventsGaveUp,
          settledEvents,
          droppedKindsChanged,
        };
      });
    },

    async listRetryable(): Promise<OutboxRow[]> {
      const rows = (await db
        .select()
        .from(runtimeStateOutbox)
        .where(
          or(
            sql`${runtimeStateOutbox.lastSettledVersion} < ${runtimeStateOutbox.version}`,
            and(
              sql`${runtimeStateOutbox.applyFailures} <> '[]'::jsonb`,
              lt(runtimeStateOutbox.applyAttempts, MAX_APPLY_ATTEMPTS),
            ),
            sql`EXISTS (
              SELECT 1 FROM runtime_events re
              WHERE re.agent_id = ${runtimeStateOutbox.agentId}
                AND re.dispatched_at IS NULL
                AND re.expires_at > now()
            )`,
          ),
        )) as OutboxRow[];
      return rows;
    },

    async preparingWorkspaceAgentIds(agentIds): Promise<Set<string>> {
      if (agentIds.length === 0) return new Set();
      const rows = (await db
        .select({ agentId: runtimeEvents.agentId })
        .from(runtimeEvents)
        .where(
          and(
            inArray(runtimeEvents.agentId, agentIds),
            inArray(runtimeEvents.kind, [...workspaceMutationEventKinds]),
            isNull(runtimeEvents.dispatchedAt),
            sql`${runtimeEvents.expiresAt} > now()`,
          ),
        )) as { agentId: string }[];
      return new Set(rows.map((r) => r.agentId));
    },

    async workspaceFailures(
      agentIds,
    ): Promise<Map<string, WorkspaceFailure[]>> {
      const out = new Map<string, WorkspaceFailure[]>();
      if (agentIds.length === 0) return out;
      const rows = (await db
        .select({
          agentId: runtimeEvents.agentId,
          kind: runtimeEvents.kind,
          error: runtimeEvents.error,
          dispatchedAt: runtimeEvents.dispatchedAt,
          attempts: runtimeEvents.attempts,
        })
        .from(runtimeEvents)
        .where(
          and(
            inArray(runtimeEvents.agentId, agentIds),
            inArray(runtimeEvents.kind, [...workspaceMutationEventKinds]),
          ),
        )
        .orderBy(desc(runtimeEvents.version))) as {
        agentId: string;
        kind: WorkspaceMutationKind;
        error: string | null;
        dispatchedAt: Date | null;
        attempts: number;
      }[];
      const seen = new Set<string>();
      for (const r of rows) {
        const key = `${r.agentId}/${r.kind}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (r.error === null) continue;
        const list = out.get(r.agentId) ?? [];
        list.push({
          kind: r.kind,
          error: r.error,
          settled: r.dispatchedAt !== null,
          attempts: r.attempts,
          maxAttempts: MAX_APPLY_ATTEMPTS,
        });
        out.set(r.agentId, list);
      }
      return out;
    },

    async latestWorkspaceEvent(agentId, kind): Promise<PendingEventRow | null> {
      const rows = (await db
        .select({
          id: runtimeEvents.id,
          agentId: runtimeEvents.agentId,
          kind: runtimeEvents.kind,
          payload: runtimeEvents.payload,
          version: runtimeEvents.version,
          expiresAt: runtimeEvents.expiresAt,
        })
        .from(runtimeEvents)
        .where(
          and(eq(runtimeEvents.agentId, agentId), eq(runtimeEvents.kind, kind)),
        )
        .orderBy(desc(runtimeEvents.version))
        .limit(1)) as PendingEventRow[];
      return rows[0] ?? null;
    },

    async markEventsUndeliverable(agentId, kinds): Promise<number> {
      if (kinds.length === 0) return 0;
      const rows = (await db
        .update(runtimeEvents)
        .set({
          dispatchedAt: new Date(),
          error: "event kind not supported by the agent's runtime",
        })
        .where(
          and(
            eq(runtimeEvents.agentId, agentId),
            inArray(runtimeEvents.kind, kinds),
            isNull(runtimeEvents.dispatchedAt),
          ),
        )
        .returning({ id: runtimeEvents.id })) as { id: string }[];
      return rows.length;
    },

    async supersedePending(agentId, kind, tx = db): Promise<void> {
      await tx
        .update(runtimeEvents)
        .set({
          dispatchedAt: new Date(),
          error: "superseded by a newer event of the same kind",
        })
        .where(
          and(
            eq(runtimeEvents.agentId, agentId),
            eq(runtimeEvents.kind, kind),
            isNull(runtimeEvents.dispatchedAt),
          ),
        );
    },

    async deleteForAgent(agentId): Promise<void> {
      await db.delete(runtimeEvents).where(eq(runtimeEvents.agentId, agentId));
      await db
        .delete(runtimeStateOutbox)
        .where(eq(runtimeStateOutbox.agentId, agentId));
    },

    async listAgentIds(): Promise<string[]> {
      const [outbox, events] = await Promise.all([
        db
          .select({ agentId: runtimeStateOutbox.agentId })
          .from(runtimeStateOutbox),
        db
          .selectDistinct({ agentId: runtimeEvents.agentId })
          .from(runtimeEvents),
      ]);
      return [...new Set([...outbox, ...events].map((r) => r.agentId))];
    },

    /* UNIT_BOUNDARY_DESCRIPTION: the trigger a one-time fire committed for a Schedule, which outlives the write of its result: a settled or expired event is what a fire whose result was lost is settled from, so its payload is the only way back to the Schedule it belongs to. */
    async triggerEventState(agentId, scheduleId): Promise<TriggerEventState> {
      const rows = (await db
        .select({
          dispatched: sql<boolean>`${runtimeEvents.dispatchedAt} is not null`,
          live: sql<boolean>`${runtimeEvents.expiresAt} > now()`,
        })
        .from(runtimeEvents)
        .where(
          and(
            eq(runtimeEvents.agentId, agentId),
            eq(runtimeEvents.kind, "trigger"),
            sql`${runtimeEvents.payload}->>'scheduleId' = ${scheduleId}`,
          ),
        )
        .orderBy(desc(runtimeEvents.version))
        .limit(1)) as { dispatched: boolean; live: boolean }[];
      const row = rows[0];
      if (row?.dispatched) return "settled";
      if (row?.live) return "pending";
      return "expired";
    },

    async deleteExpiredEvents(): Promise<PendingEventRow[]> {
      const result = (await db
        .delete(runtimeEvents)
        .where(
          and(
            isNull(runtimeEvents.dispatchedAt),
            lt(runtimeEvents.expiresAt, sql`now()` as unknown as Date),
          ),
        )
        .returning(pendingEventColumns)) as PendingEventRow[];
      return result;
    },

    async insertEvent(input, tx = db): Promise<void> {
      await tx
        .insert(runtimeEvents)
        .values({
          id: input.id,
          agentId: input.agentId,
          kind: input.kind,
          payload: input.payload as object,
          version: input.version,
          expiresAt: input.expiresAt,
        })
        .onConflictDoNothing();
    },
  };
}

export interface AgentRuntimeStateRow {
  id: string;
  runtimeProtocolVersion: string | null;
  runtimeCapabilities: unknown;
  runtimeLastHelloAt: Date | null;
  runtimeAgentVersion: string | null;
}

export interface AgentsRuntimeRepo {
  upsertHello(
    input: {
      agentId: string;
      protocolVersion: string;
      capabilities: unknown;
      agentRuntimeVersion: string;
    },
    tx?: Db | DbTx,
  ): Promise<{ previousCapabilities: unknown }>;
  get(agentId: string): Promise<AgentRuntimeStateRow | null>;
}

export function createAgentsRuntimeRepo(db: Db): AgentsRuntimeRepo {
  return {
    async upsertHello(input, tx): Promise<{ previousCapabilities: unknown }> {
      const run = async (tx: Db | DbTx) => {
        const locked = await tx
          .select({ capabilities: agentsTable.runtimeCapabilities })
          .from(agentsTable)
          .where(eq(agentsTable.id, input.agentId))
          .for("update");
        await tx
          .update(agentsTable)
          .set({
            runtimeProtocolVersion: input.protocolVersion,
            runtimeCapabilities: input.capabilities as object,
            runtimeLastHelloAt: new Date(),
            runtimeAgentVersion: input.agentRuntimeVersion,
          })
          .where(eq(agentsTable.id, input.agentId));
        return { previousCapabilities: locked[0]?.capabilities ?? null };
      };
      return tx ? run(tx) : db.transaction(run);
    },

    async get(agentId): Promise<AgentRuntimeStateRow | null> {
      const rows = (await db
        .select()
        .from(agentsTable)
        .where(eq(agentsTable.id, agentId))) as AgentRuntimeStateRow[];
      return rows[0] ?? null;
    },
  };
}
