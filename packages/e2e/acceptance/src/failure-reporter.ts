import type { Reporter, TestCase, TestResult } from "@playwright/test/reporter";

/**
 * UNIT_BOUNDARY_DESCRIPTION: prints a failed test's errors and its evidence the moment it ends. The list reporter prints errors only once the run ends, and a CI run cancelled before then leaves no report and no cluster dump, so the job's log is the one record a failure keeps. The evidence is what the world fixture attaches, with what the platform said about every Agent the test named.
 */
export default class FailureReporter implements Reporter {
  printsToStdio(): boolean {
    return true;
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    if (result.status === test.expectedStatus) return;
    const lines = [
      `── failed: ${test.titlePath().filter(Boolean).join(" › ")} (${result.status})`,
      ...result.errors.map((error) => error.stack ?? error.message ?? ""),
      ...result.attachments
        .filter((a) => a.name === "evidence.json" && a.body)
        .map((a) => `evidence: ${a.body!.toString("utf8")}`),
      "──",
    ];
    process.stdout.write(`${lines.join("\n")}\n`);
  }
}
