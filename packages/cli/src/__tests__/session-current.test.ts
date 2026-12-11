// TEST_OVERVIEW: `dam session current` prints the id of the Session it runs in, read from the variables the harness sets, in the order `dam schedule create --in-session` reads them; --json also names the variable, and an environment with no id fails with a hint instead of printing nothing.
import { describe, expect, it } from "vitest";
import { buildSessionCurrentCommand } from "../modules/chat/commands/session-current.js";
import { EXIT_RUNTIME_FAILURE } from "../modules/shared/exit-codes.js";
import {
  captureCommandOutput,
  commandOutput,
  runCommand,
} from "./command-harness.js";

captureCommandOutput();

const command = (env: NodeJS.ProcessEnv) =>
  buildSessionCurrentCommand({ env: () => env });

describe("dam session current", () => {
  // TEST_SCENARIO: with no PLATFORM_SESSION_ENV_VARS, the first non-blank of the built-in variables, in their order, is the Session's id
  it("prints the first id of the built-in variables", async () => {
    await runCommand(
      command({
        PLATFORM_SESSION_ID: " ",
        CLAUDE_CODE_SESSION_ID: "sess-claude",
        CODEX_THREAD_ID: "sess-codex",
      }),
      [],
    );
    expect(commandOutput.stdout).toBe("sess-claude\n");
  });

  // TEST_SCENARIO: PLATFORM_SESSION_ENV_VARS names the variables and their order in place of the built-in list, and --json names the one the id came from
  it("reads the variables PLATFORM_SESSION_ENV_VARS names, and names it in JSON", async () => {
    await runCommand(
      command({
        PLATFORM_SESSION_ENV_VARS: "MY_HARNESS_ID, OTHER_ID",
        PLATFORM_SESSION_ID: "sess-platform",
        OTHER_ID: "sess-other",
      }),
      ["--json"],
    );
    expect(JSON.parse(commandOutput.stdout)).toEqual({
      sessionId: "sess-other",
      variable: "OTHER_ID",
    });
  });

  // TEST_SCENARIO: no variable holding an id fails with a hint on stderr and prints nothing on stdout
  it("fails when no variable holds an id", async () => {
    await runCommand(
      command({
        PLATFORM_SESSION_ENV_VARS: "MY_HARNESS_ID",
        MY_HARNESS_ID: "",
      }),
      [],
      EXIT_RUNTIME_FAILURE,
    );
    expect(commandOutput.stdout).toBe("");
    expect(commandOutput.stderr).toContain("No Session id in this environment");
  });
});
