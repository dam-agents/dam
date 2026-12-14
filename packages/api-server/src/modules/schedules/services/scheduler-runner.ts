import { TRPCError } from "@trpc/server";
import { match } from "ts-pattern";
import { nextUtcMidnight, OnceResult } from "api-server-api";
import type {
  EventOutcome,
  EventStage,
  PrecheckVerdict,
  Schedule,
  ScheduleSpecOnce,
} from "api-server-api";
import type {
  SchedulesRepository,
  ScheduleStatusWrite,
} from "../infrastructure/schedules-repository.js";
import type { ScheduleQueue } from "../infrastructure/schedule-queue.js";
import { nextFireAt, triggerExpiry } from "../domain/recurrences.js";
import { onceFireAction, onceFireAt } from "../domain/once.js";
import {
  isFailureResult,
  statusForVerdict,
} from "../domain/status-transitions.js";
import type { AgentActivityStamp } from "../../agents/index.js";
import type {
  EventLifecycleTransition,
  RuntimeMutator,
} from "../../runtime-delivery/index.js";
import type { TriggerDeliveryReader } from "../domain/trigger-delivery.js";
import { triggerEventId } from "../domain/trigger-event.js";
import type { TtlStore } from "../../../core/ttl-store.js";
import type { SpendHoldGate, SpendHoldReason } from "../../spend/index.js";
import {
  isNoDefaultModelError,
  NoDefaultModelError,
  type FirePair,
  type RunBoundary,
  type SessionChoicesValidator,
} from "../../harness-config/index.js";
import { emit, EventType } from "../../../events.js";
import { annotateSpan } from "../../../core/background-span.js";

const TRIGGER_TTL_SECONDS = 3600;
/* UNIT_BOUNDARY_DESCRIPTION: Run Now waits for an asleep Agent moved to a new image to wake onto it, as a fire does, but only this long, since a person is waiting on the button; a wake slower than that goes on, and Run Now says the Agent is still setting up. */
const RUN_NOW_WAKE_CAP_MS = 100_000;

export type ActivityStamp = AgentActivityStamp;

export type RunNowResult =
  | "started"
  | "onboarding-pending"
  | "agent-disabled"
  | "spend-limit"
  | "spend-ceiling"
  | "no-default-model"
  | "default-pending";

export interface SchedulerRunner {
  buildFireHandler(): (
    scheduleId: string,
    fireAt: Date,
    lastAttempt?: boolean,
  ) => Promise<void>;
  sync(scheduleId: string): Promise<void>;
  cancel(scheduleId: string): Promise<void>;
  resetSession(scheduleId: string): Promise<void>;
  runNow(scheduleId: string): Promise<RunNowResult>;
  restoreAll(): Promise<void>;
  recordDelivery(
    scheduleId: string,
    transition: EventLifecycleTransition,
  ): Promise<void>;
  recordOnceFailure(scheduleId: string, reason: string): Promise<void>;
  reportFire(input: {
    scheduleId: string;
    eventId: string;
    ranPrecheck: string | null;
    outcome: EventOutcome;
    stage?: EventStage;
    detail?: string;
  }): Promise<void>;
}

export interface SchedulerRunnerDeps {
  firePair?: FirePair;
  /* UNIT_BOUNDARY_DESCRIPTION: a fire is a run, so its payload carries the settings the one rule derives against the pair it resolved, native subagent keys included, when the schedule holds none of its own. */
  boundary?: RunBoundary;
  validateSessionChoices?: SessionChoicesValidator;
  repo: SchedulesRepository;
  queue: ScheduleQueue;
  runtimeMutator: RuntimeMutator;
  wakeAgent: (agentId: string) => Promise<ActivityStamp | null>;
  ensureDefault: (agentId: string) => Promise<ActivityStamp | null>;
  runNowWakeCapMs?: number;
  scheduleModelFor: (
    agentId: string,
    model: string,
  ) => Promise<string | undefined>;
  restoreActivity?: (agentId: string, stamp: ActivityStamp) => Promise<void>;
  activityStamps?: TtlStore<ActivityStamp>;
  onboardingPending?: (agentId: string) => Promise<boolean>;
  spendHold?: SpendHoldGate;
  agentDisabled: (agentId: string) => Promise<boolean>;
  log?: (msg: string) => void;
  now?: () => Date;
  triggerDelivery: TriggerDeliveryReader;
}

