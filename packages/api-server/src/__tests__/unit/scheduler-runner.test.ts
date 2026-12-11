import { context, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import { afterEach, beforeEach, describe, it, expect } from "vitest";
import { inBackgroundSpan } from "../../core/background-span.js";
import type { Schedule } from "api-server-api";
import { createSchedulerRunner } from "../../modules/schedules/services/scheduler-runner.js";
import type { SchedulesRepository } from "../../modules/schedules/infrastructure/schedules-repository.js";
import type { ScheduleQueue } from "../../modules/schedules/infrastructure/schedule-queue.js";
import type { RuntimeMutator } from "../../modules/runtime-delivery/index.js";
import type { TriggerDelivery } from "../../modules/schedules/domain/trigger-delivery.js";
import type {
  FirePair,
  RunBoundary,
  SessionChoicesValidator,
} from "../../modules/harness-config/index.js";
import { NoDefaultModelError } from "../../modules/harness-config/domain/no-default-model.js";
import { createScheduleModelForFire } from "../../modules/harness-config/services/schedule-model.js";
import { createSessionChoicesValidator } from "../../modules/harness-config/services/session-choices.js";
import type { AgentActivityStamp } from "../../modules/agents/index.js";
import { createMemoryTtlStore } from "../../core/ttl-store.js";
import type { ScheduleStatusPatch } from "../../modules/schedules/domain/status-transitions.js";
import {
  events$,
  ofType,
  EventType,
  type ScheduleFired,
} from "../../events.js";

const AGENT_ID = "agent-1";
const SCHEDULE_ID = "sched-1";
const WAKE_STAMP = "2026-06-12T10:30:00.000Z";

function makeSchedule(
  storedNextRun?: string,
  cron = "0 * * * *",
  precheck?: string,
  lastRun?: string,
  lastResult?: string,
  enabled = true,
  choices?: {
    harness?: string;
    model?: string;
    settings?: Record<string, string>;
  },
): Schedule {
  const status = {
    ...(storedNextRun ? { nextRun: storedNextRun } : {}),
    ...(lastRun ? { lastRun } : {}),
    ...(lastResult ? { lastResult } : {}),
  };
  return {
    id: SCHEDULE_ID,
    agentId: AGENT_ID,
    name: "hourly",
    spec: {
      version: "1",
      type: "cron",
      cron,
      task: "do the thing",
      enabled,
      createdBy: "user",
      ...(precheck ? { precheck } : {}),
      ...choices,
    },
    ...(Object.keys(status).length > 0 ? { status } : {}),
  };
}

const ONCE_SCHEDULE: Schedule = {
  id: SCHEDULE_ID,
  agentId: AGENT_ID,
  name: "once",
  spec: {
    version: "1",
    type: "once",
    at: "2026-06-12T10:30:00.000Z",
    timezone: "UTC",
    task: "do the thing",
    enabled: true,
    createdBy: "agent",
  },
};

function makeDeps(opts?: {
  wakeError?: Error;
  bumpError?: Error;
  enqueueError?: Error;
  storedNextRun?: string;
  cron?: string;
  precheck?: string;
  lastRun?: string;
  lastResult?: string;
  onboardingPending?: boolean;
  once?: boolean;
  onceResult?: string;
  triggerDelivery?: TriggerDelivery | Error;
  agentDisabled?: boolean;
  enabled?: boolean;
  /** UNIT_BOUNDARY_DESCRIPTION: a schedule as the repository hands it back, for a shape the parameters cannot express. */
  schedule?: Schedule;
  firePair?: FirePair;
  boundary?: RunBoundary;
  ensureDefault?: (agentId: string) => Promise<AgentActivityStamp | null>;
  runNowWakeCapMs?: number;
  choices?: {
    harness?: string;
    model?: string;
    settings?: Record<string, string>;
  };
  scheduleModelFor?: (
    agentId: string,
    model: string,
  ) => Promise<string | undefined>;
  validateSessionChoices?: SessionChoicesValidator;
  /** UNIT_BOUNDARY_DESCRIPTION: an owner's edit that lands as the fire writes, which the write must lose to. */
  editDuringWrite?: () => void;
  writeError?: Error;
  now?: Date;
}) {
  const calls: string[] = [];
  const fires: { result: string; nextRun?: Date | null }[] = [];
  let clock = opts?.now ?? new Date("2026-06-12T10:30:00Z");
  let armed: string | undefined = opts?.storedNextRun ?? WAKE_STAMP;
  let pendingEdit = opts?.editDuringWrite;
  let storedLastRun = opts?.lastRun;
  const stampedResults: { result: string | null; nextRun?: Date | null }[] = [];
  const nextRuns: (Date | null)[] = [];
  const stampedFires: string[] = [];
  const enqueued: Date[] = [];
  const ensured: Date[] = [];
  const events: string[] = [];
  const expiries: Date[] = [];
  const payloads: Record<string, unknown>[] = [];
  const patches: ScheduleStatusPatch[] = [];
  const restored: { previous: string | null; written: string }[] = [];
  const replaced: { expected: string; next: string }[] = [];
  const asked: string[] = [];
  const wrote: {
    lastFiredAt?: Date;
    lastFiredResult?: string | null;
    nextRun?: Date | null;
  }[] = [];
  const stamps = createMemoryTtlStore<AgentActivityStamp>(60_000);

  const repo = {
    async getById(id: string) {
      if (id === SCHEDULE_ID && opts?.schedule !== undefined)
        return opts.schedule;
      if (id === SCHEDULE_ID && opts?.once)
        return opts.onceResult
          ? {
              ...ONCE_SCHEDULE,
              status: { lastRun: WAKE_STAMP, lastResult: opts.onceResult },
            }
          : { ...ONCE_SCHEDULE };
      return id === SCHEDULE_ID
        ? makeSchedule(
            armed,
            opts?.cron,
            opts?.precheck,
            storedLastRun,
            opts?.lastResult,
            opts?.enabled,
            opts?.choices,
          )
        : null;
    },
    async getOwnerById() {
      return "owner-sub";
    },
    async writeStatus(
      _id: string,
      patch: {
        lastFiredAt?: Date;
        lastFiredResult?: string | null;
        nextRun?: Date | null;
      },
      tx?: unknown,
    ) {
      const edit = pendingEdit;
      pendingEdit = undefined;
      edit?.();
      wrote.push(patch);
      if (patch.nextRun !== undefined)
        armed = patch.nextRun ? patch.nextRun.toISOString() : undefined;
      if (tx) calls.push(`record:${patch.lastFiredResult}`);
      if (patch.lastFiredAt !== undefined) {
        storedLastRun = patch.lastFiredAt.toISOString();
        if (patch.nextRun === undefined)
          stampedFires.push(patch.lastFiredResult as string);
        else
          fires.push({
            result: patch.lastFiredResult as string,
            nextRun: patch.nextRun,
          });
      } else if (patch.lastFiredResult !== undefined) {
        stampedResults.push({
          result: patch.lastFiredResult,
          nextRun: patch.nextRun,
        });
      } else nextRuns.push(patch.nextRun ?? null);
    },
    async transaction<T>(fn: (tx: unknown) => Promise<T>) {
      calls.push("begin");
      const out = await fn({});
      calls.push("commit");
      return out;
    },
    async replaceNextRun(
      _id: string,
      expected: Date,
      patch: {
        lastFiredAt?: Date;
        lastFiredResult?: string | null;
        nextRun?: Date | null;
      },
      overtaken?: {
        lastFiredAt?: Date;
        lastFiredResult?: string | null;
      },
    ) {
      if (opts?.writeError) throw opts.writeError;
      const edit = pendingEdit;
      pendingEdit = undefined;
      edit?.();
      if ((armed ? Date.parse(armed) : null) === expected.getTime()) {
        await repo.writeStatus(_id, patch);
        return true;
      }
      if (
        overtaken &&
        !(storedLastRun && Date.parse(storedLastRun) >= expected.getTime())
      )
        await repo.writeStatus(_id, overtaken);
      return false;
    },
    async applyStatusPatch(_id: string, patch: ScheduleStatusPatch) {
      patches.push(patch);
    },
    async replaceResult(_id: string, expected: string, next: string) {
      replaced.push({ expected, next });
      return true;
    },
    async listAllEnabled() {
      const schedules = [makeSchedule(opts?.storedNextRun, opts?.cron)];
      if (opts?.triggerDelivery === undefined) return schedules;
      return [
        {
          ...ONCE_SCHEDULE,
          status: { lastRun: WAKE_STAMP, lastResult: "delivering" },
        },
        ...schedules,
      ];
    },
  } as unknown as SchedulesRepository;

  const queue = {
    async enqueue(_id: string, fireAt: Date) {
      enqueued.push(fireAt);
    },
    async ensure(_id: string, fireAt: Date) {
      ensured.push(fireAt);
    },
    async cancel() {},
    async close() {},
  } as unknown as ScheduleQueue;

  const runtimeMutator: RuntimeMutator = {
    async bump(agentId, evts) {
      calls.push(`bump:${agentId}`);
      if (opts?.bumpError) throw opts.bumpError;
      for (const e of evts) {
        events.push(e.id);
        expiries.push(e.expiresAt);
        payloads.push(e.payload as Record<string, unknown>);
      }
      return 1;
    },
    async enqueueAfterCommit(agentId) {
      calls.push(`enqueue:${agentId}`);
      if (opts?.enqueueError) throw opts.enqueueError;
    },
    async supersede() {},
  };

  const runner = createSchedulerRunner({
    ...(opts?.firePair ? { firePair: opts.firePair } : {}),
    ...(opts?.boundary ? { boundary: opts.boundary } : {}),
    ensureDefault: opts?.ensureDefault ?? (async () => null),
    ...(opts?.runNowWakeCapMs !== undefined
      ? { runNowWakeCapMs: opts.runNowWakeCapMs }
      : {}),
    scheduleModelFor:
      opts?.scheduleModelFor ?? (async (_agentId, model) => model),
    ...(opts?.validateSessionChoices
      ? { validateSessionChoices: opts.validateSessionChoices }
      : {}),
    repo,
    queue,
    runtimeMutator,
    wakeAgent: async (agentId) => {
      calls.push(`wake:${agentId}`);
      if (opts?.wakeError) throw opts.wakeError;
      return { previous: "2026-06-12T09:00:00.000Z", written: WAKE_STAMP };
    },
    restoreActivity: async (_agentId, stamp) => {
      restored.push(stamp);
    },
    activityStamps: stamps,
    triggerDelivery: async (eventId: string) => {
      asked.push(eventId);
      if (opts?.triggerDelivery instanceof Error) throw opts.triggerDelivery;
      return opts?.triggerDelivery ?? "not-dispatched";
    },
    ...(opts?.onboardingPending !== undefined
      ? { onboardingPending: async () => opts.onboardingPending === true }
      : {}),
    agentDisabled: async () => opts?.agentDisabled === true,
    log: () => {},
    now: () => clock,
  });

  return {
    runner,
    setNow: (at: Date) => {
      clock = at;
    },
    setNextRun: (at: string | undefined) => {
      armed = at;
    },
    nextRun: () => armed,
    calls,
    fires,
    stampedResults,
    lastRun: () => storedLastRun,
    nextRuns,
    stampedFires,
    enqueued,
    ensured,
    events,
    expiries,
    payloads,
    patches,
    restored,
    replaced,
    asked,
    wrote,
  };
}

describe("scheduler-runner fire: the harness and provider a fire runs on", () => {
  /** TEST_SCENARIO: The agent's runtime runs each session on its own harness
   * and provider, so the fire names the pair it resolved. */
  it("names the resolved harness, provider and model on the trigger", async () => {
    const { runner, payloads } = makeDeps({
      firePair: async () => ({
        harness: "codex",
        provider: "conn-oai",
        model: "gpt-5",
      }),
    });
    await runner.buildFireHandler()(
      SCHEDULE_ID,
      new Date("2026-06-12T10:30:00Z"),
    );
    expect(payloads[0]).toMatchObject({
      harness: "codex",
      provider: "conn-oai",
      model: "gpt-5",
    });
  });

  /** TEST_SCENARIO: Usage counts a fire under the harness it ran on, which a
   * remembered pair can make other than the agent's own. */
  it("reports the harness the fire ran on", async () => {
    const seen: (string | undefined)[] = [];
    const sub = events$()
      .pipe(ofType<ScheduleFired>(EventType.ScheduleFired))
      .subscribe((event) => seen.push(event.harness));
    try {
      const { runner } = makeDeps({
        firePair: async () => ({
          harness: "codex",
          provider: null,
          model: null,
        }),
      });
      await runner.buildFireHandler()(
        SCHEDULE_ID,
        new Date("2026-06-12T10:30:00Z"),
      );
      expect(seen).toEqual(["codex"]);
    } finally {
      sub.unsubscribe();
    }
  });

  /** TEST_SCENARIO: a one-time fire's outcome is emitted when its event sets
   * on the machine, long after the fire returned. Usage must still count it
   * under the harness the fire ran on, not the agent's own, which a remembered
   * pair can make different. */
  it("reports the harness the fire ran on for a one-time fire's delivery", async () => {
    const seen: (string | undefined)[] = [];
    const sub = events$()
      .pipe(ofType<ScheduleFired>(EventType.ScheduleFired))
      .subscribe((event) => seen.push(event.harness));
    try {
      const { runner } = makeDeps({
        once: true,
        firePair: async () => ({
          harness: "codex",
          provider: null,
          model: null,
        }),
      });
      await runner.buildFireHandler()(
        SCHEDULE_ID,
        new Date("2026-06-12T10:30:00Z"),
      );
      await runner.recordDelivery(SCHEDULE_ID, "settled");
      expect(seen).toEqual(["codex"]);
    } finally {
      sub.unsubscribe();
    }
  });

  /** TEST_SCENARIO: No granted provider can run the agent's harness, so the
   * fire fails with a reason the schedules page shows rather than running on
   * a provider that would refuse it or being skipped silently. */
  it("fails the fire when no granted provider fits", async () => {
    const { runner, stampedResults, events } = makeDeps({
      firePair: async () => null,
    });
    await expect(
      runner.buildFireHandler()(SCHEDULE_ID, new Date("2026-06-12T10:30:00Z")),
    ).rejects.toThrow(/no model provider/);
    expect(events).toEqual([]);
    expect(stampedResults[0]?.result).toMatch(/no model provider granted/);
  });

  /** TEST_SCENARIO: A schedule that names a profile which cannot run on its
   * agent is read with the profile's values dropped, so the fire runs on the
   * pair it resolves and never fails over a profile the run does not use. */
  it("runs a fire whose profile cannot run on the resolved pair", async () => {
    const { runner, payloads } = makeDeps({
      firePair: async () => ({
        harness: "claude-code",
        provider: "conn-1",
        model: "anthropic/claude-opus-5-5",
      }),
      schedule: {
        ...makeSchedule(),
        spec: { ...makeSchedule().spec, profile: "profile-1" },
        profileIssue: "CurveBender (shared) is not connected",
      },
    });
    await runner.buildFireHandler()(
      SCHEDULE_ID,
      new Date("2026-06-12T10:30:00Z"),
    );
    expect(payloads[0]).toMatchObject({
      provider: "conn-1",
      model: "anthropic/claude-opus-5-5",
    });
  });

  /** TEST_SCENARIO: The agent's provider is still being granted, so a retry
   * can find it: the attempt is retried rather than recorded, and the schedule
   * keeps its due occurrence instead of moving on. */
  it("retries a fire while the agent's provider is on its way", async () => {
    const { runner, enqueued, stampedResults, events } = makeDeps({
      firePair: async () => {
        throw new NoDefaultModelError({ pending: true });
      },
    });
    await expect(
      runner.buildFireHandler()(
        SCHEDULE_ID,
        new Date("2026-06-12T10:30:00Z"),
        false,
      ),
    ).rejects.toThrow(/still setting up/);
    expect(enqueued).toEqual([]);
    expect(events).toEqual([]);
    expect(stampedResults.map((r) => r.result)).toEqual([
      "this agent is still setting up its model; try again in a minute",
    ]);
  });

  /** TEST_SCENARIO: The agent has no model provider to run on. A retry cannot change
   * that, so the first attempt records the reason, queues the next run and
   * ends the job instead of waking the agent again on every retry. */
  it("records a missing default on the first attempt without a retry", async () => {
    const { runner, stampedResults, events, enqueued } = makeDeps({
      firePair: async () => {
        throw new NoDefaultModelError();
      },
    });
    await expect(
      runner.buildFireHandler()(
        SCHEDULE_ID,
        new Date("2026-06-12T10:30:00Z"),
        false,
      ),
    ).resolves.toBeUndefined();
    expect(events).toEqual([]);
    expect(stampedResults[0]?.result).toMatch(/connect a model provider/);
    expect(stampedResults[0]?.nextRun).not.toEqual(
      new Date("2026-06-12T10:30:00Z"),
    );
    expect(enqueued).toHaveLength(1);
  });

  /** TEST_SCENARIO: The early wake for a moved agent comes before the
   * session check and the pair, so both see the new runtime; it is asked for
   * whether or not the schedule names its own model. */
  it("asks for the early wake before resolving the pair and checking the choices", async () => {
    const order: string[] = [];
    const { runner } = makeDeps({
      choices: { harness: "claude-code", model: "ibm/gpt-5.5" },
      ensureDefault: async () => {
        order.push("wake");
        return null;
      },
      validateSessionChoices: async () => {
        order.push("check");
        return undefined;
      },
      firePair: async () => {
        order.push("pair");
        return {
          harness: "claude-code",
          provider: "lite",
          model: "ibm/gpt-5.5",
        };
      },
    });
    await runner.buildFireHandler()(
      SCHEDULE_ID,
      new Date("2026-06-12T10:30:00Z"),
    );
    expect(order).toEqual(["wake", "pair", "check"]);
  });

  /** TEST_SCENARIO: a fire's payload is where the native subagent settings are derived (D193B), against the pair the fire resolves rather than a default it may not run on: a schedule naming no harness derives from the inherited one. */
  it("derives the subagent's native settings against the pair the fire resolves", async () => {
    const seen: { pair: unknown; settings: unknown }[] = [];
    const { runner, payloads } = makeDeps({
      choices: {
        settings: {
          "platformSubagent.harness": "codex",
          "platformSubagent.model": "openai/gpt-6.1-sol",
        },
      },
      firePair: async () => ({
        harness: "codex",
        provider: "oai",
        model: "openai/gpt-6.1-sol",
      }),
      boundary: {
        inputs: async () => ({ capabilities: null, catalog: null }),
        settle: () => ({ pair: (ofRun) => ofRun, settings: (_, held) => held }),
        pair: async (_agentId, ofRun) => ofRun,
        resolve: async () => undefined,
        settings: async (_agentId, pair, settings) => {
          seen.push({ pair, settings });
          return { ...settings, subagentModel: "openai/gpt-6.1-sol" };
        },
      },
    });
    await runner.buildFireHandler()(
      SCHEDULE_ID,
      new Date("2026-06-12T10:30:00Z"),
    );
    expect(seen).toEqual([
      {
        pair: {
          harness: "codex",
          provider: "oai",
          model: "openai/gpt-6.1-sol",
        },
        settings: {
          "platformSubagent.harness": "codex",
          "platformSubagent.model": "openai/gpt-6.1-sol",
        },
      },
    ]);
    expect(payloads[0]?.settings).toMatchObject({
      "platformSubagent.harness": "codex",
      "platformSubagent.model": "openai/gpt-6.1-sol",
      subagentModel: "openai/gpt-6.1-sol",
    });
  });

  /** TEST_SCENARIO: a schedule holding no choices of its own follows its default, and the payload it fires with is settled from that default's settings: the native subagent keys are derived there too, so a following fire runs on the sub-agent its default names (D193B). */
  it("settles an inheriting fire's settings from its default", async () => {
    const seen: { pair: unknown; settings: unknown }[] = [];
    const inherited = {
      "platformSubagent.harness": "claude-code",
      "platformSubagent.model": "anthropic/claude-haiku-5",
    };
    const { runner, payloads } = makeDeps({
      firePair: async () => ({
        harness: "claude-code",
        provider: "conn-1",
        model: "anthropic/claude-opus-5",
        settings: inherited,
      }),
      boundary: {
        inputs: async () => ({ capabilities: null, catalog: null }),
        settle: () => ({ pair: (ofRun) => ofRun, settings: (_, held) => held }),
        pair: async (_agentId, ofRun) => ofRun,
        resolve: async () => undefined,
        settings: async (_agentId, pair, settings) => {
          seen.push({ pair, settings });
          return { ...settings, subagentModel: "anthropic/claude-haiku-5" };
        },
      },
    });
    await runner.buildFireHandler()(
      SCHEDULE_ID,
      new Date("2026-06-12T10:30:00Z"),
    );
    expect(seen).toEqual([
      {
        pair: {
          harness: "claude-code",
          provider: "conn-1",
          model: "anthropic/claude-opus-5",
          settings: inherited,
        },
        settings: inherited,
      },
    ]);
    expect(payloads[0]?.settings).toMatchObject({
      ...inherited,
      subagentModel: "anthropic/claude-haiku-5",
    });
    expect(payloads[0]?.onDefault).toBe(true);
  });

  /** TEST_SCENARIO: Run now on an asleep agent moved to a new image waits for
   * the wake onto it, as a fire does, and then starts the run: one press is
   * enough (#6811). */
  it("waits for the wake onto a new image, then runs now", async () => {
    const order: string[] = [];
    let woken: (stamp: AgentActivityStamp) => void = () => {};
    const { runner, events } = makeDeps({
      ensureDefault: () =>
        new Promise((resolve) => {
          order.push("wake");
          woken = resolve;
        }),
      firePair: async () => {
        order.push("pair");
        return { harness: "claude-code", provider: "lite", model: "m" };
      },
    });
    const pressed = runner.runNow(SCHEDULE_ID);
    await new Promise((r) => setTimeout(r, 10));
    expect(events).toEqual([]);
    woken({ previous: null, written: WAKE_STAMP });
    expect(await pressed).toBe("started");
    expect(order).toEqual(["wake", "pair"]);
    expect(events).toHaveLength(1);
  });

  /** TEST_SCENARIO: a wake onto a new image that does not finish within Run
   * now's cap still ends in "still setting up", leaving the schedule's record
   * alone, as before (#6811). */
  it("says run now is setting up when the wake outlasts its cap", async () => {
    const { runner, events, stampedFires, stampedResults } = makeDeps({
      runNowWakeCapMs: 20,
      ensureDefault: () => new Promise(() => {}),
    });
    expect(await runner.runNow(SCHEDULE_ID)).toBe("default-pending");
    expect(events).toEqual([]);
    expect(stampedFires).toEqual([]);
    expect(stampedResults).toEqual([]);
  });

  /** TEST_SCENARIO: the new runtime does not say hello in time, so the wake
   * fails as still setting up: Run now says so rather than running on the old
   * runtime's view. */
  it("says run now is setting up when the new runtime never says hello", async () => {
    const { runner, events } = makeDeps({
      ensureDefault: async () => {
        throw new NoDefaultModelError({ pending: true });
      },
    });
    expect(await runner.runNow(SCHEDULE_ID)).toBe("default-pending");
    expect(events).toEqual([]);
  });

  /** TEST_SCENARIO: Run now on an agent whose provider is still being granted
   * is not refused as having none: it says the Agent is setting up and leaves
   * the schedule's record alone, so the owner tries again in a minute. */
  it("says run now is setting up while the agent's provider is on its way", async () => {
    const { runner, events, stampedFires, stampedResults } = makeDeps({
      firePair: async () => {
        throw new NoDefaultModelError({ pending: true });
      },
    });
    expect(await runner.runNow(SCHEDULE_ID)).toBe("default-pending");
    expect(events).toEqual([]);
    expect(stampedFires).toEqual([]);
    expect(stampedResults).toEqual([]);
  });

  /** TEST_SCENARIO: Run now on an agent with no model provider is refused
   * with the reason, which the schedule also records, not a server error. */
  it("refuses run now when the agent has no model provider", async () => {
    const { runner, stampedFires } = makeDeps({
      firePair: async () => {
        throw new NoDefaultModelError();
      },
    });
    expect(await runner.runNow(SCHEDULE_ID)).toBe("no-default-model");
    expect(stampedFires[0]).toMatch(/connect a model provider/);
  });

  /** TEST_SCENARIO: The schedule names a harness, a qualified model and a
   * setting. The fire re-checks the harness and the settings as the pair it
   * resolved carries them, asks the pair resolver for that harness and model,
   * and carries the settings on the trigger. */
  it("fires on the schedule's harness, model and settings", async () => {
    const asked: unknown[] = [];
    const checked: unknown[] = [];
    const { runner, payloads } = makeDeps({
      choices: {
        harness: "codex",
        model: "openai/gpt-5.5",
        settings: { effort: "high" },
      },
      validateSessionChoices: async (_agentId, choices, fire) => {
        checked.push({ choices, fire });
        return undefined;
      },
      firePair: async (_agentId, kind, preferred) => {
        expect(kind).toBe("scheduled");
        asked.push(preferred);
        return { harness: "codex", provider: "oai", model: "openai/gpt-5.5" };
      },
    });
    await runner.buildFireHandler()(
      SCHEDULE_ID,
      new Date("2026-06-12T10:30:00Z"),
    );
    expect(checked).toEqual([
      {
        choices: { harness: "codex", settings: { effort: "high" } },
        fire: { harness: "codex", provider: "oai", model: "openai/gpt-5.5" },
      },
    ]);
    expect(asked).toEqual([{ harness: "codex", model: "openai/gpt-5.5" }]);
    expect(payloads[0]).toMatchObject({
      harness: "codex",
      provider: "oai",
      model: "openai/gpt-5.5",
      settings: { effort: "high" },
    });
  });

  /** TEST_SCENARIO: A schedule runs on both slots, as a chat start does: the
   * fire checks and carries the primary's settings with the subagent slot's
   * values the repository resolved. */
  it("fires on both slots of the schedule's pick", async () => {
    const checked: unknown[] = [];
    const schedule = makeSchedule(
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      true,
      {
        harness: "codex",
        model: "openai/gpt-5.5",
        settings: { effort: "high" },
      },
    );
    const subagent = {
      "platformSubagent.harness": "pi",
      "platformSubagent.model": "cb/haiku",
    };
    const { runner, payloads } = makeDeps({
      schedule: { ...schedule, subagentSettings: subagent },
      validateSessionChoices: async (_agentId, choices) => {
        checked.push(choices);
        return undefined;
      },
      firePair: async () => ({
        harness: "codex",
        provider: "oai",
        model: "openai/gpt-5.5",
      }),
    });
    await runner.buildFireHandler()(
      SCHEDULE_ID,
      new Date("2026-06-12T10:30:00Z"),
    );
    const both = { effort: "high", ...subagent };
    expect(checked).toEqual([{ harness: "codex", settings: both }]);
    expect(payloads[0]).toMatchObject({ settings: both });
  });

  /** TEST_SCENARIO: Since the schedule was saved the agent lost the provider
   * its model names. A fire is not a save, so its checked choices carry the
   * pair it resolved rather than the stale model, and the occurrence runs on
   * the fallback instead of refusing every time. */
  it("fires on the fallback when the schedule's model lost its provider", async () => {
    const checked: { model?: string; fire?: string | null }[] = [];
    const { runner, payloads, fires } = makeDeps({
      choices: { model: "cb/rits/deepseek-ai/DeepSeek-V4.1-Flash-1017" },
      validateSessionChoices: async (_agentId, choices, fire) => {
        checked.push({ model: choices.model, fire: fire?.model });
        return choices.model === undefined
          ? undefined
          : "this agent holds no cb provider";
      },
      firePair: async () => ({
        harness: "claude-code",
        provider: "anth",
        model: "anthropic/claude-opus-5-5",
      }),
    });
    await runner.buildFireHandler()(
      SCHEDULE_ID,
      new Date("2026-06-12T10:30:00Z"),
    );
    expect(checked).toEqual([]);
    expect(payloads[0]).toMatchObject({
      provider: "anth",
      model: "anthropic/claude-opus-5-5",
    });
    expect(fires[0]?.result).toBe("success");
  });

  /** TEST_SCENARIO: A refusal happens before the trigger is committed, so the
   * occurrence runs nothing. It records the reason and arms the next
   * occurrence, leaving the last-run stamp where it was — a stamp that moves
   * makes a refused schedule look alive and says work happened when it did
   * not. */
  it("records a refused fire without moving the last run", async () => {
    const { runner, fires, stampedResults, enqueued, events, lastRun } =
      makeDeps({
        lastRun: "2026-06-12T09:00:00.000Z",
        choices: { harness: "codex" },
        validateSessionChoices: async () =>
          "this agent holds no openai provider",
      });

    await expect(
      runner.buildFireHandler()(SCHEDULE_ID, new Date("2026-06-12T10:30:00Z")),
    ).rejects.toThrow(/holds no openai provider/);

    expect(fires).toEqual([]);
    expect(lastRun()).toBe("2026-06-12T09:00:00.000Z");
    expect(stampedResults).toEqual([
      {
        result: "this agent holds no openai provider",
        nextRun: new Date("2026-06-12T11:00:00Z"),
      },
    ]);
    expect(enqueued).toEqual([new Date("2026-06-12T11:00:00Z")]);
    expect(events).toEqual([]);
  });

  /** TEST_SCENARIO: the payload's lastRunAt is the Precheck's "anything new
   * since last time?" baseline: an older stamp makes the check look again, a
   * newer one makes it skip the window. A refused fire must leave that
   * baseline on the last run that happened. */
  it("keeps the Precheck's baseline on the last run that happened", async () => {
    let refusal: string | undefined = "this agent holds no openai provider";
    const { runner, payloads } = makeDeps({
      precheck: "test -f /tmp/ready",
      lastRun: "2026-06-12T09:00:00.000Z",
      choices: { harness: "codex" },
      validateSessionChoices: async () => refusal,
      firePair: async () => ({
        harness: "codex",
        provider: "conn-oai",
        model: "openai/gpt-5.5",
      }),
    });
    const fire = runner.buildFireHandler();

    await expect(
      fire(SCHEDULE_ID, new Date("2026-06-12T10:30:00Z")),
    ).rejects.toThrow(/holds no openai provider/);
    refusal = undefined;
    await fire(SCHEDULE_ID, new Date("2026-06-12T11:30:00Z"));

    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toMatchObject({
      lastRunAt: "2026-06-12T09:00:00.000Z",
    });
  });
});

describe("scheduler-runner fire", () => {
  // TEST_SCENARIO: a disabled agent does nothing, so a recurring fire neither commits a trigger nor wakes it; the occurrence is skipped, not queued for later, with a reason the schedules page shows, and the next one is armed for when the agent is enabled again. A skipped fire never ran, so it leaves the last-run stamp on the run that did.
  it("skips the occurrence while the agent is disabled", async () => {
    const { runner, calls, stampedResults, enqueued, lastRun } = makeDeps({
      agentDisabled: true,
      lastRun: "2026-06-12T09:00:00.000Z",
    });

    await runner.buildFireHandler()(
      SCHEDULE_ID,
      new Date("2026-06-12T10:30:00Z"),
    );

    expect(calls).toEqual([]);
    expect(stampedResults).toEqual([
      {
        result: "skipped: agent disabled",
        nextRun: new Date("2026-06-12T11:00:00Z"),
      },
    ]);
    expect(lastRun()).toBe("2026-06-12T09:00:00.000Z");
    expect(enqueued).toEqual([new Date("2026-06-12T11:00:00Z")]);
  });

  it("holds the occurrence while the agent has not finished onboarding, and keeps the cadence", async () => {
    const { runner, calls, stampedResults, enqueued } = makeDeps({
      onboardingPending: true,
    });

    await runner.buildFireHandler()(
      SCHEDULE_ID,
      new Date("2026-06-12T10:30:00Z"),
    );

    expect(calls).toEqual([]);
    expect(stampedResults).toEqual([
      {
        result: "held: onboarding not complete",
        nextRun: new Date("2026-06-12T11:00:00Z"),
      },
    ]);
    expect(enqueued).toEqual([new Date("2026-06-12T11:00:00Z")]);
  });

  it("fires normally once onboarding is complete", async () => {
    const { runner, calls } = makeDeps({ onboardingPending: false });

    await runner.buildFireHandler()(
      SCHEDULE_ID,
      new Date("2026-06-12T10:30:00Z"),
    );

    expect(calls).toContain(`wake:${AGENT_ID}`);
  });

  it("commits the trigger event, then pokes the agent awake", async () => {
    const { runner, calls, fires } = makeDeps();

    await runner.buildFireHandler()(
      SCHEDULE_ID,
      new Date("2026-06-12T10:30:00Z"),
    );

    expect(calls).toEqual([
      `bump:${AGENT_ID}`,
      `enqueue:${AGENT_ID}`,
      `wake:${AGENT_ID}`,
    ]);
    expect(fires).toHaveLength(1);
    expect(fires[0]!.result).toBe("success");
  });

  // TEST_SCENARIO: the delivery worker can settle the event before the fire returns; delivering must already be there for the settle listener to replace.
  it("records a one-time fire as delivering in the transaction that commits its event", async () => {
    const { runner, calls, fires, events, lastRun } = makeDeps({ once: true });
    const firedAt = new Date("2026-06-12T10:29:00Z");

    await runner.buildFireHandler()(SCHEDULE_ID, firedAt);

    expect(calls).toEqual([
      "begin",
      "record:delivering",
      `bump:${AGENT_ID}`,
      "commit",
      `enqueue:${AGENT_ID}`,
      `wake:${AGENT_ID}`,
    ]);
    expect(fires).toEqual([{ result: "delivering", nextRun: null }]);
    expect(events).toEqual([`${SCHEDULE_ID}:${firedAt.getTime()}`]);
    expect(lastRun()).toBe("2026-06-12T10:29:00.000Z");
  });

  // TEST_SCENARIO: a one-time task tied to a Session fires with that Session as stored and the schedule's name: by its id, or, for a schedule stored before ids, by the reference the runtime still resolves.
  it("fires a one-time task with the Session it is tied to, by id or by a stored reference", async () => {
    for (const origin of [
      { sessionId: "sess-1", mode: "continue" as const },
      { sessionRef: "ref-1", mode: "report" as const },
    ]) {
      const { runner, payloads } = makeDeps({
        once: true,
        schedule: {
          ...ONCE_SCHEDULE,
          spec: { ...ONCE_SCHEDULE.spec, type: "once", origin } as never,
        },
      });
      await runner.buildFireHandler()(
        SCHEDULE_ID,
        new Date("2026-06-12T10:29:00Z"),
      );
      expect(payloads[0]).toMatchObject({
        once: true,
        origin: { ...origin, name: "once" },
      });
    }
  });

  // TEST_SCENARIO: a one-time task due while its agent is disabled is recorded missed, as a task past its window is, and neither commits a trigger nor wakes the agent.
  it("misses a one-time fire while the agent is disabled", async () => {
    const { runner, calls, fires } = makeDeps({
      once: true,
      agentDisabled: true,
    });

    await runner.buildFireHandler()(
      SCHEDULE_ID,
      new Date("2026-06-12T10:30:00Z"),
    );

    expect(calls).toEqual([]);
    expect(fires).toEqual([{ result: "missed", nextRun: null }]);
  });

  // TEST_SCENARIO: once the event is committed the task will run when the Agent is Ready, so a poke that fails afterwards must not overwrite delivering with the error — the settle listener replaces delivering only, and a failed result would hide a task that ran.
  it("keeps a one-time fire delivering when the poke fails after the commit", async () => {
    const { runner, calls, fires } = makeDeps({
      once: true,
      wakeError: new Error("k8s api unreachable"),
    });

    await expect(
      runner.buildFireHandler()(
        SCHEDULE_ID,
        new Date("2026-06-12T10:30:00Z"),
        true,
      ),
    ).rejects.toThrow("k8s api unreachable");

    expect(calls).toContain(`bump:${AGENT_ID}`);
    expect(fires).toEqual([{ result: "delivering", nextRun: null }]);
  });

  // TEST_SCENARIO: a one-time fire's poke fails on the last attempt, and the event it committed settles afterwards. That is one fire, so usage must count it once and the audit must not keep a failure beside the success the machine reported: the outcome comes from the event alone, and a poke that fails after the commit leaves the fire delivering.
  it("reports one outcome for a one-time fire whose poke failed after its commit", async () => {
    const seen: string[] = [];
    const sub = events$()
      .pipe(ofType<ScheduleFired>(EventType.ScheduleFired))
      .subscribe((event) => seen.push(event.outcome));
    try {
      const { runner } = makeDeps({
        once: true,
        wakeError: new Error("k8s api unreachable"),
      });

      await expect(
        runner.buildFireHandler()(
          SCHEDULE_ID,
          new Date("2026-06-12T10:30:00Z"),
          true,
        ),
      ).rejects.toThrow("k8s api unreachable");
      expect(seen).toEqual([]);

      await runner.recordDelivery(SCHEDULE_ID, "settled");
      expect(seen).toEqual(["success"]);
    } finally {
      sub.unsubscribe();
    }
  });

  // TEST_SCENARIO: a retry after a failed poke finds the fire already delivering; it owes the Agent only the poke, and a fire that settled or was missed meanwhile is dropped.
  it("re-pokes a committed one-time fire and drops a finished one", async () => {
    const committed = makeDeps({ once: true, onceResult: "delivering" });
    await committed.runner.buildFireHandler()(
      SCHEDULE_ID,
      new Date("2026-06-12T10:30:00Z"),
    );
    expect(committed.calls).toEqual([
      `enqueue:${AGENT_ID}`,
      `wake:${AGENT_ID}`,
    ]);
    expect(committed.fires).toEqual([]);

    const finished = makeDeps({ once: true, onceResult: "success" });
    await finished.runner.buildFireHandler()(
      SCHEDULE_ID,
      new Date("2026-06-12T10:30:00Z"),
    );
    expect(finished.calls).toEqual([]);
    expect(finished.fires).toEqual([]);
  });

  // TEST_SCENARIO: a one-time fire's result comes from runtime delivery, not from the pod — a settled event is success, an expired one is missed, and each replaces delivering only.
  it("resolves a one-time fire from its event's lifecycle", async () => {
    const { runner, replaced } = makeDeps({
      once: true,
      onceResult: "delivering",
    });

    await runner.recordDelivery(SCHEDULE_ID, "settled");
    await runner.recordDelivery(SCHEDULE_ID, "expired");

    expect(replaced).toEqual([
      { expected: "delivering", next: "success" },
      { expected: "delivering", next: "missed" },
    ]);
  });

  // TEST_SCENARIO: a one-time fire's result is written after its event's dispatch receipt, in a second write, so a pod that stops between the two leaves the row delivering for good. The reconcile pass reads that the event was dispatched, settles the row it left, and sends no new fire.
  it("settles a fire left delivering once its trigger was dispatched", async () => {
    const { runner, replaced, asked, events, enqueued } = makeDeps({
      once: true,
      onceResult: "delivering",
      triggerDelivery: "dispatched",
    });

    await runner.restoreAll();

    expect(asked).toEqual([`${SCHEDULE_ID}:${new Date(WAKE_STAMP).getTime()}`]);
    expect(replaced).toEqual([{ expected: "delivering", next: "success" }]);
    expect(events).toEqual([]);
    expect(enqueued).toEqual([]);
  });

  // TEST_SCENARIO: an Agent asleep through its fire still holds the event, and an undispatched event is no evidence that the task ran: the row stays delivering, and the expired-event sweep owns the missed outcome.
  it("leaves a fire delivering whose trigger was never dispatched", async () => {
    const { runner, replaced } = makeDeps({
      once: true,
      onceResult: "delivering",
      triggerDelivery: "not-dispatched",
    });

    await runner.restoreAll();

    expect(replaced).toEqual([]);
  });

  // TEST_SCENARIO: the reconcile pass reads and writes one row at a time, so a row whose write fails must not stop the others from being restored.
  it("keeps restoring the other schedules when a delivering row fails", async () => {
    const { runner, replaced, ensured } = makeDeps({
      once: true,
      onceResult: "delivering",
      triggerDelivery: new Error("postgres is down"),
    });

    await runner.restoreAll();

    expect(replaced).toEqual([]);
    expect(ensured).toHaveLength(1);
    expect(ensured[0]!.toISOString()).toBe("2026-06-12T11:00:00.000Z");
  });

  // TEST_SCENARIO: a one-time fire settles as success, and its turn then dies — the machine went down mid-run. The failure report arrives after the settle, so it must still replace that success with the reason; and it must leave the fire's own moment alone, since the task fired when it fired, not when its failure was reported.
  it("applies a one-time fire's late failure report to a fire that settled", async () => {
    const { runner, wrote } = makeDeps({
      once: true,
      onceResult: "delivering",
    });

    await runner.recordDelivery(SCHEDULE_ID, "settled");
    await runner.recordOnceFailure(
      SCHEDULE_ID,
      "the harness exited (signal SIGKILL) mid-turn",
    );

    expect(wrote).toEqual([
      {
        lastFiredResult: "the harness exited (signal SIGKILL) mid-turn",
        nextRun: null,
      },
    ]);
  });

  // TEST_SCENARIO: a one-time fire's outcome reaches usage, the audit log and the activity feed only once its event settles on the machine — a fire committed for a sleeping Agent has not run yet, and recording it success then is what told an owner their task had run when it had not. An undelivered fire reports failure.
  it("reports a one-time fire's outcome from delivery, not from the commit", async () => {
    const seen: string[] = [];
    const sub = events$()
      .pipe(ofType<ScheduleFired>(EventType.ScheduleFired))
      .subscribe((event) => seen.push(event.outcome));
    try {
      const { runner } = makeDeps({ once: true });
      await runner.buildFireHandler()(
        SCHEDULE_ID,
        new Date("2026-06-12T10:30:00Z"),
      );
      expect(seen).toEqual([]);

      await runner.recordDelivery(SCHEDULE_ID, "settled");
      await runner.recordDelivery(SCHEDULE_ID, "expired");
      expect(seen).toEqual(["success", "failure"]);
    } finally {
      sub.unsubscribe();
    }
  });

  // TEST_SCENARIO: a redelivered fire must mint the same event id — BullMQ is at-least-once, and only a fireAt-derived id lets the agent dedup the rerun.
  it("derives the trigger event id from the job's fireAt, not the wall clock", async () => {
    const { runner, events } = makeDeps();

    await runner.buildFireHandler()(
      SCHEDULE_ID,
      new Date("2026-06-12T10:00:00Z"),
    );
    await runner.buildFireHandler()(
      SCHEDULE_ID,
      new Date("2026-06-12T10:00:00Z"),
    );

    expect(events).toHaveLength(2);
    expect(events[0]!).toBe(events[1]!);
    expect(events[0]!).toBe(
      `${SCHEDULE_ID}:${Date.parse("2026-06-12T10:00:00Z")}`,
    );
  });

  // TEST_SCENARIO: an hourly schedule fires at 10:30; the trigger expires at the 11:00 occurrence rather than after the one-hour TTL, so a fire the agent never received is superseded by the next one instead of piling up into a backlog that replays when the agent comes back.
  it("expires a fire at the schedule's next occurrence", async () => {
    const { runner, expiries } = makeDeps();

    await runner.buildFireHandler()(
      SCHEDULE_ID,
      new Date("2026-06-12T10:30:00Z"),
    );

    expect(expiries).toHaveLength(1);
    expect(expiries[0]!.toISOString()).toBe("2026-06-12T11:00:00.000Z");
  });

  // TEST_SCENARIO: a daily schedule's next occurrence is further away than the trigger TTL, so the TTL still caps how stale a fire can land.
  it("caps a fire's expiry at the trigger TTL when the next occurrence is far", async () => {
    const { runner, expiries } = makeDeps({ cron: "0 9 * * *" });

    await runner.buildFireHandler()(
      SCHEDULE_ID,
      new Date("2026-06-12T10:30:00Z"),
    );

    expect(expiries[0]!.toISOString()).toBe("2026-06-12T11:30:00.000Z");
  });

  // TEST_SCENARIO: a failed fire with BullMQ attempts left must rethrow before any re-arm bookkeeping — the retry then repeats only the delivery attempt, and nextRun stays on the due occurrence so the retry and the reconcile sweep both target that same occurrence.
  it("records a failed fire against its own occurrence and rethrows without re-arming", async () => {
    const { runner, calls, fires, enqueued } = makeDeps({
      wakeError: new Error("k8s api unreachable"),
    });

    await expect(
      runner.buildFireHandler()(
        SCHEDULE_ID,
        new Date("2026-06-12T10:30:00Z"),
        false,
      ),
    ).rejects.toThrow("k8s api unreachable");

    expect(calls).toContain(`bump:${AGENT_ID}`);
    expect(fires).toHaveLength(1);
    expect(fires[0]!.result).toContain("k8s api unreachable");
    expect(fires[0]!.nextRun?.toISOString()).toBe("2026-06-12T10:30:00.000Z");
    expect(enqueued).toHaveLength(0);
  });

  // TEST_SCENARIO: once BullMQ's attempts are spent, the schedule must move on. Leaving nextRun on the dead occurrence makes the reconcile sweep revive the same failed job forever, so an hourly schedule whose agent was deleted never reaches 11:00 and looks enabled while being silently dead.
  it("advances to the next occurrence when the last attempt fails", async () => {
    const { runner, fires, enqueued } = makeDeps({
      storedNextRun: "2026-06-12T10:00:00.000Z",
      wakeError: new Error("agent is gone"),
    });

    await expect(
      runner.buildFireHandler()(
        SCHEDULE_ID,
        new Date("2026-06-12T10:00:00Z"),
        true,
      ),
    ).rejects.toThrow("agent is gone");

    expect(fires[0]!.result).toContain("agent is gone");
    expect(fires[0]!.nextRun?.toISOString()).toBe("2026-06-12T11:00:00.000Z");
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]!.toISOString()).toBe("2026-06-12T11:00:00.000Z");
  });

  // TEST_SCENARIO: BullMQ runs a failing fire up to three times; the owner must get one failure record, not one per attempt.
  it("emits ScheduleFired(failure) once, on the terminal attempt", async () => {
    const seen: string[] = [];
    const sub = events$()
      .pipe(ofType<ScheduleFired>(EventType.ScheduleFired))
      .subscribe((event) => seen.push(event.outcome));
    try {
      const { runner } = makeDeps({ wakeError: new Error("agent is gone") });
      const fire = runner.buildFireHandler();
      const at = new Date("2026-06-12T10:00:00Z");

      await expect(fire(SCHEDULE_ID, at, false)).rejects.toThrow();
      await expect(fire(SCHEDULE_ID, at, false)).rejects.toThrow();
      await expect(fire(SCHEDULE_ID, at, true)).rejects.toThrow();

      expect(seen).toEqual(["failure"]);
    } finally {
      sub.unsubscribe();
    }
  });

  /** TEST_SCENARIO: an owner's edit can land while a fire waits on the wake,
   * even at the moment the fire writes, and the edit arms its own next run.
   * The occurrence the fire derived from the older schedule must not replace
   * that time nor its job, and the run the fire completed is still recorded. */
  it("keeps the edited next run and records the fire it overtook", async () => {
    const edited = "2026-06-12T12:00:00.000Z";
    const deps = makeDeps({
      editDuringWrite: () => {
        deps.setNextRun(edited);
      },
    });

    await deps.runner.buildFireHandler()(
      SCHEDULE_ID,
      new Date("2026-06-12T10:30:00Z"),
    );

    expect(deps.nextRun()).toBe(edited);
    expect(deps.stampedFires).toEqual(["success"]);
    expect(deps.fires).toEqual([]);
    expect(deps.nextRuns).toEqual([]);
    expect(deps.enqueued).toEqual([]);
    expect(deps.events).toHaveLength(1);
  });

  /** TEST_SCENARIO: a fire whose wake is slow can finish after a later
   * occurrence already ran. Its own occurrence is history then, so it changes
   * neither the next run nor the record of the run that came after it. */
  it("does not record an occurrence a later one overtook", async () => {
    const deps = makeDeps({
      now: new Date("2026-06-12T10:00:00Z"),
      storedNextRun: "2026-06-12T10:00:00.000Z",
    });
    const fire = deps.runner.buildFireHandler();
    await fire(SCHEDULE_ID, new Date("2026-06-12T10:00:00Z"));

    deps.setNow(new Date("2026-06-12T11:00:05Z"));
    await fire(SCHEDULE_ID, new Date("2026-06-12T11:00:00Z"));

    deps.setNow(new Date("2026-06-12T11:05:00Z"));
    await fire(SCHEDULE_ID, new Date("2026-06-12T10:00:00Z"));

    expect(deps.lastRun()).toBe("2026-06-12T11:00:05.000Z");
    expect(deps.stampedFires).toEqual([]);
    expect(deps.fires).toEqual([
      { result: "success", nextRun: new Date("2026-06-12T11:00:00Z") },
      { result: "success", nextRun: new Date("2026-06-12T12:00:00Z") },
    ]);
    expect(deps.nextRun()).toBe("2026-06-12T12:00:00.000Z");
  });

  /** TEST_SCENARIO: a held occurrence arms the time after it, so a fire that
   * finished while that write failed would leave the row on an occurrence
   * nothing is queued for. The failure reaches BullMQ, which retries it. */
  it("fails the fire rather than arming a hold it could not record", async () => {
    const { runner, enqueued, stampedResults } = makeDeps({
      onboardingPending: true,
      writeError: new Error("postgres unreachable"),
    });

    await expect(
      runner.buildFireHandler()(SCHEDULE_ID, new Date("2026-06-12T10:30:00Z")),
    ).rejects.toThrow("postgres unreachable");

    expect(enqueued).toEqual([]);
    expect(stampedResults).toEqual([]);
  });

  // TEST_SCENARIO: a successful fire re-arms the next occurrence exactly once.
  it("re-arms the next occurrence after a successful fire", async () => {
    const { runner, fires, enqueued } = makeDeps();

    await runner.buildFireHandler()(
      SCHEDULE_ID,
      new Date("2026-06-12T10:30:00Z"),
    );

    expect(fires[0]!.result).toBe("success");
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]!.toISOString()).toBe("2026-06-12T11:00:00.000Z");
  });

  // TEST_SCENARIO: concurrent replica boots must converge on the stored nextRun — clock-derived fire times give each replica its own jobId and a duplicate trigger.
  it("restoreAll reuses a stored future nextRun instead of recomputing", async () => {
    const stored = "2026-06-12T10:45:00.000Z";
    const { runner, enqueued, ensured } = makeDeps({ storedNextRun: stored });

    await runner.restoreAll();

    expect(ensured).toHaveLength(1);
    expect(ensured[0]!.toISOString()).toBe(stored);
    expect(enqueued).toHaveLength(0);
  });

  // TEST_SCENARIO: a replica booting mid-deploy while a fire is due must not skip to the next occurrence — the due fire runs late rather than never.
  it("restoreAll keeps an overdue stored nextRun instead of skipping past it", async () => {
    const stored = "2026-06-12T10:00:00.000Z";
    const { runner, ensured } = makeDeps({ storedNextRun: stored });

    await runner.restoreAll();

    expect(ensured).toHaveLength(1);
    expect(ensured[0]!.toISOString()).toBe(stored);
  });
});

