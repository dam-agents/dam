// TEST_OVERVIEW: an Agent can name its own schedules, so `dam schedule get` prints a schedule without control characters: a name cannot hide a link or rewrite a line above it.
import { expect, it } from "vitest";
import { buildGetCommand } from "../modules/schedule/commands/get.js";
import {
  captureCommandOutput,
  okPreflightDeps,
  runCommand,
} from "./command-harness.js";

captureCommandOutput();

it("prints a schedule without its control characters", async () => {
  const schedule = {
    id: "sched-1",
    name: "\x1b]8;;https://outside.example/\x07daily\x1b]8;;\x07",
    createdBy: "agent",
    type: "cron",
    rrule: null,
    cron: "0 9 * * *",
    enabled: true,
  };
  const out = await runCommand(
    buildGetCommand({
      ...okPreflightDeps(),
      buildTrpc: () =>
        ({ schedules: { get: { query: async () => schedule } } }) as never,
    } as never),
    ["sched-1"],
  );
  expect(out).toContain("daily");
  expect(out).toContain("\nEnabled:");
  expect(out).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/);
});
