import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildRunCommand } from "../modules/chat/commands/run.js";
import type {
  RunOutcome,
  RunService,
} from "../modules/chat/services/run-service.js";
import { err, ok } from "../result.js";

/**
 * TEST_OVERVIEW: What `dam run` prints (#5716). Every run names its session
 * on stderr, so the caller continues the conversation with `--session`
 * without searching `dam session list`; stdout stays the answer. `--json`
 * prints one object on stdout instead, carrying the session id, the stop
 * reason and the answer of a finished run, or `pending` for one that goes on
 * on the agent.
 */

async function dam(
  outcome: RunOutcome,
  args: string[],
): Promise<{
  stdout: string;
  stderr: string;
  exitCode: number;
  run: RunService["run"];
}> {
  const run = vi.fn<RunService["run"]>(() => Promise.resolve(ok(outcome)));
  const out = { stdout: "", stderr: "" };
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    out.stdout += String(chunk);
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    out.stderr += String(chunk);
    return true;
  });
  const runService: RunService = { run, get: vi.fn(), cancel: vi.fn() };
  await buildRunCommand({ runService }).parseAsync(
    ["my-agent", "-p", "Howdy!", ...args],
    { from: "user" },
  );
  const exitCode = Number(process.exitCode ?? 0);
  return { ...out, exitCode, run };
}

const agent = { id: "agent-00000000000000a1", name: "my-agent" };
const link = `[my-agent](platform://agent?id=${agent.id}&session=sess-1)\n`;

const completed: RunOutcome = {
  agent,
  kind: "completed",
  sessionId: "sess-1",
  stopReason: "end_turn",
  text: "Hi there!",
};

describe("dam run output", () => {
  beforeEach(() => {
    process.exitCode = undefined;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.exitCode = undefined;
  });

  /**
   * TEST_SCENARIO: an ordinary run ends with the stop reason, the session id
   * and the Agent's link on stderr, and writes nothing of its own to
   * stdout. The link names the Agent and the session, for the agent to
   * paste into its reply so the chat shows the Agent's card on it.
   */
  it("names the session and links it on stderr after a finished run", async () => {
    const { stdout, stderr, exitCode } = await dam(completed, []);

    expect(stderr).toBe(`stopReason: end_turn\nsession: sess-1\n${link}`);
    expect(stdout).toBe("");
    expect(exitCode).toBe(0);
  });

  /**
   * TEST_SCENARIO: a run past `--timeout` names its session the same way,
   * beside the command that checks it.
   */
  it("names the session on stderr after a timeout", async () => {
    const { stderr } = await dam(
      { agent, kind: "timed-out", sessionId: "sess-1" },
      ["--timeout", "1"],
    );

    expect(stderr).toContain("dam run get my-agent sess-1\n");
    expect(stderr.endsWith(`\nsession: sess-1\n${link}`)).toBe(true);
  });

  /**
   * TEST_SCENARIO: an `--async` run prints its session id alone on stdout,
   * for a script, and links the Agent on that session on stderr.
   */
  it("links the session of an --async run on stderr", async () => {
    const { stdout, stderr } = await dam(
      { agent, kind: "async-started", sessionId: "sess-1" },
      ["--async"],
    );

    expect(stdout).toBe("sess-1\n");
    expect(stderr.endsWith(`\nsession: sess-1\n${link}`)).toBe(true);
  });

  /**
   * TEST_SCENARIO: `--json` prints the finished run as one object on
   * stdout, and keeps the exit code of its stop reason. The object stays as
   * it was: no Agent link is added to it or beside it.
   */
  it("prints the session id, stop reason and answer under --json", async () => {
    const { stdout, stderr, exitCode, run } = await dam(
      { ...completed, stopReason: "max_tokens" },
      ["--json"],
    );

    expect(run).toHaveBeenCalledWith(expect.objectContaining({ quiet: true }));
    expect(JSON.parse(stdout)).toEqual({
      status: "done",
      sessionId: "sess-1",
      stopReason: "max_tokens",
      text: "Hi there!",
    });
    expect(stderr).not.toContain("platform://agent");
    expect(exitCode).not.toBe(0);
  });

  /**
   * TEST_SCENARIO: under `--json --async` stdout is the one object too,
   * a pending run with the session id to poll, not the bare id.
   */
  it("prints a pending run under --json --async", async () => {
    const { stdout } = await dam(
      { agent, kind: "async-started", sessionId: "sess-1" },
      ["--json", "--async"],
    );

    expect(JSON.parse(stdout)).toEqual({
      status: "pending",
      sessionId: "sess-1",
    });
  });
});

async function failingRun(
  error: { kind: "auth-required"; reason: string; moved?: boolean },
  args: string[] = [],
): Promise<{ stderr: string; exitCode: number }> {
  let stderr = "";
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    stderr += String(chunk);
    return true;
  });
  const runService: RunService = {
    run: vi.fn<RunService["run"]>(() => Promise.resolve(err(error))),
    get: vi.fn(),
    cancel: vi.fn(),
  };
  await buildRunCommand({ runService }).parseAsync(
    ["my-agent", "-p", "Howdy!", ...args],
    { from: "user" },
  );
  return { stderr, exitCode: Number(process.exitCode ?? 0) };
}

describe("dam run on a moved server", () => {
  beforeEach(() => {
    process.exitCode = undefined;
    vi.stubEnv("DAM_TOKEN", undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  // TEST_SCENARIO: the agent lookup is answered with a redirect to a new install, and the user holds a DAM_TOKEN instead of a saved sign-in. Nothing rejected the token, so the sentence names the new server and a token for it rather than an interactive login.
  it("sends a DAM_TOKEN user to a token for the new server", async () => {
    vi.stubEnv("DAM_TOKEN", "env-token");

    const { stderr } = await failingRun({
      kind: "auth-required",
      reason: "http://dam.example moved to https://new.example/",
      moved: true,
    });

    expect(stderr).toBe(
      "error: not authenticated: http://dam.example moved to https://new.example/; point the CLI at the new server and set `DAM_TOKEN` to a token for it\n",
    );
    expect(stderr).not.toContain("dam auth login");
  });

  // TEST_SCENARIO: the run named its server with --server, so signing in to the configured default would not fix it. The sentence asks for the override again with the new address, which it shows as text.
  it("asks for the --server override again, with the new address", async () => {
    const { stderr } = await failingRun(
      {
        kind: "auth-required",
        reason: "http://dam.example moved to https://new.example/",
        moved: true,
      },
      ["--server", "http://dam.example"],
    );

    expect(stderr).toBe(
      "error: not authenticated: http://dam.example moved to https://new.example/; repeat `--server` with that address to sign in there\n",
    );
  });
});
