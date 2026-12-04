import { describe, it, expect } from "vitest";
import { getTableColumns } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pg-proxy";
import { schedules as schedulesTable, type Db } from "db";
import type { Schedule, ScheduleSpec } from "api-server-api";
import { createSchedulesService } from "../../modules/schedules/services/schedules-service.js";
import {
  createSchedulesRepository,
  type ScheduleScope,
  type SchedulesRepository,
} from "../../modules/schedules/infrastructure/schedules-repository.js";
import type {
  RunNowResult,
  SchedulerRunner,
} from "../../modules/schedules/services/scheduler-runner.js";
import type {
  ProfileResolver,
  ResolvedProfile,
} from "../../modules/profiles/index.js";

const OWNER = "owner-1";
const SCHEDULE_ID = "sched-1";
const RRULE = "FREQ=DAILY;BYHOUR=9;BYMINUTE=0;BYSECOND=0";
const TIMEZONE = "Europe/Prague";
const runs: ProfileResolver = async () =>
  ({
    unavailable: null,
    pair: {
      harness: "claude-code",
      provider: null,
      model: "cb/rits/deepseek-ai/DeepSeek-V4.1-Flash-1017",
      settings: { effort: "high" },
    },
  }) as unknown as ResolvedProfile;

function makeCurrent(
  sessionMode?: "continuous" | "fresh",
  precheck?: string,
): Schedule {
  const spec: ScheduleSpec = {
    version: "1",
    type: "rrule",
    rrule: RRULE,
    timezone: TIMEZONE,
    task: "do the thing",
    enabled: true,
    createdBy: "user",
    ...(sessionMode ? { sessionMode } : {}),
    ...(precheck ? { precheck } : {}),
  };
  return { id: SCHEDULE_ID, agentId: "agent-1", name: "daily", spec };
}

function makeDeps(
  current: Schedule,
  validateSessionChoices?: (
    agentId: string,
    choices: {
      harness?: string;
      model?: string;
      settings?: Record<string, string>;
    },
  ) => Promise<string | undefined>,
  resolveProfile: ProfileResolver = runs,
) {
  let savedSpec: ScheduleSpec | undefined;
  let cleared = 0;
  const repo = {
    async get(id: string) {
      return id === current.id ? current : null;
    },
    async updateName() {
      return current;
    },
    async updateSpec(_id: string, _owner: string, spec: ScheduleSpec) {
      savedSpec = spec;
      return { ...current, spec };
    },
    async clearPrecheckStatus() {
      cleared += 1;
    },
    async create(input: { spec: ScheduleSpec }) {
      savedSpec = input.spec;
      return { ...current, spec: input.spec };
    },
  } as unknown as SchedulesRepository;
  const runner = { async sync() {} } as unknown as SchedulerRunner;
  const service = createSchedulesService({
    repo,
    runner,
    owner: OWNER,
    agentBinding: "*",
    resolveProfile,
    ...(validateSessionChoices ? { validateSessionChoices } : {}),
  });
  return { service, getSavedSpec: () => savedSpec, getCleared: () => cleared };
}

const baseUpdate = {
  id: SCHEDULE_ID,
  name: "daily",
  rrule: RRULE,
  timezone: TIMEZONE,
  quietHours: [],
  task: "do the thing",
};

describe("updateRRule sessionMode", () => {
  it("clears sessionMode when switching from continuous to fresh", async () => {
    const { service, getSavedSpec } = makeDeps(makeCurrent("continuous"));

    await service.updateRRule({ ...baseUpdate, sessionMode: undefined });

    expect(getSavedSpec()?.sessionMode).toBeUndefined();
  });

  it("sets sessionMode when switching from fresh to continuous", async () => {
    const { service, getSavedSpec } = makeDeps(makeCurrent(undefined));

    await service.updateRRule({ ...baseUpdate, sessionMode: "continuous" });

    expect(getSavedSpec()?.sessionMode).toBe("continuous");
  });
});

describe("updateRRule on a cron schedule", () => {
  // TEST_SCENARIO: converting a cron schedule saves it as an RRULE, so the cron expression must not stay behind in the spec and every other setting must carry over.
  it("saves it as an RRULE without the cron expression", async () => {
    const cron: Schedule = {
      id: SCHEDULE_ID,
      agentId: "agent-1",
      name: "daily",
      spec: {
        version: "1",
        type: "cron",
        cron: "0 9 * * *",
        task: "do the thing",
        precheck: "check.sh",
        enabled: false,
        sessionMode: "continuous",
        createdBy: "user",
      },
    };
    const { service, getSavedSpec } = makeDeps(cron);

    await service.updateRRule({
      ...baseUpdate,
      timezone: "UTC",
      sessionMode: "continuous",
      precheck: "check.sh",
    });

    expect(getSavedSpec()).toEqual({
      version: "1",
      type: "rrule",
      rrule: RRULE,
      timezone: "UTC",
      task: "do the thing",
      precheck: "check.sh",
      enabled: false,
      sessionMode: "continuous",
      createdBy: "user",
    });
  });
});