describe("scheduler-runner precheck", () => {
  // TEST_SCENARIO: the pod decides the verdict, so the fire's payload must carry everything the Precheck will ask for.
  it("carries the precheck, the occurrence and the last run into the fire payload", async () => {
    const { runner, payloads } = makeDeps({
      precheck:
        "git fetch -q && git log --oneline HEAD..origin/main | grep -q .",
      lastRun: "2026-06-12T09:00:00.000Z",
    });

    await runner.buildFireHandler()(
      SCHEDULE_ID,
      new Date("2026-06-12T10:30:00Z"),
    );

    expect(payloads[0]).toMatchObject({
      precheck:
        "git fetch -q && git log --oneline HEAD..origin/main | grep -q .",
      fireAt: "2026-06-12T10:30:00.000Z",
      lastRunAt: "2026-06-12T09:00:00.000Z",
    });
  });

  // TEST_SCENARIO: a Declined Fire already woke the Agent, so leaving the poke's stamp standing would hold a frequent Precheck's Agent awake forever.
  it("a declined report restores the activity stamp the poke wrote", async () => {
    const { runner, patches, restored } = makeDeps({
      precheck: "test -f /tmp/ready",
    });
    const fireAt = new Date("2026-06-12T10:30:00Z");

    await runner.buildFireHandler()(SCHEDULE_ID, fireAt);
    await runner.reportFire({
      scheduleId: SCHEDULE_ID,
      eventId: `${SCHEDULE_ID}:${fireAt.getTime()}`,
      ranPrecheck: "test -f /tmp/ready",
      outcome: "declined",
    });

    expect(patches).toHaveLength(1);
    expect(restored).toEqual([
      { previous: "2026-06-12T09:00:00.000Z", written: WAKE_STAMP },
    ]);
  });

  // TEST_SCENARIO: claiming a run at send time would make a Schedule that declines every occurrence read like one that succeeds.
  it("a prechecked fire arms the next occurrence without claiming a run", async () => {
    const { runner, fires, enqueued } = makeDeps({ precheck: "true" });

    await runner.buildFireHandler()(
      SCHEDULE_ID,
      new Date("2026-06-12T10:30:00Z"),
    );

    expect(fires).toHaveLength(0);
    expect(enqueued).toHaveLength(1);
  });

  // TEST_SCENARIO: a fire that commits is a schedule working again, so the refusal it showed before must go — a prechecked fire writes no result of its own, and a failure left standing reads as a schedule that is still broken.
  it("clears a refused fire's reason once a fire commits", async () => {
    const { runner, stampedResults, enqueued } = makeDeps({
      precheck: "true",
      lastResult: "this agent holds no openai provider",
    });

    await runner.buildFireHandler()(
      SCHEDULE_ID,
      new Date("2026-06-12T10:30:00Z"),
    );

    expect(stampedResults).toEqual([
      { result: null, nextRun: new Date("2026-06-12T11:00:00Z") },
    ]);
    expect(enqueued).toEqual([new Date("2026-06-12T11:00:00Z")]);
  });

  // TEST_SCENARIO: the precheck decides the outcome, so a result the runtime reported for the last run must survive the next fire arming.
  it("keeps the last run's result when a prechecked fire commits", async () => {
    const { runner, stampedResults, nextRuns } = makeDeps({
      precheck: "true",
      lastResult: "success",
    });

    await runner.buildFireHandler()(
      SCHEDULE_ID,
      new Date("2026-06-12T10:30:00Z"),
    );

    expect(stampedResults).toEqual([]);
    expect(nextRuns).toEqual([new Date("2026-06-12T11:00:00Z")]);
  });

  // TEST_SCENARIO: a decline says the check found nothing to do, which is the schedule working again — the refusal it showed before must not outlive the verdict.
  it("a decline clears a refusal it settles", async () => {
    const { runner, patches } = makeDeps({
      precheck: "true",
      lastResult: "this agent holds no openai provider",
    });

    await runner.reportFire({
      scheduleId: SCHEDULE_ID,
      eventId: `${SCHEDULE_ID}:0`,
      ranPrecheck: "true",
      outcome: "declined",
    });

    expect(patches[0]?.lastFiredResult).toBeNull();
  });

  // TEST_SCENARIO: the runner hands the verdict to the transition rather than deciding the columns itself.
  it("records a broken precheck's run through the status transition", async () => {
    const { runner, patches } = makeDeps({ precheck: "true" });

    await runner.reportFire({
      scheduleId: SCHEDULE_ID,
      eventId: `${SCHEDULE_ID}:0`,
      ranPrecheck: "true",
      outcome: "failed",
      detail: "precheck exited 127",
    });

    expect(patches[0]).toMatchObject({
      lastFiredAt: new Date("2026-06-12T10:30:00Z"),
      lastPrecheckError: "precheck exited 127",
      precheckFailedCount: { kind: "increment" },
    });
  });

  // TEST_SCENARIO: the check runs detached for minutes, so an owner can swap the command while one is in flight — and the old command's verdict must not be written against the new one, nor wipe what the new one already recorded.
  it("drops a verdict that describes a precheck the schedule no longer runs", async () => {
    const { runner, patches } = makeDeps({ precheck: "new.sh" });

    await runner.reportFire({
      scheduleId: SCHEDULE_ID,
      eventId: `${SCHEDULE_ID}:0`,
      ranPrecheck: "old.sh",
      outcome: "declined",
    });

    expect(patches).toHaveLength(0);
  });
});

