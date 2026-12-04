import { randomUUID } from "node:crypto";
import { and, eq, isNotNull, isNull, sql, type Db, type DbTx } from "db";
import {
  controlAgentKitState,
  controlAgentL7Hosts,
  controlAgentSignals,
  controlAgents,
} from "db";
import { err, ok } from "../../core/result.js";
import { getLogger } from "../../core/logger.js";
import type {
  AgentActivityStamp,
  AgentSpecWrite,
  AgentSpecWriteResult,
  AgentsRepository,
} from "../agents/infrastructure/agents-repository.js";
import type { RunningAgentStateCache } from "../agents/infrastructure/agent-state-cache.js";
import type { KubeObject } from "../agents/infrastructure/k8s.js";
import {
  ACTIVE_SESSION_KEY,
  ANN_AGENT_KIND,
  ANN_IMAGE_UPDATE_FROM,
  ANN_IMAGE_UPDATE_REFUSED,
  ANN_KB_SHARE_ROOTS,
  ANN_KB_TEMPLATE,
  ANN_KIT_UPDATE_PENDING,
  ANN_KIT_UPDATE_SKIPPED,
  ANN_LIFETIME_MS,
  ANN_ROLL_REV,
  ANN_STARTER_KIT,
  ANN_STARTER_KIT_DEFAULT_MODEL,
  ANN_STARTER_KIT_ONBOARDED,
  ANN_STARTER_KIT_SEED,
  ANN_SWEEPABLE,
  DISABLED_BY_KEY,
  DISABLED_KEY,
  INVOCATIONS_ACTIVE_KEY,
  LAST_ACTIVITY_KEY,
  RECLAIMED_AT_KEY,
  STOP_REQUESTED_KEY,
} from "../agents/infrastructure/labels.js";
import { parseInfraAgent } from "../agents/infrastructure/agent-mappers.js";
import { createAgentWake } from "../agents/infrastructure/agent-wake.js";
import {
  PAUSE_SETTLE_POLL_MS,
  PAUSE_SETTLE_TIMEOUT_MS,
  pollUntilReady,
} from "../agents/infrastructure/poll-until-ready.js";
import {
  readAgentRows,
  readAgentWriteLocks,
  readOneAgent,
} from "./control-read.js";
import { resourceFromRows, rowsFromResource } from "./rows.js";
import { parseGoDurationNs } from "../../duration.js";

const STALE_ACTIVITY = new Date("1970-01-01T00:00:00Z");

type Spec = Record<string, unknown>;
type Annotations = Record<string, string | null>;

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