describe("updateCron", () => {
  const cronSchedule = (): Schedule => ({
    id: SCHEDULE_ID,
    agentId: "agent-1",
    name: "daily",
    spec: {
      version: "1",
      type: "cron",
      cron: "0 9 * * *",
      task: "do the thing",
      precheck: "check.sh",
      enabled: false,
      sessionMode: "continuous",
      createdBy: "user",
    },
  });
  const cronUpdate = {
    id: SCHEDULE_ID,
    name: "weekdays",
    cron: "30 7 * * 1-5",
    task: "do the other thing",
  };

  // TEST_SCENARIO: a cron schedule stays a cron schedule when its owner edits it, so the new expression and fields land in the spec and its enabled state is kept.
  it("saves the new expression and fields on a cron schedule", async () => {
    const { service, getSavedSpec } = makeDeps(cronSchedule());

    await service.updateCron({
      ...cronUpdate,
      sessionMode: "continuous",
      precheck: null,
    });

    expect(getSavedSpec()).toEqual({
      version: "1",
      type: "cron",
      cron: "30 7 * * 1-5",
      task: "do the other thing",
      enabled: false,
      sessionMode: "continuous",
      createdBy: "user",
    });
  });

  it("refuses an expression cron can't read", async () => {
    const { service, getSavedSpec } = makeDeps(cronSchedule());

    await expect(
      service.updateCron({ ...cronUpdate, cron: "every day" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(getSavedSpec()).toBeUndefined();
  });

  // TEST_SCENARIO: a cron schedule carries the same session choices as any other, so an edit checks the harness, model and settings it ends up with and saves them.
  it("checks and saves a cron schedule's session choices", async () => {
    const checked: unknown[] = [];
    const { service, getSavedSpec } = makeDeps(cronSchedule(), async (_, c) => {
      checked.push(c);
      return undefined;
    });
    const choices = {
      harness: "codex",
      model: "openai/gpt-5.5",
      settings: { effort: "high" },
    };

    await service.updateCron({ ...cronUpdate, ...choices });

    expect(checked).toEqual([choices]);
    expect(getSavedSpec()).toMatchObject({ type: "cron", ...choices });
  });

  // TEST_SCENARIO: updateCron writes a cron expression, so it must not turn an RRULE schedule into a cron one.
  it("refuses an RRULE schedule", async () => {
    const { service, getSavedSpec } = makeDeps(makeCurrent());

    await expect(service.updateCron(cronUpdate)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(getSavedSpec()).toBeUndefined();
  });
});

describe("session choices on a schedule", () => {
  function makeCreateDeps(
    validateSessionChoices: (
      agentId: string,
      choices: {
        harness?: string;
        model?: string;
        settings?: Record<string, string>;
      },
    ) => Promise<string | undefined>,
  ) {
    let created:
      { agentId: string; owner: string; spec: ScheduleSpec } | undefined;
    const repo = {
      async create(input: {
        agentId: string;
        owner: string;
        name: string;
        spec: ScheduleSpec;
      }) {
        created = input;
        return {
          id: SCHEDULE_ID,
          agentId: input.agentId,
          name: input.name,
          spec: input.spec,
        };
      },
    } as unknown as SchedulesRepository;
    const runner = { async sync() {} } as unknown as SchedulerRunner;
    const service = createSchedulesService({
      repo,
      runner,
      owner: OWNER,
      agentBinding: "*",
      validateSessionChoices,
    });
    return { service, getCreated: () => created };
  }

  const choices = {
    harness: "codex",
    model: "openai/gpt-5.5",
    settings: { effort: "high" },
  };

  /** TEST_SCENARIO: The schedule names a harness, a qualified model and a
   * setting the validator accepts, so the spec carries all three for the
   * fire. */
  it("saves the harness, model and settings the validator accepts", async () => {
    const checked: unknown[] = [];
    const { service, getCreated } = makeCreateDeps(async (agentId, c) => {
      checked.push([agentId, c]);
      return undefined;
    });

    await service.createRRule({
      name: "daily",
      agentId: "agent-1",
      rrule: RRULE,
      timezone: TIMEZONE,
      task: "do the thing",
      ...choices,
    });

    expect(checked).toEqual([["agent-1", choices]]);
    expect(getCreated()?.spec).toMatchObject(choices);
  });

  /** TEST_SCENARIO: The validator refuses the model (the agent holds no such
   * provider), so the schedule is not saved and the reason reaches the
   * caller. */
  it("refuses a schedule with the validator's reason", async () => {
    const { service, getCreated } = makeCreateDeps(
      async () => "this agent holds no openai provider",
    );

    await expect(
      service.createCron({
        name: "hourly",
        agentId: "agent-1",
        cron: "0 * * * *",
        task: "do the thing",
        model: "openai/gpt-5.5",
      }),
    ).rejects.toThrow(/holds no openai provider/);
    expect(getCreated()).toBeUndefined();
  });

  /** TEST_SCENARIO: A one-time task that continues its session keeps that
   * session's choices, so naming any of them is refused before the validator
   * is asked. */
  it("refuses choices on a task that continues its session", async () => {
    const { service } = makeCreateDeps(async () => {
      throw new Error("the validator must not run");
    });

    await expect(
      service.createOnce(
        {
          name: "later",
          agentId: "agent-1",
          task: "check back",
          timezone: "UTC",
          settings: { effort: "high" },
        },
        "agent",
        { sessionRef: "sess-1", mode: "continue" },
      ),
    ).rejects.toThrow(/keeps that session's harness, model and settings/);
  });

  /** TEST_SCENARIO: A migration cleared this schedule's model and left a note.
   * The owner picks a model again on edit: the new choices are checked, saved,
   * and the note is gone. */
  it("drops the migration note once the model is chosen again", async () => {
    const current = makeCurrent();
    current.spec = { ...current.spec, migrationNote: "model cleared" };
    const { service, getSavedSpec } = makeDeps(current, async () => undefined);

    await service.updateRRule({ ...baseUpdate, model: "ibm/gpt-5.5" });

    expect(getSavedSpec()?.model).toBe("ibm/gpt-5.5");
    expect(getSavedSpec()?.migrationNote).toBeUndefined();
  });

  /** TEST_SCENARIO: An edit that keeps the choices as they were is not
   * re-validated, so a schedule whose provider went away can still be renamed
   * or retimed. */
  it("skips the validator when the choices are unchanged", async () => {
    const current = makeCurrent();
    current.spec = { ...current.spec, model: "ibm/gpt-5.5" };
    const { service, getSavedSpec } = makeDeps(current, async () => {
      throw new Error("the validator must not run");
    });

    await service.updateRRule({
      ...baseUpdate,
      task: "do the other thing",
      model: "ibm/gpt-5.5",
    });

    expect(getSavedSpec()?.task).toBe("do the other thing");
  });

  /** TEST_SCENARIO: An API caller changes only the harness of a schedule
   * that keeps its model: the validator sees the harness together with the
   * stored model, so a harness that cannot run it is refused instead of
   * saved for the fire to fail on. */
  it("validates the merged choices on a partial update", async () => {
    const current = makeCurrent();
    current.spec = { ...current.spec, model: "anthropic/claude-sonnet-5-5" };
    const seen: unknown[] = [];
    const { service } = makeDeps(current, async (_agentId, choices) => {
      seen.push(choices);
      return "the codex harness cannot run on anthropic";
    });

    await expect(
      service.updateRRule({ ...baseUpdate, harness: "codex" }),
    ).rejects.toThrow(/codex harness cannot run on anthropic/);
    expect(seen).toEqual([
      { harness: "codex", model: "anthropic/claude-sonnet-5-5" },
    ]);
  });
});

describe("createRRule createdBy", () => {
  function makeCreateDeps(actingAgent?: string) {
    let created:
      { agentId: string; owner: string; spec: ScheduleSpec } | undefined;
    const repo = {
      async create(input: {
        agentId: string;
        owner: string;
        name: string;
        spec: ScheduleSpec;
      }) {
        created = input;
        return {
          id: SCHEDULE_ID,
          agentId: input.agentId,
          name: input.name,
          spec: input.spec,
        };
      },
    } as unknown as SchedulesRepository;
    const runner = { async sync() {} } as unknown as SchedulerRunner;
    const service = createSchedulesService({
      repo,
      runner,
      owner: OWNER,
      agentBinding: "*",
      ...(actingAgent ? { actingAgent } : {}),
    });
    return { service, getCreated: () => created };
  }

  const baseCreate = {
    name: "daily",
    agentId: "agent-1",
    rrule: RRULE,
    timezone: TIMEZONE,
    task: "do the thing",
  };

  it("defaults to createdBy 'user' when omitted, like createCron", async () => {
    const { service, getCreated } = makeCreateDeps();

    await service.createRRule(baseCreate);

    expect(getCreated()?.spec.createdBy).toBe("user");
  });

  it("labels a schedule an agent registers on itself as createdBy 'agent'", async () => {
    const { service, getCreated } = makeCreateDeps();

    await service.createRRule(baseCreate, "agent");

    expect(getCreated()?.spec.createdBy).toBe("agent");
  });

  // TEST_SCENARIO: the service is made for a call with an Agent's own key, which names no creator in its calls. What it creates is the Agent's, as a schedule the Agent registers through its tool is.
  it("labels what an Agent's own key creates as createdBy 'agent'", async () => {
    const { service, getCreated } = makeCreateDeps("agent-1");

    await service.createRRule(baseCreate);

    expect(getCreated()?.spec.createdBy).toBe("agent");
  });
});

describe("listForOwner", () => {
  function makeListDeps(agentBinding: readonly string[] | "*") {
    const seen: { scope: ScheduleScope; opts?: { limit?: number } }[] = [];
    const repo = {
      async listForOwner(scope: ScheduleScope, opts?: { limit?: number }) {
        seen.push({ scope, opts });
        return [];
      },
    } as unknown as SchedulesRepository;
    const runner = { async sync() {} } as unknown as SchedulerRunner;
    return {
      service: createSchedulesService({
        repo,
        runner,
        owner: OWNER,
        agentBinding,
      }),
      seen,
    };
  }

  // TEST_SCENARIO: an owner-wide read is an authorization boundary a smoke test cannot cover.
  it("asks the repository only for the caller's own schedules", async () => {
    const { service, seen } = makeListDeps("*");

    await service.listForOwner();
    await service.listForOwner(5);

    const scope = { owner: OWNER, agents: "*" };
    expect(seen).toEqual([
      { scope, opts: {} },
      { scope, opts: { limit: 5 } },
    ]);
  });

  // TEST_SCENARIO: an agent-bound API key must not read schedules for agents it is refused on.
  // TEST_SCENARIO: the binding has to reach the query, or a limit applied first can hide the
  // TEST_SCENARIO: caller's own rows behind rows it is not allowed to see.
  it("narrows the query itself to an agent-bound caller's binding", async () => {
    const bound = makeListDeps(["agent-1"]);

    await bound.service.listForOwner(5);

    expect(bound.seen).toEqual([
      { scope: { owner: OWNER, agents: ["agent-1"] }, opts: { limit: 5 } },
    ]);
  });
});

describe("a caller bound to some Agents", () => {
  function makeBoundDeps() {
    const scopes: { call: string; scope: ScheduleScope }[] = [];
    const created: string[] = [];
    const asked =
      <T>(call: string, answer: T) =>
      async (_id: string, scope: ScheduleScope) => {
        scopes.push({ call, scope });
        return answer;
      };
    const repo = {
      list: asked("list", []),
      get: asked("get", null),
      updateName: asked("updateName", null),
      updateSpec: asked("updateSpec", null),
      delete: asked("delete", undefined),
      async create(input: { agentId: string }) {
        created.push(input.agentId);
        return makeCurrent(undefined);
      },
    } as unknown as SchedulesRepository;
    const cancelled: string[] = [];
    const runner = {
      async sync() {},
      async cancel(id: string) {
        cancelled.push(id);
      },
    } as unknown as SchedulerRunner;
    const service = createSchedulesService({
      repo,
      runner,
      owner: OWNER,
      agentBinding: ["agent-1"],
    });
    return { service, scopes, created, cancelled };
  }

  // TEST_SCENARIO: every read and change by id goes to the repository with the caller's owner and the Agents it is bound to, so the query itself keeps it to their schedules. A schedule of another Agent is then not found: nothing is written, and a delete leaves its queued fire alone.
  it("reads and changes schedules only within its binding", async () => {
    const { service, scopes, cancelled } = makeBoundDeps();

    await service.list("agent-2");
    expect(await service.get(SCHEDULE_ID)).toBeNull();
    expect(await service.updateRRule(baseUpdate)).toBeNull();
    expect(await service.toggle(SCHEDULE_ID, false)).toBeNull();
    await service.delete(SCHEDULE_ID);

    expect(scopes.map((s) => s.call)).toEqual([
      "list",
      "get",
      "get",
      "get",
      "get",
    ]);
    expect(cancelled).toEqual([]);
    expect(new Set(scopes.map((s) => JSON.stringify(s.scope)))).toEqual(
      new Set([JSON.stringify({ owner: OWNER, agents: ["agent-1"] })]),
    );
  });

  // TEST_SCENARIO: a new schedule names its Agent in the input, so the service refuses one for an Agent outside the binding before anything is checked or written.
  it("creates no schedule for an Agent outside its binding", async () => {
    const { service, created } = makeBoundDeps();
    const outside = {
      agentId: "agent-2",
      name: "daily",
      task: "do the thing",
    };
    const refusal = {
      code: "FORBIDDEN",
      message: "the caller does not reach agent agent-2",
    };

    await expect(
      service.createCron({ ...outside, cron: "0 9 * * *" }),
    ).rejects.toMatchObject(refusal);
    await expect(
      service.createRRule({
        ...outside,
        rrule: RRULE,
        timezone: TIMEZONE,
        quietHours: [],
      }),
    ).rejects.toMatchObject(refusal);
    await expect(
      service.createOnce({
        ...outside,
        at: "2099-01-01T09:00:00",
        timezone: TIMEZONE,
      }),
    ).rejects.toMatchObject(refusal);
    expect(created).toEqual([]);
  });
});

describe("updateRRule precheck status", () => {
  // TEST_SCENARIO: an error recorded against one command says nothing about another, so editing the precheck must drop what the old one produced.
  it("clears the recorded status when the precheck changes", async () => {
    const { service, getCleared } = makeDeps(makeCurrent(undefined, "old.sh"));

    await service.updateRRule({ ...baseUpdate, precheck: "new.sh" });

    expect(getCleared()).toBe(1);
  });

  // TEST_SCENARIO: an unchanged precheck keeps its history, or every unrelated edit would wipe the count the owner reads.
  it("keeps the status when the precheck is untouched", async () => {
    const { service, getCleared } = makeDeps(makeCurrent(undefined, "same.sh"));

    await service.updateRRule({ ...baseUpdate, precheck: "same.sh" });

    expect(getCleared()).toBe(0);
  });
});

// TEST_SCENARIO: an enabled schedule with no next run has stopped for good, so a read names why instead of leaving the owner a bare last result; the reason is derived on read, so a repaired and re-armed schedule shows none.
describe("stop reason", () => {
  function withRule(rrule: string, nextRun?: string): Schedule {
    const current = makeCurrent();
    return {
      ...current,
      spec: { ...current.spec, rrule } as ScheduleSpec,
      ...(nextRun ? { status: { nextRun } } : {}),
    };
  }

  it("names why an enabled schedule has no next run", async () => {
    const { service } = makeDeps(withRule("FREQ=DAILY;UNTIL=20200101T000000Z"));
    const schedule = await service.get(SCHEDULE_ID);
    expect(schedule?.status?.stopReason).toBe("it has no more occurrences");
  });

  it("names none for an armed schedule", async () => {
    const { service } = makeDeps(withRule(RRULE, "2026-10-01T07:00:00.000Z"));
    const schedule = await service.get(SCHEDULE_ID);
    expect(schedule?.status?.stopReason).toBeUndefined();
  });

  it("names none for a paused schedule", async () => {
    const current = withRule("FREQ=DAILY;UNTIL=20200101T000000Z");
    const { service } = makeDeps({
      ...current,
      spec: { ...current.spec, enabled: false },
    });
    const schedule = await service.get(SCHEDULE_ID);
    expect(schedule?.status?.stopReason).toBeUndefined();
  });
});

describe("runNow", () => {
  function makeRunNowDeps(opts?: { found?: boolean; outcome?: RunNowResult }) {
    const ran: string[] = [];
    const repo = {
      async get() {
        return opts?.found === false ? null : makeCurrent();
      },
    } as unknown as SchedulesRepository;
    const runner = {
      async runNow(id: string) {
        ran.push(id);
        return opts?.outcome ?? "started";
      },
    } as unknown as SchedulerRunner;
    return {
      service: createSchedulesService({
        repo,
        runner,
        owner: OWNER,
        agentBinding: "*",
      }),
      ran,
    };
  }

  // TEST_SCENARIO: the repository read is the ownership check — the runner takes a bare id, so a caller who does not own the schedule must be refused before it is reached.
  it("refuses a schedule the caller does not own", async () => {
    const { service, ran } = makeRunNowDeps({ found: false });

    await expect(service.runNow(SCHEDULE_ID)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(ran).toEqual([]);
  });

  it("asks the runner to fire the owned schedule", async () => {
    const { service, ran } = makeRunNowDeps();

    await service.runNow(SCHEDULE_ID);

    expect(ran).toEqual([SCHEDULE_ID]);
  });

  // TEST_SCENARIO: a scheduled fire on an Agent still onboarding is held with nobody watching; here a user asked for it, so the refusal has to reach them rather than reading as a run that started.
  it("reports a refused fire to the caller", async () => {
    const { service } = makeRunNowDeps({ outcome: "onboarding-pending" });

    await expect(service.runNow(SCHEDULE_ID)).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });
});

describe("toggle", () => {
  function makeToggleDeps() {
    let stored = makeCurrent();
    const armed: string[] = [];
    const repo = {
      async get() {
        return stored;
      },
      async updateSpec(_id: string, _owner: string, spec: ScheduleSpec) {
        stored = { ...stored, spec };
        return stored;
      },
    } as unknown as SchedulesRepository;
    const runner = {
      async sync(id: string) {
        armed.push(`sync ${id}`);
      },
      async cancel(id: string) {
        armed.push(`cancel ${id}`);
      },
    } as unknown as SchedulerRunner;
    return {
      service: createSchedulesService({
        repo,
        runner,
        owner: OWNER,
        agentBinding: "*",
      }),
      armed,
    };
  }

  // TEST_SCENARIO: a disable whose response was lost is re-sent by the user, or sent again from a second stale tab; the repeat must not re-enable the schedule.
  it("keeps a schedule disabled when the disable is sent twice", async () => {
    const { service, armed } = makeToggleDeps();

    await service.toggle(SCHEDULE_ID, false);
    const again = await service.toggle(SCHEDULE_ID, false);

    expect(again?.spec.enabled).toBe(false);
    expect(armed).toEqual([`cancel ${SCHEDULE_ID}`, `cancel ${SCHEDULE_ID}`]);
  });

  // TEST_SCENARIO: CLI releases that predate the target state send only the id, and must still pause and resume.
  it("flips the state when no target is sent", async () => {
    const { service } = makeToggleDeps();

    const paused = await service.toggle(SCHEDULE_ID);
    const resumed = await service.toggle(SCHEDULE_ID);

    expect([paused?.spec.enabled, resumed?.spec.enabled]).toEqual([
      false,
      true,
    ]);
  });
});

describe("a schedule's profile", () => {
  const profiled = (): Schedule => ({
    ...makeCurrent(),
    spec: {
      ...makeCurrent().spec,
      profile: "profile-1",
      harness: "claude-code",
      model: "cb/rits/deepseek-ai/DeepSeek-V4.1-Flash-1017",
    },
  });

  /* UNIT_BOUNDARY_DESCRIPTION: a profile whose lent sub-agent this agent cannot run, kept apart from its own availability (D193B). */
  const withLentSubagent = (
    subagentUnavailable: string | null,
    subagent: Record<string, string> | null = {
      "platformSubagent.harness": "claude-code",
      "platformSubagent.model": "anthropic/claude-haiku-5",
    },
  ): ProfileResolver =>
    (async () =>
      ({
        unavailable: null,
        pair: {
          harness: "claude-code",
          provider: null,
          model: "cb/rits/deepseek-ai/DeepSeek-V4.1-Flash-1017",
          settings: { effort: "high" },
        },
        subagent,
        subagentUnavailable,
        attachable: false,
      }) as unknown as ResolvedProfile) as ProfileResolver;

  const createOnCustom = {
    name: "daily",
    agentId: "agent-1",
    rrule: RRULE,
    timezone: TIMEZONE,
    task: "do the thing",
    harness: "claude-code",
    model: "cb/rits/deepseek-ai/DeepSeek-V4.1-Flash-1017",
  };

  const createOnProfile = {
    name: "daily",
    agentId: "agent-1",
    rrule: RRULE,
    timezone: TIMEZONE,
    task: "do the thing",
    profile: "profile-1",
  };

  /** TEST_SCENARIO: a new schedule is composed as its fires are, so one on a profile whose lent sub-agent cannot run is refused at save naming the reason rather than saving to fail every fire (D193B). */
  it("refuses a schedule whose profile lends a sub-agent that cannot run", async () => {
    const { service } = makeDeps(
      makeCurrent(),
      undefined,
      withLentSubagent(
        "Anthropic, its sub-agent's provider, isn't attached to this agent",
      ),
    );
    await expect(service.createRRule(createOnProfile)).rejects.toThrow(
      /its sub-agent's provider, isn't attached/,
    );
  });

  /** TEST_SCENARIO: the same profile saves fine with a sub-agent of the schedule's own, which replaces the lent one whole, and with a lent one the agent can run. */
  it("accepts a schedule whose own sub-agent replaces an unreachable lent one", async () => {
    const unavailable =
      "Anthropic, its sub-agent's provider, isn't attached to this agent";
    const own = {
      "platformSubagent.harness": "claude-code",
      "platformSubagent.model": "anthropic/claude-sonnet-5",
    };
    const replaced = makeDeps(
      makeCurrent(),
      undefined,
      withLentSubagent(unavailable),
    );
    await expect(
      replaced.service.createRRule({ ...createOnProfile, settings: own }),
    ).resolves.toMatchObject({
      spec: expect.objectContaining({ platformSubagentSettings: own }),
    });
    const runnable = makeDeps(makeCurrent(), undefined, withLentSubagent(null));
    await expect(
      runnable.service.createRRule(createOnProfile),
    ).resolves.toMatchObject({
      spec: expect.objectContaining({ profile: "profile-1" }),
    });
  });

  /** TEST_SCENARIO: a new schedule names a profile (D92 B), so the values a create also sent are not stored beside it. */
  it("records the profile a create names, and no values", async () => {
    let created: ScheduleSpec | undefined;
    const service = createSchedulesService({
      repo: {
        async create(input: { spec: ScheduleSpec }) {
          created = input.spec;
          return { ...makeCurrent(), spec: input.spec };
        },
        async get() {
          return null;
        },
      } as unknown as SchedulesRepository,
      runner: { async sync() {} } as unknown as SchedulerRunner,
      owner: OWNER,
      agentBinding: "*",
      resolveProfile: runs,
    });
    await service.createRRule({
      name: "daily",
      agentId: "agent-1",
      rrule: RRULE,
      timezone: TIMEZONE,
      task: "do the thing",
      profile: "profile-1",
      harness: "claude-code",
    });
    expect(created?.profile).toBe("profile-1");
    expect(created?.harness).toBeUndefined();
  });

  /** TEST_SCENARIO: a schedule keeps its subagent slot as a chat default does: a profile primary beside the subagent values its pick's settings carry, kept apart from the primary's settings; a named subagent profile replaces them, and a null one with no values lets the agent pick. */
  it("stores the subagent slot beside the primary", async () => {
    const own = {
      "platformSubagent.harness": "pi",
      "platformSubagent.model": "cb/haiku",
    };
    const { service, getSavedSpec } = makeDeps(profiled());
    await service.updateRRule({
      ...baseUpdate,
      profile: "profile-1",
      settings: own,
    });
    expect(getSavedSpec()).toMatchObject({
      profile: "profile-1",
      platformSubagentSettings: own,
    });
    expect(getSavedSpec()?.settings).toBeUndefined();
    await service.updateRRule({
      ...baseUpdate,
      profile: "profile-1",
      platformSubagentProfile: "profile-2",
    });
    expect(getSavedSpec()?.platformSubagentProfile).toBe("profile-2");
    expect(getSavedSpec()?.platformSubagentSettings).toBeUndefined();
    await service.updateRRule({
      ...baseUpdate,
      harness: "codex",
      model: "openai/gpt-5.5",
      settings: { effort: "high", ...own },
      platformSubagentProfile: null,
    });
    expect(getSavedSpec()).toMatchObject({
      settings: { effort: "high" },
      platformSubagentSettings: own,
    });
  });

  /** TEST_SCENARIO: a custom schedule keeps its native subagent values where they belong, in the primary's settings, while the slot holds the platform keys alone (D193B). */
  it("stores a custom schedule's native subagent beside its platform slot", async () => {
    const { service, getSavedSpec } = makeDeps(makeCurrent());
    await service.createRRule({
      ...createOnCustom,
      settings: {
        subagentModel: "anthropic/claude-sonnet-5",
        "platformSubagent.harness": "claude-code",
        "platformSubagent.model": "anthropic/claude-sonnet-5",
      },
    });
    expect(getSavedSpec()).toMatchObject({
      harness: "claude-code",
      settings: { subagentModel: "anthropic/claude-sonnet-5" },
      platformSubagentSettings: {
        "platformSubagent.harness": "claude-code",
        "platformSubagent.model": "anthropic/claude-sonnet-5",
      },
    });
  });

  /** TEST_SCENARIO: a row written before the split keeps its subagent values inline in its settings; an unrelated edit moves them to the slot rather than dropping them. */
  it("keeps a legacy inline subagent through an unrelated edit", async () => {
    const own = {
      "platformSubagent.harness": "pi",
      "platformSubagent.model": "cb/haiku",
    };
    const legacy: Schedule = {
      ...makeCurrent(),
      spec: {
        ...makeCurrent().spec,
        harness: "codex",
        model: "openai/gpt-5.5",
        settings: { effort: "high", ...own },
      },
    };
    const { service, getSavedSpec } = makeDeps(legacy);
    await service.updateRRule({ ...baseUpdate, task: "another thing" });
    expect(getSavedSpec()).toMatchObject({
      settings: { effort: "high" },
      platformSubagentSettings: own,
    });
  });

  /** TEST_SCENARIO: the subagent's own values are checked at save on the pair the fire composes, beside a profile primary too and on an update that changes only them, so a value the sub-agent harness does not offer is refused rather than failing every fire. */
  it("checks the subagent's own values at save", async () => {
    const seen: Record<string, string>[] = [];
    const refuseMode = async (
      _agentId: string,
      choices: { settings?: Record<string, string> },
    ) => {
      seen.push(choices.settings ?? {});
      return choices.settings?.["platformSubagent.mode"]
        ? "platformSubagent.mode is not offered"
        : undefined;
    };
    const { service } = makeDeps(profiled(), refuseMode);
    await expect(
      service.updateRRule({
        ...baseUpdate,
        profile: "profile-1",
        settings: {
          "platformSubagent.harness": "pi",
          "platformSubagent.mode": "plan",
        },
      }),
    ).rejects.toThrow(/not offered/);
    expect(seen).toEqual([
      {
        effort: "high",
        "platformSubagent.harness": "pi",
        "platformSubagent.mode": "plan",
      },
    ]);
    await service.updateRRule({ ...baseUpdate, task: "another thing" });
    expect(seen).toHaveLength(1);
  });

  /** TEST_SCENARIO: a save that names no choice is a task edit, and keeps the profile. */
  it("keeps the profile when an update names no choice", async () => {
    const { service, getSavedSpec } = makeDeps(profiled());
    await service.updateRRule({ ...baseUpdate, task: "another thing" });
    expect(getSavedSpec()?.profile).toBe("profile-1");
  });

  /** TEST_SCENARIO: a value given detaches the schedule onto the values it ran on, with the change applied (the CLI's --model). */
  it("detaches to the values it ran on when a value is given", async () => {
    const { service, getSavedSpec } = makeDeps(profiled());
    await service.updateRRule({ ...baseUpdate, model: "cb/other-model" });
    expect(getSavedSpec()).toMatchObject({
      harness: "claude-code",
      model: "cb/other-model",
    });
    expect(getSavedSpec()?.profile).toBeUndefined();
  });

  /** TEST_SCENARIO: a save refuses a profile that is not the owner's, or one that cannot run on the agent, rather than storing it to fail every fire (QA D4). */
  it("refuses a profile it cannot run", async () => {
    const scoped = (resolveProfile: ProfileResolver) =>
      createSchedulesService({
        repo: {
          async get() {
            return profiled();
          },
        } as unknown as SchedulesRepository,
        runner: { async sync() {} } as unknown as SchedulerRunner,
        owner: OWNER,
        agentBinding: "*",
        resolveProfile,
      });
    await expect(
      scoped(async () => null).updateRRule({ ...baseUpdate, profile: "p2" }),
    ).rejects.toMatchObject({ message: "unknown profile" });
    await expect(
      scoped(
        async () =>
          ({ unavailable: "AWS Bedrock is not connected" }) as ResolvedProfile,
      ).updateRRule({ ...baseUpdate, profile: "p2" }),
    ).rejects.toMatchObject({
      message: "that profile cannot run: AWS Bedrock is not connected",
    });

    const { service: nonRouted, getSavedSpec } = makeDeps(
      makeCurrent(),
      async () => "update this agent's image to change models",
      async () =>
        ({
          profile: { id: "p2", name: "Other" },
          pair: {
            harness: "claude-code",
            provider: "conn-1",
            model: "ibm/aws/claude-sonnet-5-5",
          },
          unavailable: null,
          subagent: null,
          subagentUnavailable: null,
        }) as unknown as ResolvedProfile,
    );
    await expect(
      nonRouted.updateRRule({ ...baseUpdate, profile: "p2" }),
    ).rejects.toMatchObject({
      message: "update this agent's image to change models",
    });
    expect(getSavedSpec()).toBeUndefined();
  });
});

describe("a schedule's quiet hours at save", () => {
  const stored: Schedule = {
    id: SCHEDULE_ID,
    agentId: "agent-1",
    name: "daily",
    spec: {
      version: "1",
      type: "rrule",
      rrule: RRULE,
      timezone: TIMEZONE,
      quietHours: [{ startTime: "22:00", endTime: "06:00", enabled: true }],
      task: "do the thing",
      enabled: true,
      createdBy: "user",
    },
  };

  function save(input: {
    quietHours?: { startTime: string; endTime: string; enabled: boolean }[];
  }) {
    const { service, getSavedSpec } = makeDeps(stored);
    return service
      .updateRRule({
        ...baseUpdate,
        quietHours: undefined,
        timezone: "UTC",
        ...input,
      })
      .then(() => {
        const saved = getSavedSpec();
        return saved?.type === "rrule" ? saved.quietHours : undefined;
      });
  }

  /** TEST_SCENARIO: a form that changed nothing sends no quiet hours, and the stored ones stand; an explicit empty list clears them. */
  it("keeps quiet hours a save omits, and clears them on an empty list", async () => {
    expect(await save({})).toEqual([
      { startTime: "22:00", endTime: "06:00", enabled: true },
    ]);
    expect(await save({ quietHours: [] })).toBeUndefined();
  });
});

describe("a stored schedule as its fire reads it", () => {
  /* UNIT_BOUNDARY_DESCRIPTION: a schedule row, answered as the read asks for it (D193B). */
  function stored(spec: ScheduleSpec): Promise<Schedule | null> {
    const columns = Object.keys(getTableColumns(schedulesTable));
    const values: Record<string, unknown> = {
      id: SCHEDULE_ID,
      agentId: "agent-1",
      owner: OWNER,
      name: "daily",
      spec,
      enabled: true,
      declinedCount: 0,
      precheckFailedCount: 0,
      createdAt: new Date(0),
      updatedAt: new Date(0),
    };
    const row = columns.map((column) => values[column] ?? null);
    const db = drizzle(async () => ({ rows: [row] })) as unknown as Db;
    return createSchedulesRepository(db, async () => null).get(SCHEDULE_ID, {
      owner: OWNER,
      agents: "*",
    });
  }

  /** TEST_SCENARIO: a schedule is answered platform-level, its own native values beside the platform slot it stores, since a run derives the native keys where it builds its payload (D193B). */
  it("answers a custom schedule as it is stored", async () => {
    const schedule = await stored({
      version: "1",
      type: "rrule",
      rrule: RRULE,
      timezone: TIMEZONE,
      task: "do the thing",
      enabled: true,
      createdBy: "user",
      harness: "claude-code",
      model: "anthropic/claude-opus-5",
      settings: { subagentModel: "anthropic/claude-sonnet-5" },
      platformSubagentSettings: {
        "platformSubagent.harness": "claude-code",
        "platformSubagent.model": "anthropic/claude-sonnet-5",
        "platformSubagent.effort": "high",
      },
    });
    expect(schedule?.spec.settings).toEqual({
      subagentModel: "anthropic/claude-sonnet-5",
    });
    expect(schedule?.subagentSettings).toEqual({
      "platformSubagent.harness": "claude-code",
      "platformSubagent.model": "anthropic/claude-sonnet-5",
      "platformSubagent.effort": "high",
    });
  });

  /** TEST_SCENARIO: a schedule that names no sub-agent and no native value carries neither, so its fire runs on the harness's own defaults (D193B). */
  it("carries no subagent for a schedule that names none", async () => {
    const schedule = await stored({
      version: "1",
      type: "rrule",
      rrule: RRULE,
      timezone: TIMEZONE,
      task: "do the thing",
      enabled: true,
      createdBy: "user",
      harness: "claude-code",
      model: "bedrock/anthropic.claude-sonnet-5",
      platformSubagentSettings: {
        "platformSubagent.harness": "claude-code",
        "platformSubagent.model": "openai/gpt-6.1-sol",
      },
    });
    expect(schedule?.spec.settings).toBeUndefined();
    expect(schedule?.subagentSettings).toEqual({
      "platformSubagent.harness": "claude-code",
      "platformSubagent.model": "openai/gpt-6.1-sol",
    });
  });
});