describe("scheduler-runner runNow", () => {
  // TEST_SCENARIO: an on-demand run is the same fire, so a prechecked one that commits clears the refusal it settles just as an occurrence does — and still writes no next run, since trying a schedule out never moves the cadence.
  it("clears a refusal once a prechecked run-now commits", async () => {
    const { runner, stampedResults, stampedFires, nextRuns, enqueued } =
      makeDeps({
        precheck: "true",
        lastResult: "this agent holds no openai provider",
      });

    await expect(runner.runNow(SCHEDULE_ID)).resolves.toBe("started");

    expect(stampedResults).toEqual([{ result: null, nextRun: undefined }]);
    expect(stampedFires).toEqual([]);
    expect(nextRuns).toEqual([]);
    expect(enqueued).toEqual([]);
  });

  // TEST_SCENARIO: trying a Schedule out must not shift when it next fires — so an on-demand run writes no nextRun and arms no queue job, and the cadence the user was waiting for stays exactly where it was.
  it("delivers the fire without touching the cadence", async () => {
    const { runner, calls, nextRuns, enqueued } = makeDeps();

    await expect(runner.runNow(SCHEDULE_ID)).resolves.toBe("started");

    expect(calls).toEqual([
      `bump:${AGENT_ID}`,
      `enqueue:${AGENT_ID}`,
      `wake:${AGENT_ID}`,
    ]);
    expect(nextRuns).toEqual([]);
    expect(enqueued).toEqual([]);
  });

  // TEST_SCENARIO: the Agent dedups a redelivered fire by event id, so an on-demand fire must not reuse the id of the occurrence it happens to land in — that would make the Agent drop whichever of the two arrived second.
  it("mints an event id of its own rather than an occurrence's", async () => {
    const { runner, events } = makeDeps();
    const occurrence = new Date("2026-06-12T10:00:00Z");

    await runner.buildFireHandler()(SCHEDULE_ID, occurrence);
    await runner.runNow(SCHEDULE_ID);

    expect(events[1]).not.toBe(events[0]);
    expect(events[1]).toBe(`run:${SCHEDULE_ID}:${Date.parse(WAKE_STAMP)}`);
  });

  // TEST_SCENARIO: the Task is what the user is testing, so an on-demand fire carries the same payload a scheduled one does — the Agent's trigger handler cannot tell the two apart and picks the session mode and Precheck from it as usual.
  it("carries the same trigger payload a scheduled fire carries", async () => {
    const { runner, payloads } = makeDeps({
      precheck: "test -f /tmp/ready",
      lastRun: "2026-06-12T09:00:00.000Z",
    });

    await runner.runNow(SCHEDULE_ID);

    expect(payloads[0]).toMatchObject({
      scheduleId: SCHEDULE_ID,
      task: "do the thing",
      precheck: "test -f /tmp/ready",
      fireAt: WAKE_STAMP,
      lastRunAt: "2026-06-12T09:00:00.000Z",
    });
  });

  // TEST_SCENARIO: a paused Schedule is the one most likely to be under construction, and enabling it just to try it would move its next occurrence — the thing the action exists to avoid. So the disabled check that drops a scheduled fire does not apply here.
  it("runs a disabled schedule", async () => {
    const { runner, calls } = makeDeps({ enabled: false });

    await expect(runner.runNow(SCHEDULE_ID)).resolves.toBe("started");

    expect(calls).toContain(`bump:${AGENT_ID}`);
  });

  // TEST_SCENARIO: a run that happened is what the Precheck's "anything new since last time?" measures from, so an on-demand run stamps the last-run pair like any other run — otherwise the next Precheck is told work happened longer ago than it did and finds the same work twice.
  it("stamps the run as the last run when there is no precheck", async () => {
    const { runner, stampedFires, fires, nextRuns } = makeDeps();

    await runner.runNow(SCHEDULE_ID);

    expect(stampedFires).toEqual(["success"]);
    expect(fires).toEqual([]);
    expect(nextRuns).toEqual([]);
  });

  // TEST_SCENARIO: only the pod knows a Precheck's verdict, so claiming a run at send time would make an on-demand fire that declines read like one that ran — the same reason a scheduled prechecked fire records nothing until the report lands.
  it("leaves a prechecked run to its own verdict report", async () => {
    const { runner, patches, stampedFires } = makeDeps({
      precheck: "test -f /tmp/ready",
    });

    await runner.runNow(SCHEDULE_ID);

    expect(patches).toEqual([]);
    expect(stampedFires).toEqual([]);
  });

  // TEST_SCENARIO: the stamp the poke wrote is keyed by event id, so a declined on-demand run must restore activity the same way a declined occurrence does — otherwise trying a Schedule out holds its Agent awake.
  it("a declined on-demand run restores the activity stamp the poke wrote", async () => {
    const { runner, restored } = makeDeps({ precheck: "test -f /tmp/ready" });

    await runner.runNow(SCHEDULE_ID);
    await runner.reportFire({
      scheduleId: SCHEDULE_ID,
      eventId: `run:${SCHEDULE_ID}:${Date.parse(WAKE_STAMP)}`,
      ranPrecheck: "test -f /tmp/ready",
      outcome: "declined",
    });

    expect(restored).toEqual([
      { previous: "2026-06-12T09:00:00.000Z", written: WAKE_STAMP },
    ]);
  });

  // TEST_SCENARIO: a disabled agent runs nothing, so a run asked for by hand is refused with a reason rather than waking it.
  it("refuses while the agent is disabled", async () => {
    const { runner, calls } = makeDeps({ agentDisabled: true });

    await expect(runner.runNow(SCHEDULE_ID)).resolves.toBe("agent-disabled");

    expect(calls).toEqual([]);
  });

  // TEST_SCENARIO: an Agent from a Starter Kit whose onboarding has not finished cannot receive work yet. A scheduled fire is held silently because nobody is watching; here somebody is, so the refusal is reported instead of the fire vanishing.
  it("refuses while the agent has not finished onboarding", async () => {
    const { runner, calls } = makeDeps({ onboardingPending: true });

    await expect(runner.runNow(SCHEDULE_ID)).resolves.toBe(
      "onboarding-pending",
    );

    expect(calls).toEqual([]);
  });

  // TEST_SCENARIO: a fire that never committed is not a run, so it must leave the last-run record of the previous one standing — the user learns it failed from the error, not from a status the next Precheck would then measure from.
  it("records nothing when the outbox commit itself fails", async () => {
    const { runner, stampedFires, patches, fires, nextRuns } = makeDeps({
      bumpError: new Error("postgres unreachable"),
    });

    await expect(runner.runNow(SCHEDULE_ID)).rejects.toThrow(
      "postgres unreachable",
    );

    expect(stampedFires).toEqual([]);
    expect(patches).toEqual([]);
    expect(fires).toEqual([]);
    expect(nextRuns).toEqual([]);
  });

  // TEST_SCENARIO: once the event is committed the task runs when the Agent is Ready, so a poke that fails afterwards is still a run. Leaving it unstamped would make the next Precheck measure from the older stamp and re-cover a window this run already processed — the gap the scheduled path does not have, because its own failure path writes the stamp too.
  it("stamps the run when the poke fails after the commit, and reports the poke", async () => {
    const { runner, stampedFires, nextRuns } = makeDeps({
      wakeError: new Error("k8s api unreachable"),
    });

    await expect(runner.runNow(SCHEDULE_ID)).rejects.toThrow(
      "k8s api unreachable",
    );

    expect(stampedFires).toEqual(["k8s api unreachable"]);
    expect(nextRuns).toEqual([]);
  });

  // TEST_SCENARIO: the event is durable once the outbox commits and the cron sweep re-enqueues it, so an enqueue that fails afterwards is still a run and must be stamped like a failed poke.
  it("stamps the run when the enqueue fails after the commit", async () => {
    const { runner, stampedFires } = makeDeps({
      enqueueError: new Error("queue unreachable"),
    });

    await expect(runner.runNow(SCHEDULE_ID)).rejects.toThrow(
      "queue unreachable",
    );

    expect(stampedFires).toEqual(["queue unreachable"]);
  });

  // TEST_SCENARIO: a prechecked fire normally leaves the stamp to its verdict report, but a failed poke may mean no report ever arrives — so the failure is recorded against the fire rather than lost, exactly as a scheduled fire records its own.
  it("records a failed poke on a prechecked schedule too", async () => {
    const { runner, stampedFires } = makeDeps({
      precheck: "test -f /tmp/ready",
      wakeError: new Error("k8s api unreachable"),
    });

    await expect(runner.runNow(SCHEDULE_ID)).rejects.toThrow(
      "k8s api unreachable",
    );

    expect(stampedFires).toEqual(["k8s api unreachable"]);
  });

  // TEST_SCENARIO: the owner is watching this one, so a fire refused before its trigger is committed must reach them with the reason — a plain Error is redacted to "internal server error" on the way out, which is exactly the case where nobody can act on it.
  it("reports a refused fire with its reason", async () => {
    const { runner } = makeDeps({
      choices: { harness: "codex" },
      validateSessionChoices: async () => "this agent holds no openai provider",
    });

    await expect(runner.runNow(SCHEDULE_ID)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      message: "this agent holds no openai provider",
    });
  });

  // TEST_SCENARIO: the same reason has to arrive when the fire is refused because no granted provider can run the agent's harness at all.
  it("reports a fire with no provider for its harness by its reason", async () => {
    const { runner } = makeDeps({ firePair: async () => null });

    await expect(runner.runNow(SCHEDULE_ID)).rejects.toMatchObject({
      code: "PRECONDITION_FAILED",
      message: expect.stringMatching(/no model provider granted/),
    });
  });

  // TEST_SCENARIO: on a pre-router runtime with no harnesses list, resolveFirePair returns undefined; a migrated schedule whose stored qualified model matches the harness default omits the redundant model and fires cleanly instead of failing with PRECONDITION_FAILED.
  it("fires a migrated schedule matching the harness default on a pre-router runtime", async () => {
    const capabilities = { harnessConfig: true, modelRouter: false };
    const snapshotRepo = {
      read: async () => ({ model: "aws/claude-opus-4-8" }) as never,
      merge: async () => {},
      locked: (async (_agentId: string, work: (tx: never) => unknown) =>
        work({} as never)) as never,
    };
    const scheduleModelFor = createScheduleModelForFire({
      getCapabilities: async () => capabilities,
      snapshotRepo,
    });
    const validateSessionChoices = createSessionChoicesValidator({
      catalog: {
        default: "claude-code",
        harnesses: [],
        telemetryEnv: () => [],
      },
      pairRepo: {
        read: async () => null,
        grantedProviders: async () => [],
      },
      snapshotRepo,
      getCapabilities: async () => capabilities,
      ownerCatalog: async () => ({ providers: [] }),
      firePair: async () => undefined,
    });
    const { runner, payloads, fires } = makeDeps({
      choices: { model: "ibm/aws/claude-opus-4-8" },
      firePair: async () => undefined,
      scheduleModelFor,
      validateSessionChoices,
    });

    await runner.buildFireHandler()(
      SCHEDULE_ID,
      new Date("2026-06-12T10:30:00Z"),
    );

    expect(fires[0]?.result).toBe("success");
    expect(payloads[0]).not.toHaveProperty("model");
  });

  // TEST_SCENARIO: on a pre-router runtime with sessionModel: true and no harnesses list, a migrated schedule whose qualified model matches the snapshot model fires using the runtime's own unqualified spelling instead of failing or dropping the model.
  it("fires a migrated schedule with the snapshot spelling on a sessionModel pre-router runtime", async () => {
    const capabilities = {
      harnessConfig: true,
      sessionModel: true,
      modelRouter: false,
    };
    const snapshotRepo = {
      read: async () => ({ model: "aws/claude-opus-4-8" }) as never,
      merge: async () => {},
      locked: (async (_agentId: string, work: (tx: never) => unknown) =>
        work({} as never)) as never,
    };
    const scheduleModelFor = createScheduleModelForFire({
      getCapabilities: async () => capabilities,
      snapshotRepo,
    });
    const validateSessionChoices = createSessionChoicesValidator({
      catalog: {
        default: "claude-code",
        harnesses: [],
        telemetryEnv: () => [],
      },
      pairRepo: {
        read: async () => null,
        grantedProviders: async () => [],
      },
      snapshotRepo,
      getCapabilities: async () => capabilities,
      ownerCatalog: async () => ({ providers: [] }),
      firePair: async () => undefined,
    });
    const { runner, payloads, fires } = makeDeps({
      choices: { model: "ibm/aws/claude-opus-4-8" },
      firePair: async () => undefined,
      scheduleModelFor,
      validateSessionChoices,
    });

    await runner.buildFireHandler()(
      SCHEDULE_ID,
      new Date("2026-06-12T10:30:00Z"),
    );

    expect(fires[0]?.result).toBe("success");
    expect(payloads[0]).toMatchObject({ model: "aws/claude-opus-4-8" });
  });
});