const SPEND_HOLD = {
  limit: {
    holdReason: "spend_limit",
    result: "held: spend limit reached for today",
    runNow: "spend-limit",
  },
  ceiling: {
    holdReason: "spend_ceiling",
    result: "held: spend ceiling reached for today",
    runNow: "spend-ceiling",
  },
} as const satisfies Record<
  SpendHoldReason,
  { holdReason: string; result: string; runNow: RunNowResult }
>;

const VERDICT: Record<EventOutcome, PrecheckVerdict> = {
  ok: "allowed",
  declined: "declined",
  failed: "precheck-failed",
};

/* UNIT_BOUNDARY_DESCRIPTION: a refusal that a retry cannot change ends the fire early; a model still being granted to the Agent is not one of those, so the attempt is retried until it lands. */
function noModelForGood(err: unknown): boolean {
  return isNoDefaultModelError(err) && !err.pending;
}

export function createSchedulerRunner(
  deps: SchedulerRunnerDeps,
): SchedulerRunner {
  const log = deps.log ?? ((m) => process.stderr.write(`[schedules] ${m}\n`));
  const now = deps.now ?? (() => new Date());

  const upcoming = (sched: Schedule): Date | null =>
    match(sched.spec)
      .with({ type: "once" }, (spec) => onceFireAt(spec, sched.status, now()))
      .with({ type: "cron" }, { type: "rrule" }, (spec) =>
        nextFireAt(spec, now()),
      )
      .exhaustive();

  const emitChanged = async (
    agentId: string,
    scheduleId: string,
  ): Promise<void> => {
    try {
      const ownerSub = await deps.repo.getOwnerById(scheduleId);
      if (ownerSub)
        emit({
          type: EventType.ScheduleUpdated,
          scheduleId,
          agentId,
          ownerSub,
        });
    } catch (err) {
      log(`schedule ${scheduleId} emit failed: ${(err as Error).message}`);
    }
  };

  async function restoreOnce(
    sched: Schedule,
    spec: ScheduleSpecOnce,
  ): Promise<void> {
    if (sched.status?.lastResult === OnceResult.Delivering) {
      await recordDeliveredOnce(sched);
      return;
    }
    if (sched.status?.lastRun) return;
    const at = onceFireAt(spec, sched.status, now());
    if (at) {
      const waiting = sched.status?.nextRun
        ? new Date(sched.status.nextRun)
        : null;
      const next = waiting && waiting > at ? waiting : at;
      await deps.repo.writeStatus(sched.id, { nextRun: next });
      await deps.queue.ensure(sched.id, next, now());
      return;
    }
    log(`restore: one-time schedule ${sched.id} never fired in its window`);
    await deps.repo.writeStatus(sched.id, missedStatus());
    await emitChanged(sched.agentId, sched.id);
  }

  const missedStatus = () => ({
    lastFiredAt: now(),
    lastFiredResult: OnceResult.Missed,
    nextRun: null,
  });

  async function recordDeliveredOnce(sched: Schedule): Promise<void> {
    try {
      const firedAt = sched.status?.lastRun
        ? new Date(sched.status.lastRun)
        : null;
      if (firedAt === null) return;
      const delivery = await deps.triggerDelivery(
        triggerEventId(sched.id, firedAt),
      );
      const transition = match(delivery)
        .with("dispatched", () => "settled" as const)
        .with("not-dispatched", () => null)
        .exhaustive();
      if (transition === null) return;
      log(
        `restore: one-time schedule ${sched.id} was left delivering; its event dispatched`,
      );
      await recordDelivery(sched.id, transition);
    } catch (err) {
      log(
        `restore: one-time schedule ${sched.id} delivery record failed: ${(err as Error).message}`,
      );
    }
  }

  async function recordDelivery(
    scheduleId: string,
    transition: EventLifecycleTransition,
  ): Promise<void> {
    const sched = await deps.repo.getById(scheduleId);
    if (sched?.spec.type !== "once") return;
    const outcome = match(transition)
      .with("settled", () => OnceResult.Success)
      .with("expired", () => OnceResult.Missed)
      .exhaustive();
    const changed = await deps.repo.replaceResult(
      scheduleId,
      OnceResult.Delivering,
      outcome,
    );
    if (!changed) {
      log(
        `delivery: one-time schedule ${scheduleId} is at ${sched.status?.lastResult ?? "no result"}, not ${OnceResult.Delivering}; ${outcome} dropped`,
      );
      return;
    }
    await emitChanged(sched.agentId, scheduleId);
    await emitFired(
      sched,
      outcome === OnceResult.Success ? "success" : "failure",
    );
  }

  /**
   * UNIT_BOUNDARY_DESCRIPTION: which harness a fire ran on, keyed by schedule
   * and remembered across the fire: a one-time fire's outcome is emitted when
   * its event settles, minutes later and from a row read afresh, so it cannot
   * ride the object the fire built. Bounded to the newest 1 000 fires of this
   * process; past that the outcome falls back to the agent's own harness, and a
   * column on the schedule would be the upgrade if that ever matters.
   */
  const firedHarness = new Map<string, string>();
  const FIRED_HARNESS_CAP = 1_000;
  const earlyWake = new WeakMap<Schedule, ActivityStamp>();

  function rememberFiredHarness(scheduleId: string, harness: string): void {
    firedHarness.delete(scheduleId);
    firedHarness.set(scheduleId, harness);
    if (firedHarness.size <= FIRED_HARNESS_CAP) return;
    const oldest = firedHarness.keys().next();
    if (!oldest.done) firedHarness.delete(oldest.value);
  }

  async function withinCap<T>(
    work: Promise<T>,
    capMs: number,
    agentId: string,
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cap = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        log(
          `run-now: agent ${agentId} is still waking after ${capMs} ms; the wake goes on`,
        );
        work.catch((err: unknown) =>
          log(
            `run-now: agent ${agentId} wake after the cap failed: ${err instanceof Error ? err.message : String(err)}`,
          ),
        );
        reject(new NoDefaultModelError({ pending: true }));
      }, capMs);
    });
    try {
      return await Promise.race([work, cap]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function triggerPayload(
    sched: Schedule,
    fireAt: Date,
    opts: { wakeFirst: boolean; wakeCapMs?: number },
  ): Promise<Record<string, unknown>> {
    const payload: Record<string, unknown> = {
      scheduleId: sched.id,
      task: sched.spec.task ?? "",
      fireAt: fireAt.toISOString(),
    };
    if (sched.spec.sessionMode) payload.sessionMode = sched.spec.sessionMode;
    if (sched.spec.precheck) payload.precheck = sched.spec.precheck;
    if (sched.spec.sessionTitle) payload.sessionTitle = sched.spec.sessionTitle;
    const continues =
      sched.spec.type === "once" && sched.spec.origin?.mode === "continue";
    if (!continues && opts.wakeFirst) {
      const woken = deps.ensureDefault(sched.agentId);
      const stamp =
        opts.wakeCapMs === undefined
          ? await woken
          : await withinCap(woken, opts.wakeCapMs, sched.agentId);
      if (stamp) earlyWake.set(sched, stamp);
    }
    const model = sched.spec.model
      ? await deps.scheduleModelFor(sched.agentId, sched.spec.model)
      : sched.spec.model;
    if (model) payload.model = model;
    const pair = continues
      ? undefined
      : await deps.firePair?.(sched.agentId, "scheduled", {
          ...(sched.spec.harness && { harness: sched.spec.harness }),
          ...(model && { model }),
        });
    if (pair === null)
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message:
          "no model provider granted to this agent can run its harness; grant one to run this schedule",
      });
    /* UNIT_BOUNDARY_DESCRIPTION: both slots reach the run, as a chat start sends them, the native subagent keys derived against the pair the fire runs on rather than against a default it may not; a schedule holding none follows its default, whose settings are derived here too. */
    const slotsSettings =
      sched.spec.settings || sched.subagentSettings
        ? { ...sched.spec.settings, ...sched.subagentSettings }
        : undefined;
    const heldSettings = slotsSettings ?? pair?.settings;
    const settings =
      heldSettings && pair && deps.boundary
        ? await deps.boundary.settings(sched.agentId, pair, heldSettings)
        : heldSettings;
    const namesOwnChoices = Boolean(
      sched.spec.harness ||
      sched.spec.model ||
      (sched.spec.settings && Object.keys(sched.spec.settings).length > 0) ||
      sched.subagentSettings,
    );
    const choices = {
      ...(sched.spec.harness && { harness: sched.spec.harness }),
      ...(!pair && model && { model }),
      ...(settings && { settings }),
    };
    /* UNIT_BOUNDARY_DESCRIPTION: checked at save for what the person typed, and at a fire for what the run takes: the pair a fire resolved decides its own model, so a saved one its provider no longer serves is never a refusal. */
    if (!continues && Object.keys(choices).length > 0) {
      const refusal = await deps.validateSessionChoices?.(
        sched.agentId,
        choices,
        pair ?? undefined,
        { firing: true },
      );
      if (refusal)
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: refusal });
    }
    if (pair) {
      rememberFiredHarness(sched.id, pair.harness);
      payload.harness = pair.harness;
      if (pair.provider !== null) payload.provider = pair.provider;
      if (pair.model !== null) payload.model = pair.model;
      else delete payload.model;
    }
    if (settings) payload.settings = settings;
    /* UNIT_BOUNDARY_DESCRIPTION: a schedule that names no choices of its own follows its default, and says so even though its payload carries the settings settled from that default. */
    if (pair && !namesOwnChoices) payload.onDefault = true;
    if (sched.status?.lastRun) payload.lastRunAt = sched.status.lastRun;
    if (sched.spec.type === "once") {
      payload.once = true;
      if (sched.spec.origin)
        payload.origin = { ...sched.spec.origin, name: sched.name };
    }
    return payload;
  }

  async function spendHeld(
    sched: Schedule,
    payload: Record<string, unknown>,
    fire: "scheduled" | "run-now",
  ): Promise<(typeof SPEND_HOLD)[SpendHoldReason] | null> {
    if (!deps.spendHold) return null;
    const reason = await deps.spendHold({
      agentId: sched.agentId,
      ...(typeof payload.provider === "string" && {
        connectionId: payload.provider,
      }),
      ...(fire === "scheduled" && { tellOwner: { kind: "schedule" } }),
    });
    return reason ? SPEND_HOLD[reason] : null;
  }

  async function emitFired(
    sched: Schedule,
    outcome: "success" | "failure",
  ): Promise<void> {
    try {
      const ownerSub = await deps.repo.getOwnerById(sched.id);
      const harness = firedHarness.get(sched.id);
      if (ownerSub) {
        emit({
          type: EventType.ScheduleFired,
          scheduleId: sched.id,
          agentId: sched.agentId,
          ownerSub,
          mode: sched.spec.sessionMode ?? "fresh",
          outcome,
          ...(harness !== undefined && { harness }),
        });
      }
    } catch (err) {
      log(`fire: schedule ${sched.id} emit failed: ${(err as Error).message}`);
    }
  }

  async function commitTrigger(
    sched: Schedule,
    trigger: { id: string; firedAt: Date },
    payload: Record<string, unknown>,
    expiresAt: Date,
  ): Promise<void> {
    const event = {
      id: trigger.id,
      kind: "trigger" as const,
      payload,
      expiresAt,
    };
    if (sched.spec.type !== "once") {
      await deps.runtimeMutator.bump(sched.agentId, [event]);
      return;
    }
    await deps.repo.transaction(async (tx) => {
      await deps.repo.writeStatus(
        sched.id,
        {
          lastFiredAt: trigger.firedAt,
          lastFiredResult: OnceResult.Delivering,
          nextRun: null,
        },
        tx,
      );
      await deps.runtimeMutator.bump(sched.agentId, [event], tx);
    });
  }

  async function pokeAgent(sched: Schedule, eventId: string): Promise<void> {
    await deps.runtimeMutator.enqueueAfterCommit(sched.agentId);
    const woke = await deps.wakeAgent(sched.agentId);
    const early = earlyWake.get(sched);
    earlyWake.delete(sched);
    const stamp =
      woke && early
        ? { previous: early.previous, written: woke.written }
        : woke;
    if (stamp && sched.spec.precheck && deps.activityStamps)
      await deps.activityStamps
        .set(eventId, stamp)
        .catch((err: Error) =>
          log(
            `fire: stamp stash failed: ${err.message}; no restore on decline`,
          ),
        );
  }

  function noteFire(
    outcome: "success" | "failure" | "held" | "dropped" | "missed",
    detail: { stage?: "commit" | "poke"; holdReason?: string } = {},
  ): void {
    annotateSpan({
      "platform.schedule.outcome": outcome,
      ...(detail.stage && { "platform.schedule.failure_stage": detail.stage }),
      ...(detail.holdReason && {
        "platform.schedule.hold_reason": detail.holdReason,
      }),
    });
  }

  async function fireOnce(
    sched: Schedule,
    spec: ScheduleSpecOnce,
    fireAt: Date,
    lastAttempt: boolean,
  ): Promise<void> {
    const action = onceFireAction(spec, sched.status, now());
    if (action.kind === "drop") {
      log(`fire: one-time schedule ${sched.id} already fired; dropping`);
      noteFire("dropped");
      return;
    }
    if (action.kind === "missed") {
      log(`fire: one-time schedule ${sched.id} is past its window; missed`);
      noteFire("missed");
      await deps.repo.writeStatus(sched.id, missedStatus());
      await emitChanged(sched.agentId, sched.id);
      return;
    }
    if (action.kind !== "poke" && (await deps.agentDisabled(sched.agentId))) {
      log(`fire: one-time schedule ${sched.id}'s agent is disabled; missed`);
      noteFire("missed");
      await deps.repo.writeStatus(sched.id, missedStatus());
      await emitChanged(sched.agentId, sched.id);
      return;
    }
    if (action.kind === "poke") {
      log(`fire: one-time schedule ${sched.id} is committed; poking again`);
    } else {
      try {
        const payload = await triggerPayload(sched, fireAt, {
          wakeFirst: true,
        });
        const held = await spendHeld(sched, payload, "scheduled");
        if (held) {
          const until = new Date(
            Math.min(
              nextUtcMidnight(now()).getTime(),
              action.expiresAt.getTime(),
            ),
          );
          log(
            `fire: one-time schedule ${sched.id} ${held.result}; waiting until ${until.toISOString()}`,
          );
          noteFire("held", { holdReason: held.holdReason });
          await deps.repo.writeStatus(sched.id, { nextRun: until });
          await deps.queue.ensure(sched.id, until, now());
          await emitChanged(sched.agentId, sched.id);
          return;
        }
        await commitTrigger(
          sched,
          { id: triggerEventId(sched.id, fireAt), firedAt: fireAt },
          payload,
          action.expiresAt,
        );
      } catch (err) {
        const reason = (err as Error).message ?? String(err);
        log(`fire: one-time schedule ${sched.id} failed: ${reason}`);
        noteFire("failure", { stage: "commit" });
        const final = lastAttempt || noModelForGood(err);
        if (final) {
          await deps.repo
            .writeStatus(sched.id, {
              lastFiredAt: now(),
              lastFiredResult: reason,
              nextRun: null,
            })
            .catch(() => {});
          await emitFired(sched, "failure");
        }
        if (final && !lastAttempt) return;
        throw err;
      }
    }
    try {
      await pokeAgent(sched, triggerEventId(sched.id, fireAt));
    } catch (err) {
      log(
        `fire: one-time schedule ${sched.id} is committed but the poke failed: ${(err as Error).message}; it stays delivering`,
      );
      noteFire("failure", { stage: "poke" });
      throw err;
    }
    noteFire("success");
  }

  async function fire(
    scheduleId: string,
    fireAt: Date,
    lastAttempt = true,
  ): Promise<void> {
    const sched = await deps.repo.getById(scheduleId);
    if (!sched) {
      log(`fire: schedule ${scheduleId} not found; dropping`);
      noteFire("dropped");
      return;
    }
    annotateSpan({
      "platform.schedule.type": sched.spec.type,
      "platform.schedule.mode": sched.spec.sessionMode ?? "fresh",
      "platform.schedule.precheck": Boolean(sched.spec.precheck),
    });
    if (!sched.spec.enabled) {
      log(`fire: schedule ${scheduleId} disabled; dropping`);
      noteFire("dropped");
      return;
    }
    const spec = sched.spec;
    if (spec.type === "once") return fireOnce(sched, spec, fireAt, lastAttempt);
    const replaceNext = async (
      patch: ScheduleStatusWrite,
      overtaken?: ScheduleStatusWrite,
    ): Promise<boolean> => {
      if (await deps.repo.replaceNextRun(scheduleId, fireAt, patch, overtaken))
        return true;
      log(
        `fire: schedule ${scheduleId} changed while its fire was in flight; its edit keeps the next run and the job`,
      );
      return false;
    };
    const hold = async (result: string) => {
      const after = nextFireAt(spec, now());
      const won = await replaceNext({
        lastFiredResult: result,
        nextRun: after,
      });
      if (won && after) await deps.queue.enqueue(scheduleId, after, now());
    };
    if (await deps.onboardingPending?.(sched.agentId)) {
      log(`fire: agent ${sched.agentId} has not finished onboarding; holding`);
      noteFire("held", { holdReason: "onboarding" });
      await hold("held: onboarding not complete");
      return;
    }
    if (await deps.agentDisabled(sched.agentId)) {
      log(`fire: agent ${sched.agentId} is disabled; skipping this run`);
      noteFire("held", { holdReason: "agent_disabled" });
      await hold("skipped: agent disabled");
      return;
    }

    const firedAt = now();
    const expiresAt = triggerExpiry(
      firedAt,
      nextFireAt(spec, firedAt),
      TRIGGER_TTL_SECONDS,
    );

    let stage: "commit" | "poke" = "commit";
    try {
      const payload = await triggerPayload(sched, fireAt, { wakeFirst: true });
      const held = await spendHeld(sched, payload, "scheduled");
      if (held) {
        log(`fire: agent ${sched.agentId} ${held.result}`);
        noteFire("held", { holdReason: held.holdReason });
        await hold(held.result);
        return;
      }
      await commitTrigger(
        sched,
        { id: triggerEventId(scheduleId, fireAt), firedAt: fireAt },
        payload,
        expiresAt,
      );
      stage = "poke";
      await pokeAgent(sched, triggerEventId(scheduleId, fireAt));
    } catch (err) {
      const result = (err as Error).message ?? String(err);
      log(`fire: schedule ${scheduleId} failed: ${result}`);
      noteFire("failure", { stage });
      const final = lastAttempt || noModelForGood(err);
      const after = final ? nextFireAt(spec, now()) : fireAt;
      const run = { lastFiredAt: now(), lastFiredResult: result };
      const won = await replaceNext(
        {
          ...(stage === "poke" && { lastFiredAt: run.lastFiredAt }),
          lastFiredResult: result,
          nextRun: after,
        },
        stage === "poke" ? run : { lastFiredResult: result },
      );
      if (final) {
        if (won && after) await deps.queue.enqueue(scheduleId, after, now());
        await emitFired(sched, "failure");
      }
      if (final && !lastAttempt) return;
      throw err;
    }

    const next = nextFireAt(spec, now());
    const run = { lastFiredAt: now(), lastFiredResult: "success" as const };
    const won = !spec.precheck
      ? await replaceNext({ ...run, nextRun: next }, run)
      : isFailureResult(sched.status?.lastResult)
        ? await replaceNext({ lastFiredResult: null, nextRun: next })
        : await replaceNext({ nextRun: next });
    if (won && next) await deps.queue.enqueue(scheduleId, next, now());
    noteFire("success");
    await emitFired(sched, "success");
  }

  return {
    buildFireHandler: () => fire,

    async sync(scheduleId: string): Promise<void> {
      const sched = await deps.repo.getById(scheduleId);
      if (!sched || !sched.spec.enabled) {
        await deps.queue.cancel(scheduleId);
        await deps.repo.writeStatus(scheduleId, { nextRun: null });
        return;
      }
      const next = upcoming(sched);
      await deps.repo.writeStatus(scheduleId, { nextRun: next });
      if (next) await deps.queue.enqueue(scheduleId, next, now());
      else await deps.queue.cancel(scheduleId);
    },

    async cancel(scheduleId: string): Promise<void> {
      await deps.queue.cancel(scheduleId);
      await deps.repo.writeStatus(scheduleId, { nextRun: null });
    },

    async runNow(scheduleId: string): Promise<RunNowResult> {
      const sched = await deps.repo.getById(scheduleId);
      if (!sched) throw new Error(`schedule ${scheduleId} not found`);
      if (await deps.onboardingPending?.(sched.agentId)) {
        log(
          `run-now: agent ${sched.agentId} has not finished onboarding; refusing`,
        );
        return "onboarding-pending";
      }
      if (await deps.agentDisabled(sched.agentId)) {
        log(`run-now: agent ${sched.agentId} is disabled; refusing`);
        return "agent-disabled";
      }
      const firedAt = now();
      const eventId = `run:${scheduleId}:${firedAt.getTime()}`;
      const expiresAt = new Date(
        firedAt.getTime() + TRIGGER_TTL_SECONDS * 1000,
      );

      try {
        const payload = await triggerPayload(sched, firedAt, {
          wakeFirst: true,
          wakeCapMs: deps.runNowWakeCapMs ?? RUN_NOW_WAKE_CAP_MS,
        });
        const held = await spendHeld(sched, payload, "run-now");
        if (held) {
          log(`run-now: agent ${sched.agentId} ${held.result}; refusing`);
          return held.runNow;
        }
        await commitTrigger(
          sched,
          { id: eventId, firedAt },
          payload,
          expiresAt,
        );
      } catch (err) {
        log(
          `run-now: schedule ${scheduleId} commit failed: ${(err as Error).message}`,
        );
        /* UNIT_BOUNDARY_DESCRIPTION: a provider still on its way, or a wake onto a new image slower than Run Now waits, is under way rather than missing, so Run Now says it is still setting up and leaves the schedule's record alone. */
        if (isNoDefaultModelError(err) && err.pending) return "default-pending";
        await emitFired(sched, "failure");
        if (isNoDefaultModelError(err)) {
          await deps.repo
            .writeStatus(scheduleId, {
              lastFiredAt: now(),
              lastFiredResult: err.message,
            })
            .catch(() => {});
          return "no-default-model";
        }
        throw err;
      }

      try {
        await pokeAgent(sched, eventId);
      } catch (err) {
        const result = (err as Error).message ?? String(err);
        log(
          `run-now: schedule ${scheduleId} delivery after commit failed: ${result}`,
        );
        await deps.repo
          .writeStatus(scheduleId, {
            lastFiredAt: now(),
            lastFiredResult: result,
          })
          .catch(() => {});
        await emitFired(sched, "failure");
        throw err;
      }

      if (!sched.spec.precheck)
        await deps.repo.writeStatus(scheduleId, {
          lastFiredAt: now(),
          lastFiredResult: "success",
        });
      else if (isFailureResult(sched.status?.lastResult))
        await deps.repo.writeStatus(scheduleId, { lastFiredResult: null });
      await emitFired(sched, "success");
      return "started";
    },

    async resetSession(scheduleId: string): Promise<void> {
      const sched = await deps.repo.getById(scheduleId);
      if (!sched) return;
      const eventId = `reset:${scheduleId}:${now().getTime()}`;
      const expiresAt = new Date(now().getTime() + TRIGGER_TTL_SECONDS * 1000);
      await deps.runtimeMutator.bump(sched.agentId, [
        {
          id: eventId,
          kind: "schedule-reset",
          payload: { scheduleId },
          expiresAt,
        },
      ]);
      await deps.runtimeMutator.enqueueAfterCommit(sched.agentId);
    },

    async reportFire(input): Promise<void> {
      const sched = await deps.repo.getById(input.scheduleId);
      if (!sched) return;
      const verdict = VERDICT[input.outcome];
      if (input.stage === "run" && input.outcome === "failed")
        await deps.repo.writeStatus(input.scheduleId, {
          lastFiredResult: input.detail ?? "the run could not start",
        });
      else if (input.ranPrecheck === null) return;
      else if (sched.spec.precheck === input.ranPrecheck)
        await deps.repo.applyStatusPatch(
          input.scheduleId,
          statusForVerdict(
            verdict,
            now(),
            input.detail ?? "precheck failed",
            sched.status?.lastResult,
          ),
        );
      else
        log(
          `report: schedule ${input.scheduleId} changed its precheck while this one ran; verdict dropped`,
        );
      if (verdict === "declined") {
        const stamp = await deps.activityStamps?.consume(input.eventId);
        if (stamp && deps.restoreActivity)
          await deps
            .restoreActivity(sched.agentId, stamp)
            .catch((err: Error) =>
              log(`report: activity restore failed: ${err.message}`),
            );
      }
      try {
        const ownerSub = await deps.repo.getOwnerById(input.scheduleId);
        if (ownerSub)
          emit({
            type: EventType.SchedulePrecheckReported,
            scheduleId: input.scheduleId,
            agentId: sched.agentId,
            ownerSub,
          });
      } catch (err) {
        log(`report: emit failed: ${(err as Error).message}`);
      }
    },

    recordDelivery,

    async recordOnceFailure(scheduleId, reason): Promise<void> {
      const sched = await deps.repo.getById(scheduleId);
      if (sched?.spec.type !== "once") return;
      await deps.repo.writeStatus(scheduleId, {
        lastFiredResult: reason,
        nextRun: null,
      });
      await emitChanged(sched.agentId, scheduleId);
    },

    async restoreAll(): Promise<void> {
      const enabled = await deps.repo.listAllEnabled();
      for (const s of enabled) {
        if (s.spec.type === "once") {
          await restoreOnce(s, s.spec);
          continue;
        }
        const stored = s.status?.nextRun ? new Date(s.status.nextRun) : null;
        const next = stored ?? nextFireAt(s.spec, now());
        if (!stored) await deps.repo.writeStatus(s.id, { nextRun: next });
        if (next) await deps.queue.ensure(s.id, next, now());
      }
      log(`restored ${enabled.length} schedules`);
    },
  };
}
