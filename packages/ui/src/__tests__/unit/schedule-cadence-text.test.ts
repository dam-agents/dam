// TEST_OVERVIEW: what a schedule row says about when it runs. A repeating schedule's time belongs to the schedule's own time zone, so the row names that zone whenever it is not the one the reader's clock runs on, and says a cron in the words the cron form does rather than as its raw expression.
import { describe, expect, it } from "vitest";

import {
  runNowConfirmText,
  runNowStartedText,
  scheduleCadenceText,
} from "../../modules/schedules/lib/schedule-format.js";
import type { Schedule } from "../../types.js";

const base: Schedule = {
  id: "sched-1",
  name: "daily brief",
  agentId: "agent-1",
  type: "rrule",
  cron: null,
  rrule: "FREQ=DAILY;BYHOUR=15;BYMINUTE=35",
  timezone: "America/New_York",
  quietHours: [],
  task: "Summarise the mail",
  precheck: null,
  enabled: true,
  createdBy: "user",
  status: null,
  at: null,
  inSession: null,
  harness: null,
  model: null,
  settings: null,
  profile: null,
  migrationNote: null,
  sessionTitle: null,
};

describe("scheduleCadenceText", () => {
  // TEST_SCENARIO: a New York schedule read in Prague says whose 3:35 PM it is.
  it("names the zone of a schedule that is not on the reader's clock", () => {
    expect(scheduleCadenceText(base, "Europe/Prague")).toContain(
      "(America/New_York)",
    );
  });

  // TEST_SCENARIO: a reader in the schedule's own zone has nothing to translate, so the row stays short.
  it("leaves the zone out when it is the reader's own", () => {
    expect(
      scheduleCadenceText(
        { ...base, timezone: "Europe/Prague" },
        "Europe/Prague",
      ),
    ).not.toContain("Europe/Prague");
  });

  // TEST_SCENARIO: a cron runs in UTC and its raw expression is not a sentence, so the row reads as the cron form's preview does.
  it("writes a cron in words, in UTC", () => {
    const cron: Schedule = {
      ...base,
      type: "cron",
      rrule: null,
      cron: "0 13 * * 1",
      timezone: null,
    };
    expect(scheduleCadenceText(cron, "Europe/Prague")).toBe(
      "At 01:00 PM, only on Monday (UTC)",
    );
  });
});

describe("runNowConfirmText", () => {
  const prechecked: Schedule = { ...base, precheck: "test -f /tmp/ready" };

  // TEST_SCENARIO: going through the Precheck is what makes it testable, so the owner must know before confirming that the check can decline the run they asked for.
  it("says the precheck decides first when the schedule has one", () => {
    expect(runNowConfirmText(prechecked)).toContain(
      "precheck decides it first",
    );
    expect(runNowConfirmText(base)).toContain("task runs once");
  });

  // TEST_SCENARIO: not moving the next occurrence is the whole point of the action, so the confirm says so — and on a paused schedule it says the pause survives instead, since that schedule has no next run to move.
  it("promises the cadence is untouched, and says paused stays paused", () => {
    expect(runNowConfirmText(base)).toContain("next run is not moved");
    expect(runNowConfirmText({ ...base, enabled: false })).toContain(
      "stays paused",
    );
  });
});

describe("runNowStartedText", () => {
  const prechecked: Schedule = { ...base, precheck: "test -f /tmp/ready" };

  // TEST_SCENARIO: the mutation resolves once the fire is delivered, before the Precheck has decided. A declined check opens no session, and the results list holds sessions only — so promising the run appears there would leave the owner reading an empty list after a success message.
  it("promises a readable run only when no precheck can withhold it", () => {
    expect(runNowStartedText(base)).toContain("appears under View results");
    expect(runNowStartedText(prechecked)).toContain("precheck decides next");
    expect(runNowStartedText(prechecked)).toContain("only if it allows");
  });
});