const timeOf = (value: string | undefined): Date | null => {
  if (value === undefined) return null;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

const splitRoots = (raw: string | null): string[] | null => {
  if (raw === null) return null;
  const roots = raw
    .split(",")
    .map((root) => root.trim())
    .filter((root) => root !== "");
  return roots.length > 0 ? roots : null;
};

const specOf = (patch: Spec): Spec => (patch.spec as Spec | undefined) ?? patch;

/**
 * UNIT_BOUNDARY_DESCRIPTION: the api-server's Agent repository over the control
 * rows, behind the `agentStore.authority` gate.
 *
 * It answers the interface the custom-resource implementation answers, and
 * every answer is the same Agent the rest of the api-server already reads, so
 * the service, its tRPC contracts and the UI are unchanged by which store is
 * authoritative.
 *
 * What replaces the resourceVersion guard is the pair of columns the schema
 * bumped for it. A definition write names the generation it was decided from and
 * lands only if nothing rendered moved in between; a signal write is one
 * statement whose own predicate is the fact it depends on — the stop request,
 * the invocation pin version, the activity token — so no read
 * decides a write that a concurrent write invalidated. The sleep settle compares
 * the stop token it wrote, the precheck restore compares the activity token it
 * overwrote, and the reclaim mark is the one column it may read but never write.
 *
 * Connection grants belong to the connections module, which already owns that
 * table: a spec that carries grant ids is a projection of it and is not written
 * here, so the table keeps one writer.
 */
export function createControlAgentsRepository(
  db: Db,
  cache: RunningAgentStateCache,
): AgentsRepository {
  const readLive = async (id: string): Promise<KubeObject | null> => {
    const row = await readOneAgent(db, id);
    return row === null ? null : resourceFromRows(row);
  };

  const agentOf = async (id: string): Promise<KubeObject | null> =>
    cache.get(id);

  const ownedRow = async (tx: Db | DbTx, id: string, owner?: string) => {
    const rows = await tx
      .select()
      .from(controlAgents)
      .where(eq(controlAgents.id, id))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    return owner !== undefined && row.ownerSub !== owner ? null : row;
  };

  const applyAnnotations = async (
    tx: Db | DbTx,
    id: string,
    annotations: Annotations,
    now: Date,
  ): Promise<void> => {
    const agents: Record<string, unknown> = {};
    const signals: Record<string, unknown> = {};
    const kit: Record<string, unknown> = {};
    let touchKit = false;

    const putKit = (column: string, value: unknown) => {
      kit[column] = value;
      touchKit = true;
    };

    for (const [key, raw] of Object.entries(annotations)) {
      const value = raw === null || raw === "" ? null : raw;
      switch (key) {
        case LAST_ACTIVITY_KEY:
          signals.lastActivityAt = timeOf(value ?? undefined);
          signals.lastActivityToken = value === null ? null : randomUUID();
          break;
        case ACTIVE_SESSION_KEY:
          signals.sessionPinned = value === "true";
          break;
        case INVOCATIONS_ACTIVE_KEY:
          signals.invocationPinned = value === "true";
          if (value !== "true")
            signals.invocationPinVersion = sql`${controlAgentSignals.invocationPinVersion} + 1`;
          break;
        case STOP_REQUESTED_KEY:
          signals.stopRequestedAt = timeOf(value ?? undefined);
          signals.stopRequestToken = value === null ? null : randomUUID();
          break;
        case DISABLED_KEY:
          signals.disabledAt = timeOf(value ?? undefined);
          break;
        case DISABLED_BY_KEY:
          signals.disabledBy = value;
          break;
        case ANN_ROLL_REV:
          signals.rollRev = value ?? "";
          break;
        case ANN_SWEEPABLE:
          agents.sweepable = value === "true";
          break;
        case ANN_LIFETIME_MS:
          agents.lifetimeMs = value === null ? null : Number(value);
          break;
        case ANN_AGENT_KIND:
          agents.kind = value;
          break;
        case ANN_KB_TEMPLATE:
          agents.kbTemplateId = value;
          break;
        case ANN_KB_SHARE_ROOTS:
          agents.kbShareRoots = splitRoots(value);
          break;
        case ANN_IMAGE_UPDATE_FROM:
          agents.imageUpdateFrom = value;
          break;
        case ANN_IMAGE_UPDATE_REFUSED:
          agents.imageUpdateRefused = value;
          break;
        case ANN_STARTER_KIT:
          putKit("starterKit", value);
          break;
        case ANN_STARTER_KIT_ONBOARDED:
          putKit("onboardedAt", timeOf(value ?? undefined));
          break;
        case ANN_STARTER_KIT_DEFAULT_MODEL:
          putKit("defaultModel", value);
          break;
        case ANN_KIT_UPDATE_SKIPPED:
          putKit("skippedCommit", value?.toLowerCase() ?? null);
          break;
        case ANN_STARTER_KIT_SEED: {
          const seed = value === null ? undefined : JSON.parse(value);
          putKit("seedUrl", seed?.url ?? null);
          putKit("seedBranch", seed?.branch ?? null);
          putKit("seedCommit", seed?.commit?.toLowerCase() ?? null);
          break;
        }
        case ANN_KIT_UPDATE_PENDING: {
          const pending = value === null ? undefined : JSON.parse(value);
          putKit("pendingCommit", pending?.targetCommit?.toLowerCase() ?? null);
          putKit("pendingStartedAt", timeOf(pending?.startedAt));
          putKit("pendingNudgedAt", timeOf(pending?.nudgedAt));
          break;
        }
        case RECLAIMED_AT_KEY:
          throw new Error(
            "the reclaim mark is the controller's column: the api-server never writes it",
          );
        default:
          throw new Error(`unknown Agent annotation ${key}`);
      }
    }

    if (Object.keys(agents).length > 0)
      await tx
        .update(controlAgents)
        .set({ ...agents, updatedAt: now })
        .where(eq(controlAgents.id, id));
    if (Object.keys(signals).length > 0)
      await tx
        .update(controlAgentSignals)
        .set({ ...signals, updatedAt: now })
        .where(eq(controlAgentSignals.agentId, id));
    if (touchKit)
      await tx
        .insert(controlAgentKitState)
        .values({ agentId: id, ...kit, updatedAt: now })
        .onConflictDoUpdate({
          target: controlAgentKitState.agentId,
          set: { ...kit, updatedAt: now },
        });
  };

  const applySpec = async (
    tx: Db | DbTx,
    id: string,
    patch: Spec,
    now: Date,
  ): Promise<void> => {
    const values: Record<string, unknown> = {};
    const limits = (
      patch.resources as { limits?: Record<string, string> } | undefined
    )?.limits;
    if (patch.image !== undefined) values.image = text(patch.image) ?? "";
    if (patch.name !== undefined) values.name = text(patch.name) ?? "";
    if (patch.description !== undefined)
      values.description = text(patch.description) ?? null;
    if (patch.avatar !== undefined) values.avatar = text(patch.avatar) ?? null;
    if (patch.whispersOff !== undefined)
      values.whispersOff = patch.whispersOff === true;
    if (patch.harness !== undefined)
      values.harness = text(patch.harness) ?? null;
    if (patch.secretRef !== undefined)
      values.secretRef = text(patch.secretRef) ?? null;
    if (patch.imagePullSecretRef !== undefined)
      values.imagePullSecretRef = text(patch.imagePullSecretRef) ?? null;
    if (patch.telemetryAttributionId !== undefined)
      values.telemetryAttributionId =
        text(patch.telemetryAttributionId) ?? null;
    if (patch.requireConnectionAddress !== undefined)
      values.requireConnectionAddress = patch.requireConnectionAddress === true;
    if (patch.webSearchControl !== undefined)
      values.webSearchControl = patch.webSearchControl === true;
    if (patch.nestedVirtualization !== undefined)
      values.nestedVirtualization = patch.nestedVirtualization === true;
    if (patch.storageSize !== undefined)
      values.diskSize = text(patch.storageSize) ?? null;
    if (patch.hibernationTimeout !== undefined) {
      const raw =
        patch.hibernationTimeout === null
          ? null
          : typeof patch.hibernationTimeout === "string"
            ? patch.hibernationTimeout
            : ((patch.hibernationTimeout as { duration?: string }).duration ??
              null);
      const parsed = raw === null || raw === "" ? null : parseGoDurationNs(raw);
      if (raw !== null && raw !== "" && parsed === null)
        throw new Error(`hibernationTimeout ${raw} is not a duration`);
      values.hibernationTimeoutNs = parsed === null ? null : Number(parsed);
    }
    if (limits?.cpu !== undefined) values.cpuLimit = limits.cpu;
    if (limits?.memory !== undefined) values.memoryLimit = limits.memory;

    if (Object.keys(values).length > 0)
      await tx
        .update(controlAgents)
        .set({ ...values, updatedAt: now })
        .where(eq(controlAgents.id, id));

    if (Array.isArray(patch.l7Hosts)) {
      await tx
        .delete(controlAgentL7Hosts)
        .where(eq(controlAgentL7Hosts.agentId, id));
      const hosts = [...new Set(patch.l7Hosts as string[])];
      if (hosts.length > 0)
        await tx
          .insert(controlAgentL7Hosts)
          .values(hosts.map((host) => ({ agentId: id, host })));
    }
  };

  const stop = async (
    id: string,
    opts: {
      disabled?: boolean;
      disabledBy?: string | null;
      idle?: boolean;
      stamp?: string;
      unlessDisabled?: boolean;
    } = {},
  ): Promise<{
    agent: ReturnType<typeof parseInfraAgent>;
    stamp: string;
  } | null> => {
    const now = opts.stamp === undefined ? new Date() : new Date(opts.stamp);
    const token = randomUUID();
    const values: Record<string, unknown> = {
      stopRequestedAt: now,
      stopRequestToken: token,
      sessionPinned: false,
      invocationPinned: false,
      invocationPinVersion: sql`${controlAgentSignals.invocationPinVersion} + 1`,
      updatedAt: now,
      ...(opts.disabled === true && {
        disabledAt: now,
        disabledBy: opts.disabledBy ?? null,
      }),
      ...(opts.idle === true && {
        lastActivityAt: STALE_ACTIVITY,
        lastActivityToken: null,
      }),
    };
    const updated = await db
      .update(controlAgentSignals)
      .set(values)
      .where(
        opts.unlessDisabled === true
          ? and(
              eq(controlAgentSignals.agentId, id),
              isNull(controlAgentSignals.disabledAt),
            )
          : eq(controlAgentSignals.agentId, id),
      )
      .returning({ agentId: controlAgentSignals.agentId });
    if (updated.length === 0) return null;
    const live = await readLive(id);
    if (!live) return null;
    return { agent: parseInfraAgent(live), stamp: token };
  };

  const wake = createAgentWake({
    readCached: (id) => cache.get(id),
    readLive,
    isReady: (id) => repo.isReady(id),
    bumpLastActivity: (id) => bumpLastActivity(id),
    whenChanged: (id) => cache.whenChanged(id),
  });

  async function bumpLastActivity(id: string): Promise<void> {
    await db
      .update(controlAgentSignals)
      .set({
        lastActivityAt: new Date(),
        lastActivityToken: randomUUID(),
        updatedAt: new Date(),
      })
      .where(eq(controlAgentSignals.agentId, id));
  }

  const repo: AgentsRepository = {
    async list(owner?) {
      const objs = await cache.list(owner);
      return objs.map((obj) => parseInfraAgent(obj));
    },

    async get(id, owner?) {
      const live = await agentOf(id);
      if (!live) return null;
      const agent = parseInfraAgent(live);
      return owner !== undefined && agent.owner !== owner ? null : agent;
    },

    peekCached(id) {
      const live = cache.peekCached(id);
      return live ? parseInfraAgent(live) : null;
    },

    async create(spec, owner, name, templateId?, annotations?) {
      const id = name;
      const now = new Date();
      const mapped = rowsFromResource(
        {
          metadata: {
            name: id,
            uid: randomUUID(),
            generation: 1,
            creationTimestamp: now.toISOString(),
            labels: {
              "agent-platform.ai/owner": owner,
              ...(templateId !== undefined && {
                "agent-platform.ai/template": templateId,
              }),
            },
            annotations: {
              [LAST_ACTIVITY_KEY]: now.toISOString(),
              ...(annotations ?? {}),
            },
          },
          spec,
        } as KubeObject,
        { cpuLimit: "1", memoryLimit: "2Gi" },
        now.toISOString(),
      );
      if (mapped.refusal !== undefined || mapped.rows === undefined)
        throw new Error(`the Agent cannot become a row: ${mapped.refusal}`);

      const { agent, signals, kit, hosts } = mapped.rows;
      await db.transaction(async (tx) => {
        await tx.insert(controlAgents).values(agent);
        await tx.insert(controlAgentSignals).values(signals);
        if (kit !== null) await tx.insert(controlAgentKitState).values(kit);
        if (hosts.length > 0)
          await tx
            .insert(controlAgentL7Hosts)
            .values(hosts.map((host) => ({ agentId: id, host })));
      });
      await cache.awaitObserved(id, String(agent.generation));
      const created = await agentOf(id);
      if (!created) throw new Error("the Agent was written but cannot be read");
      return parseInfraAgent(created);
    },

    async updateSpec(id, owner, patch) {
      const now = new Date();
      const written = await db.transaction(async (tx) => {
        const row = await ownedRow(tx, id, owner);
        if (!row) return null;
        await applySpec(tx, id, specOf(patch), now);
        await applyAnnotations(
          tx,
          id,
          (patch.annotations as Annotations | undefined) ?? {},
          now,
        );
        const read = await readAgentRows(tx, [id]);
        return read[0] ? parseInfraAgent(resourceFromRows(read[0])) : null;
      });
      if (written !== null)
        await cache.awaitObserved(id, written.resourceVersion ?? "");
      return written;
    },

    async patchSpec(id, patch) {
      await db.transaction(async (tx) => {
        await applySpec(tx, id, specOf(patch), new Date());
      });
    },

    async getLive(id, owner) {
      const live = await readLive(id);
      if (!live) return null;
      const agent = parseInfraAgent(live);
      return owner !== undefined && agent.owner !== owner ? null : agent;
    },

    async writeAgentSpec(id, owner, patch: AgentSpecWrite) {
      const expected = Number(patch.resourceVersion);
      if (!Number.isFinite(expected)) return { ok: false, reason: "conflict" };
      const now = new Date();
      return db.transaction(async (tx): Promise<AgentSpecWriteResult> => {
        // UNIT_BOUNDARY_DESCRIPTION: the definition row is taken for no-key update, not for update. The controller's status write inserts rows whose foreign keys take a KEY SHARE lock on this row, and a plain FOR UPDATE waits for that lock while the controller waits for the signals row this transaction takes next — a deadlock the api-server side loses. NO KEY UPDATE is compatible with KEY SHARE and still serializes every definition writer.
        const rows = await tx
          .select()
          .from(controlAgents)
          .where(eq(controlAgents.id, id))
          .for("no key update")
          .limit(1);
        const row = rows[0];
        if (!row) return { ok: false, reason: "not-found" };
        if (owner !== undefined && row.ownerSub !== owner)
          return { ok: false, reason: "not-found" };
        if (row.generation !== expected)
          return { ok: false, reason: "conflict" };
        const locks = await readAgentWriteLocks(tx, id);
        if (
          locks !== null &&
          ((patch.signalVersion !== undefined &&
            locks.signalVersion !== patch.signalVersion) ||
            (patch.statusVersion !== undefined &&
              locks.statusVersion !== patch.statusVersion))
        )
          return { ok: false, reason: "conflict" };
        if (patch.spec !== undefined) await applySpec(tx, id, patch.spec, now);
        await applyAnnotations(tx, id, patch.annotations, now);
        const read = await readAgentRows(tx, [id]);
        return read[0] === undefined
          ? { ok: false, reason: "not-found" }
          : { ok: true, value: parseInfraAgent(resourceFromRows(read[0])) };
      });
    },

    async delete(id, owner?) {
      // UNIT_BOUNDARY_DESCRIPTION: the delete takes the same two locks in the same order as every other writer before it starts the cascade: the definition for no-key update, then the signals row for update. Without them the cascade's condition trigger and the controller's status transaction can each hold what the other waits for, and the deadlock is the api-server's to lose.
      return db.transaction(async (tx) => {
        const exists = await tx
          .select({ id: controlAgents.id })
          .from(controlAgents)
          .where(
            owner === undefined
              ? eq(controlAgents.id, id)
              : and(
                  eq(controlAgents.id, id),
                  eq(controlAgents.ownerSub, owner),
                ),
          )
          .for("no key update")
          .limit(1);
        if (exists.length === 0) return false;
        await tx
          .select({ agentId: controlAgentSignals.agentId })
          .from(controlAgentSignals)
          .where(eq(controlAgentSignals.agentId, id))
          .for("update")
          .limit(1);
        const deleted = await tx
          .delete(controlAgents)
          .where(eq(controlAgents.id, id))
          .returning({ id: controlAgents.id });
        return deleted.length > 0;
      });
    },

    async restart(id, owner?) {
      const row = await ownedRow(db, id, owner);
      if (!row) return false;
      await db
        .update(controlAgentSignals)
        .set({ rollRev: new Date().toISOString(), updatedAt: new Date() })
        .where(eq(controlAgentSignals.agentId, id));
      return true;
    },

    async wake(id) {
      const now = new Date();
      const woke = await db
        .update(controlAgentSignals)
        .set({
          lastActivityAt: now,
          lastActivityToken: randomUUID(),
          stopRequestedAt: null,
          stopRequestToken: null,
          updatedAt: now,
        })
        .where(
          and(
            eq(controlAgentSignals.agentId, id),
            isNull(controlAgentSignals.disabledAt),
          ),
        )
        .returning({ agentId: controlAgentSignals.agentId });
      if (woke.length === 0) {
        const existing = await agentOf(id);
        return existing
          ? err({ type: "AgentDisabled" as const })
          : err({ type: "AgentNotFound" as const });
      }
      const live = await readLive(id);
      return live
        ? ok(parseInfraAgent(live))
        : err({ type: "AgentNotFound" as const });
    },

    async setDisabled(id, disabled, by = null) {
      if (disabled)
        return (
          (await stop(id, { disabled: true, disabledBy: by, idle: true }))
            ?.agent ?? null
        );
      const now = new Date();
      const enabled = await db
        .update(controlAgentSignals)
        .set({
          disabledAt: null,
          disabledBy: null,
          stopRequestedAt: null,
          stopRequestToken: null,
          lastActivityAt: STALE_ACTIVITY,
          lastActivityToken: null,
          updatedAt: now,
        })
        .where(eq(controlAgentSignals.agentId, id))
        .returning({ agentId: controlAgentSignals.agentId });
      if (enabled.length === 0) return null;
      const live = await readLive(id);
      return live ? parseInfraAgent(live) : null;
    },

    async requestStop(id) {
      return (await stop(id))?.agent ?? null;
    },

    async requestSleep(id) {
      const stopped = await stop(id, { idle: true, unlessDisabled: true });
      if (stopped === null) {
        const current = await readLive(id);
        return current === null ? null : parseInfraAgent(current);
      }
      const { agent: infra, stamp: sleepToken } = stopped;
      void (async () => {
        const settled = await pollUntilReady(
          async () => (await repo.get(id))?.hibernated ?? true,
          {
            initialMs: PAUSE_SETTLE_POLL_MS,
            maxMs: PAUSE_SETTLE_POLL_MS,
            timeoutMs: PAUSE_SETTLE_TIMEOUT_MS,
            wakeOn: () => cache.whenChanged(id),
          },
        );
        if (!settled) {
          getLogger().warn(
            { agentId: id },
            "agent.sleep.settle-timeout — leaving the stop token in place",
          );
          return;
        }
        const cleared = await db
          .update(controlAgentSignals)
          .set({
            stopRequestedAt: null,
            stopRequestToken: null,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(controlAgentSignals.agentId, id),
              eq(controlAgentSignals.stopRequestToken, sleepToken),
            ),
          )
          .returning({ agentId: controlAgentSignals.agentId });
        if (cleared.length === 0) {
          getLogger().info(
            { agentId: id },
            "agent.sleep.superseded — leaving the newer stop token in place",
          );
          return;
        }
        getLogger().info({ agentId: id }, "agent.sleep.settled");
      })().catch((cause) => {
        getLogger().warn(
          { agentId: id, error: (cause as Error).message },
          "agent.sleep.settle-failed — leaving the stop token in place",
        );
      });
      return infra;
    },

    async isOwnedBy(id, owner) {
      const live = await agentOf(id);
      return live !== null && parseInfraAgent(live).owner === owner;
    },

    async getOwner(id) {
      const live = await agentOf(id);
      return live ? (parseInfraAgent(live).owner ?? null) : null;
    },

    async resolveIdentity(id) {
      const live = await agentOf(id);
      if (!live) return null;
      const agent = parseInfraAgent(live);
      if (!agent.owner) return null;
      const environmentOf = agent.spec.environmentOf;
      return environmentOf !== undefined && environmentOf !== ""
        ? { owner: agent.owner, agentId: id, environmentOf }
        : { owner: agent.owner, agentId: id };
    },

    async patchAnnotation(id, key, value) {
      await db.transaction(async (tx) => {
        await applyAnnotations(tx, id, { [key]: value }, new Date());
      });
    },

    async patchAnnotations(id, annotations) {
      await db.transaction(async (tx) => {
        await applyAnnotations(tx, id, annotations, new Date());
      });
    },

    async nudgeKitUpdate(id, expectedCommit, at) {
      const nudgedAt = new Date(at);
      if (Number.isNaN(nudgedAt.getTime())) return false;
      const nudged = await db
        .update(controlAgentKitState)
        .set({ pendingNudgedAt: nudgedAt, updatedAt: nudgedAt })
        .where(
          and(
            eq(controlAgentKitState.agentId, id),
            eq(
              controlAgentKitState.pendingCommit,
              expectedCommit.toLowerCase(),
            ),
            isNull(controlAgentKitState.pendingNudgedAt),
            isNotNull(controlAgentKitState.pendingStartedAt),
          ),
        )
        .returning({ agentId: controlAgentKitState.agentId });
      return nudged.length > 0;
    },

    async swapStarterKit(id, expected, next) {
      const now = new Date();
      const swapped =
        expected === null
          ? await db
              .insert(controlAgentKitState)
              .values({ agentId: id, starterKit: next, updatedAt: now })
              .onConflictDoUpdate({
                target: controlAgentKitState.agentId,
                set: { starterKit: next, updatedAt: now },
                setWhere: isNull(controlAgentKitState.starterKit),
              })
              .returning({ agentId: controlAgentKitState.agentId })
          : await db
              .update(controlAgentKitState)
              .set({ starterKit: next, updatedAt: now })
              .where(
                and(
                  eq(controlAgentKitState.agentId, id),
                  eq(controlAgentKitState.starterKit, expected),
                ),
              )
              .returning({ agentId: controlAgentKitState.agentId });
      return swapped.length > 0;
    },

    async setInvocationPin(id) {
      const pinned = await db
        .update(controlAgentSignals)
        .set({
          invocationPinned: true,
          invocationPinVersion: sql`${controlAgentSignals.invocationPinVersion} + 1`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(controlAgentSignals.agentId, id),
            sql`${controlAgentSignals.stopRequestedAt} IS NULL`,
          ),
        )
        .returning({
          version: controlAgentSignals.invocationPinVersion,
        });
      return pinned.length > 0;
    },

    async readInvocationPin(id) {
      const rows = await db
        .select({
          pinned: controlAgentSignals.invocationPinned,
          version: controlAgentSignals.invocationPinVersion,
        })
        .from(controlAgentSignals)
        .where(eq(controlAgentSignals.agentId, id))
        .limit(1);
      const row = rows[0];
      return row?.pinned === true ? String(row.version) : null;
    },

    async releaseInvocationPin(id, version) {
      await db
        .update(controlAgentSignals)
        .set({
          invocationPinned: false,
          lastActivityAt: new Date(),
          lastActivityToken: randomUUID(),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(controlAgentSignals.agentId, id),
            eq(controlAgentSignals.invocationPinVersion, Number(version)),
          ),
        );
    },

    async listAgentIdsWithAnnotation(key, value) {
      if (key === ACTIVE_SESSION_KEY && value === "true")
        return (
          await db
            .select({ id: controlAgentSignals.agentId })
            .from(controlAgentSignals)
            .where(eq(controlAgentSignals.sessionPinned, true))
        ).map((row) => row.id);
      if (key === INVOCATIONS_ACTIVE_KEY && value === "true")
        return (
          await db
            .select({ id: controlAgentSignals.agentId })
            .from(controlAgentSignals)
            .where(eq(controlAgentSignals.invocationPinned, true))
        ).map((row) => row.id);
      if (key === ANN_ROLL_REV)
        return (
          await db
            .select({ id: controlAgents.id })
            .from(controlAgents)
            .innerJoin(
              controlAgentSignals,
              eq(controlAgentSignals.agentId, controlAgents.id),
            )
            .where(eq(controlAgentSignals.rollRev, value))
        ).map((row) => row.id);
      throw new Error(`the store cannot list Agents by annotation ${key}`);
    },

    async wakeIfHibernated(id) {
      const now = new Date();
      const token = randomUUID();
      const previous = await db.transaction(async (tx) => {
        const rows = await tx
          .select({
            lastActivityAt: controlAgentSignals.lastActivityAt,
            lastActivityToken: controlAgentSignals.lastActivityToken,
          })
          .from(controlAgentSignals)
          .where(eq(controlAgentSignals.agentId, id))
          .for("update")
          .limit(1);
        const row = rows[0];
        if (!row) return null;
        const updated = await tx
          .update(controlAgentSignals)
          .set({
            lastActivityAt: now,
            lastActivityToken: token,
            stopRequestedAt: null,
            stopRequestToken: null,
            updatedAt: now,
          })
          .where(
            and(
              eq(controlAgentSignals.agentId, id),
              isNull(controlAgentSignals.disabledAt),
            ),
          )
          .returning({ agentId: controlAgentSignals.agentId });
        if (updated.length === 0) return null;
        return row;
      });
      if (previous === null) return null;
      const stamp: AgentActivityStamp = {
        previous: previous.lastActivityToken,
        previousAt: previous.lastActivityAt?.toISOString() ?? null,
        written: token,
      };
      return stamp;
    },

    async wakeUnlessStopped(id) {
      const woke = await db
        .update(controlAgentSignals)
        .set({
          lastActivityAt: new Date(),
          lastActivityToken: randomUUID(),
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(controlAgentSignals.agentId, id),
            sql`${controlAgentSignals.stopRequestedAt} IS NULL`,
          ),
        )
        .returning({ agentId: controlAgentSignals.agentId });
      return woke.length > 0;
    },

    async restoreActivityIfUnchanged(id, stamp) {
      const previousAt =
        stamp.previousAt === undefined || stamp.previousAt === null
          ? STALE_ACTIVITY
          : new Date(stamp.previousAt);
      await db
        .update(controlAgentSignals)
        .set({
          lastActivityAt: previousAt,
          lastActivityToken: stamp.previous,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(controlAgentSignals.agentId, id),
            sql`${controlAgentSignals.lastActivityToken} IS NOT DISTINCT FROM ${stamp.written}`,
          ),
        );
    },

    async isReady(id) {
      const live = await agentOf(id);
      return live !== null && parseInfraAgent(live).ready;
    },

    ensureReady: wake.ensureReady,
  };

  return repo;
}
