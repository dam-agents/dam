import type { Schedule } from "../../../types.js";

export function schedule(over: Partial<Schedule> = {}): Schedule {
  return {
    id: "s",
    name: "s",
    agentId: "agent-1",
    type: "rrule",
    cron: null,
    rrule: "FREQ=DAILY;BYHOUR=9;BYMINUTE=0",
    timezone: "UTC",
    quietHours: [],
    task: "Triage the new issues",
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
    ...over,
  };
}