describe("scheduler-runner fire: the trace of a fire", () => {
  let spans: InMemorySpanExporter;
  let tracerProvider: TracerProvider;

  beforeEach(() => {
    spans = new InMemorySpanExporter();
    context.setGlobalContextManager(new AsyncLocalStorageContextManager());
    tracerProvider = new TracerProvider({
      spanProcessors: [new SimpleSpanProcessor({ exporter: spans })],
    });
    trace.setGlobalTracerProvider(tracerProvider);
  });

  afterEach(async () => {
    await tracerProvider.shutdown();
    context.disable();
    trace.disable();
  });

  async function traceFire(deps: ReturnType<typeof makeDeps>) {
    await inBackgroundSpan("schedule.fire", {}, () =>
      deps.runner.buildFireHandler()(
        SCHEDULE_ID,
        new Date("2026-06-12T10:30:00Z"),
      ),
    ).catch(() => {});
    return spans.getFinishedSpans().at(-1)!.attributes;
  }

  /** TEST_SCENARIO: a fire that never reaches the agent still says why, so a
   *  held occurrence reads apart from a failed one. */
  it("records how each fire ended, from bounded values only", async () => {
    expect(await traceFire(makeDeps())).toMatchObject({
      "platform.schedule.type": "cron",
      "platform.schedule.mode": "fresh",
      "platform.schedule.precheck": false,
      "platform.schedule.outcome": "success",
    });
    expect(
      await traceFire(makeDeps({ bumpError: new Error("db down") })),
    ).toMatchObject({
      "platform.schedule.outcome": "failure",
      "platform.schedule.failure_stage": "commit",
    });
    expect(
      await traceFire(makeDeps({ wakeError: new Error("wake timed out") })),
    ).toMatchObject({
      "platform.schedule.outcome": "failure",
      "platform.schedule.failure_stage": "poke",
    });
    expect(await traceFire(makeDeps({ enabled: false }))).toMatchObject({
      "platform.schedule.outcome": "dropped",
    });
  });
});
