// TEST_OVERVIEW: `dam security-check report` sends what the assistant's check
// TEST_OVERVIEW: of the person's setup found: one title per `--problem`, or none
// TEST_OVERVIEW: when the setup is fine, which clears the alert; `--update`
// TEST_OVERVIEW: marks what is left of the same check after a fix. A report the
// TEST_OVERVIEW: contract refuses is stopped before the server is called, and a
// TEST_OVERVIEW: person with no check to report on is answered rather than failed.
import { describe, expect, it, vi } from "vitest";
import { SECURITY_CHECK_PROBLEM_MAX_LENGTH } from "api-server-api";
import { buildReportCommand } from "../modules/security-check/commands/report.js";
import type { TrpcClient } from "../modules/shared/trpc/trpc-client.js";
import {
  EXIT_INVALID_INPUT,
  EXIT_SUCCESS,
} from "../modules/shared/exit-codes.js";
import {
  captureCommandOutput,
  commandOutput,
  okPreflightDeps,
  runCommand,
} from "./command-harness.js";

captureCommandOutput();

const reported = (problems: string[]) => ({
  agentId: "agent-ada",
  scheduleId: "schedule-1",
  problems,
  reportedAt: "2026-11-17T09:00:00.000Z",
});

async function run(
  handlers: {
    report?: (input: {
      problems: string[];
      update?: boolean;
    }) => Promise<unknown>;
  },
  args: string[],
  code = EXIT_SUCCESS,
) {
  await runCommand(
    buildReportCommand({
      ...okPreflightDeps(),
      buildTrpc: () =>
        ({
          securityChecks: {
            report: { mutate: handlers.report },
          },
        }) as unknown as TrpcClient,
    }),
    args,
    code,
  );
  return { ...commandOutput };
}

describe("dam security-check report", () => {
  // TEST_SCENARIO: the check found two problems; each `--problem` reaches the server as one title, in the order given, and the answer says an alert follows.
  it("sends one title for each problem", async () => {
    const report = vi.fn(async (input: { problems: string[] }) =>
      reported(input.problems),
    );
    const { stdout } = await run({ report }, [
      "--problem",
      "release-bot: your GitHub sign-in is shared with #releases",
      "--problem",
      "ci: full access",
    ]);
    expect(report).toHaveBeenCalledWith({
      problems: [
        "release-bot: your GitHub sign-in is shared with #releases",
        "ci: full access",
      ],
    });
    expect(stdout).toContain("2 problem(s)");
  });

  // TEST_SCENARIO: the check found nothing, so the command sends an empty report, which is what clears an earlier alert.
  it("sends an empty report when nothing was found", async () => {
    const report = vi.fn(async () => reported([]));
    const { stdout } = await run({ report }, []);
    expect(report).toHaveBeenCalledWith({ problems: [] });
    expect(stdout).toContain("The alert is cleared");
  });

  // TEST_SCENARIO: after a fix the assistant reports what is left of the same check, and the command says so to the server; without the flag it sends none.
  it("marks an update of the same check", async () => {
    const report = vi.fn(async (input: { problems: string[] }) =>
      reported(input.problems),
    );
    await run({ report }, ["--problem", "ci: full access", "--update"]);
    expect(report).toHaveBeenCalledWith({
      problems: ["ci: full access"],
      update: true,
    });
  });

  // TEST_SCENARIO: a title longer than the alert can show is refused before anything is sent, so the person never gets a cut-off alert.
  it("refuses a title that is too long, without calling the server", async () => {
    const report = vi.fn();
    const { stderr } = await run(
      { report },
      ["--problem", "x".repeat(SECURITY_CHECK_PROBLEM_MAX_LENGTH + 1)],
      EXIT_INVALID_INPUT,
    );
    expect(report).not.toHaveBeenCalled();
    expect(stderr).toContain("invalid report");
  });

  // TEST_SCENARIO: the person has the check turned off, so the server records nothing; the command says so and prints the answer as it came back in JSON.
  it("prints what the server answered, including nothing", async () => {
    expect(
      (await run({ report: async () => null }, ["--problem", "x"])).stdout,
    ).toContain("Nothing recorded");
    const answer = reported(["x"]);
    expect(
      (await run({ report: async () => answer }, ["--problem", "x", "--json"]))
        .stdout,
    ).toBe(`${JSON.stringify(answer)}\n`);
  });
});
