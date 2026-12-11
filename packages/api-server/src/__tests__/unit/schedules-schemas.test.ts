// TEST_OVERVIEW: schedule input and persisted-spec schemas keep identical key ordering, strictness, nullability, one-time model rules, and passthrough handling after factoring shared shapes.
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { scheduleSpecSchema } from "api-server-api";
import { appRouter } from "api-server-api/router";

const inputOf = (
  proc:
    | "createCron"
    | "updateCron"
    | "createRRule"
    | "updateRRule"
    | "createOnce"
    | "updateOnce",
) =>
  (
    appRouter.schedules[proc]._def as unknown as {
      inputs: [z.ZodObject<z.ZodRawShape>];
    }
  ).inputs[0];

const scheduleCreateCronInputSchema = inputOf("createCron");
const scheduleUpdateCronInputSchema = inputOf("updateCron");
const scheduleCreateRRuleInputSchema = inputOf("createRRule");
const scheduleUpdateRRuleInputSchema = inputOf("updateRRule");
const scheduleCreateOnceInputSchema = inputOf("createOnce");
const scheduleUpdateOnceInputSchema = inputOf("updateOnce");

describe("schedule contract schemas", () => {
  // TEST_SCENARIO: recurring edit schemas accept null to clear optional fields while recurring create schemas reject null on those fields.
  it("keeps null-clearing rules distinct between create and update", () => {
    const updateBase = {
      id: "s1",
      name: "Daily",
      cron: "0 9 * * *",
      task: "check",
      precheck: null,
      harness: null,
      model: null,
      settings: null,
      profile: null,
      platformSubagentProfile: null,
      sessionTitle: null,
    };
    expect(scheduleUpdateCronInputSchema.safeParse(updateBase).success).toBe(
      true,
    );
    expect(
      scheduleUpdateRRuleInputSchema.safeParse({
        ...updateBase,
        rrule: "FREQ=DAILY",
        timezone: "UTC",
        quietHours: null,
      }).success,
    ).toBe(true);

    expect(
      scheduleCreateCronInputSchema.safeParse({
        name: "Daily",
        agentId: "a1",
        cron: "0 9 * * *",
        task: "check",
        model: null,
      }).success,
    ).toBe(false);
    expect(
      scheduleCreateRRuleInputSchema.safeParse({
        name: "Daily",
        agentId: "a1",
        rrule: "FREQ=DAILY",
        timezone: "UTC",
        task: "check",
        precheck: null,
      }).success,
    ).toBe(false);
  });

  // TEST_SCENARIO: one-time command schemas stay strict, keep at optional only on create, and keep one-time model strings free of the recurring trim/max-200 rule.
  it("preserves strictness, at-requirement, and model rules on one-time commands", () => {
    const longModel = " " + "m".repeat(205);
    expect(
      scheduleCreateOnceInputSchema.safeParse({
        name: "Once",
        agentId: "a1",
        timezone: "UTC",
        task: "run",
        model: longModel,
      }),
    ).toMatchObject({ success: true, data: { model: longModel } });

    expect(
      scheduleCreateOnceInputSchema.safeParse({
        name: "Once",
        agentId: "a1",
        timezone: "UTC",
        task: "run",
        extra: true,
      }).success,
    ).toBe(false);

    expect(
      scheduleUpdateOnceInputSchema.safeParse({
        id: "s1",
        name: "Once",
        timezone: "UTC",
        task: "run",
      }).success,
    ).toBe(false);

    expect(
      scheduleUpdateOnceInputSchema.safeParse({
        id: "s1",
        name: "Once",
        at: "2026-06-12T10:30",
        timezone: "UTC",
        task: "run",
        extra: true,
      }).success,
    ).toBe(false);
  });

  // TEST_SCENARIO: stored schedule specs pass through unknown legacy fields and keep stored quietHours unvalidated as new input.
  it("preserves passthrough and legacy fields on scheduleSpecSchema", () => {
    const rrule = scheduleSpecSchema.parse({
      version: "1",
      type: "rrule",
      rrule: "FREQ=DAILY",
      timezone: "UTC",
      quietHours: [{ startTime: "09:00", endTime: "09:00", enabled: true }],
      enabled: true,
      createdBy: "user",
      legacyField: "kept",
    });
    expect(rrule).toMatchObject({ legacyField: "kept" });

    const once = scheduleSpecSchema.parse({
      version: "1",
      type: "once",
      at: "2026-06-12T10:30:00Z",
      timezone: "UTC",
      model: " " + "x".repeat(210),
      enabled: true,
      createdBy: "agent",
      legacyField: 42,
    });
    expect(once).toMatchObject({ legacyField: 42 });
  });

  // TEST_SCENARIO: a new one-time schedule names the Session it is tied to by its id alone, while a stored one keeps the Session it names, by id or by the reference the removed tool recorded, so a schedule made before the change still lands where it was asked to.
  it("names a one-time schedule's Session by id, and still reads a stored reference", () => {
    const create = (origin: object) =>
      scheduleCreateOnceInputSchema.safeParse({
        name: "Once",
        agentId: "a1",
        timezone: "UTC",
        task: "run",
        origin,
      }).success;
    expect(create({ sessionId: "sess-1", mode: "continue" })).toBe(true);
    expect(create({ sessionRef: "ref-1", mode: "continue" })).toBe(false);
    expect(
      create({ sessionId: "sess-1", sessionRef: "ref-1", mode: "report" }),
    ).toBe(false);

    const stored = (origin: object) =>
      scheduleSpecSchema.parse({
        version: "1",
        type: "once",
        at: "2026-06-12T10:30:00Z",
        timezone: "UTC",
        origin,
        enabled: true,
        createdBy: "agent",
      });
    expect(stored({ sessionId: "sess-1", mode: "report" })).toMatchObject({
      origin: { sessionId: "sess-1", mode: "report" },
    });
    expect(stored({ sessionRef: "ref-1", mode: "continue" })).toMatchObject({
      origin: { sessionRef: "ref-1", mode: "continue" },
    });
  });

  // TEST_SCENARIO: variant field order stays unchanged so multi-error validation paths emit in the original order.
  it("preserves key order across all command schemas", () => {
    const expected = [
      [
        "createCron",
        "name agentId cron task sessionMode precheck harness model settings profile platformSubagentProfile sessionTitle",
      ],
      [
        "updateCron",
        "id name cron task sessionMode precheck harness model settings profile platformSubagentProfile sessionTitle",
      ],
      [
        "createRRule",
        "name agentId rrule timezone quietHours task sessionMode precheck harness model settings profile platformSubagentProfile sessionTitle",
      ],
      [
        "updateRRule",
        "id name rrule timezone quietHours task sessionMode precheck harness model settings profile platformSubagentProfile sessionTitle",
      ],
      [
        "createOnce",
        "name agentId at timezone task harness model settings profile platformSubagentProfile sessionTitle origin",
      ],
      [
        "updateOnce",
        "id name at timezone task harness model settings profile platformSubagentProfile sessionTitle",
      ],
    ] as const;

    for (const [proc, keys] of expected) {
      expect(Object.keys(inputOf(proc).shape), proc).toEqual(keys.split(" "));
    }
  });
});
