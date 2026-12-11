// TEST_OVERVIEW: `dam schedule create` reaches what an Agent's scheduling once did through its own tools: a legacy cron schedule in UTC, a title for the Sessions a schedule opens, and a one-time task tied to a Session, named by its id with --session or read from the calling Session's variables. Each is sent as the server takes it, and a flag that does not fit is refused before anything is sent.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentService } from "../modules/agent/index.js";
import type { AgentView } from "../modules/agent/domain/agent-view.js";
import { EXIT_INVALID_INPUT } from "../modules/shared/exit-codes.js";
import { buildCreateCommand } from "../modules/schedule/commands/create.js";
import {
  captureCommandOutput,
  commandOutput,
  ok,
  okPreflightDeps,
  runCommand,
} from "./command-harness.js";

captureCommandOutput();

afterEach(() => vi.unstubAllEnvs());

const AGENT = "agent-00000000000000a1";
const agents = {
  get: async () => ok({ id: AGENT, name: "builder", channels: [] }),
  list: async () =>
    ok([
      { id: AGENT, name: "builder", channels: [] },
    ] as unknown as AgentView[]),
} as unknown as AgentService;

function server() {
  const view = (input: { name: string }) => ({
    id: "sched-1",
    name: input.name,
    at: "2026-10-01T07:00:00.000Z",
  });
  const createCron = vi.fn(async (input: { name: string }) => view(input));
  const createRRule = vi.fn(async (input: { name: string }) => view(input));
  const createOnce = vi.fn(async (input: { name: string }) => view(input));
  return {
    createCron,
    createRRule,
    createOnce,
    command: buildCreateCommand({
      ...okPreflightDeps(),
      createAgentService: () => agents,
      buildTrpc: () =>
        ({
          schedules: {
            createCron: { mutate: createCron },
            createRRule: { mutate: createRRule },
            createOnce: { mutate: createOnce },
          },
        }) as never,
    } as never),
  };
}

const base = ["builder", "--name", "nightly", "--task", "Check"];

describe("dam schedule create", () => {
  // TEST_SCENARIO: --cron makes a legacy cron schedule with its precheck and session mode, and never an RRULE one
  it("creates a cron schedule", async () => {
    const s = server();
    await runCommand(s.command, [
      ...base,
      "--cron",
      "*/15 * * * *",
      "--precheck",
      "git fetch -q",
      "--session-mode",
      "fresh",
    ]);
    expect(s.createCron).toHaveBeenCalledWith({
      name: "nightly",
      agentId: AGENT,
      task: "Check",
      cron: "*/15 * * * *",
      precheck: "git fetch -q",
      sessionMode: "fresh",
    });
    expect(s.createRRule).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: --cron is UTC-only, so a local zone or another recurrence beside it is refused and nothing is sent
  it("refuses --cron with a timezone", async () => {
    const s = server();
    await runCommand(
      s.command,
      [...base, "--cron", "0 9 * * *", "--timezone", "Europe/Prague"],
      EXIT_INVALID_INPUT,
    );
    expect(commandOutput.stderr).toContain(
      "--cron is UTC-only and does not take --timezone",
    );
    expect(s.createCron).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: --session-title is sent with a recurring schedule and with a one-time task
  it("sends the session title", async () => {
    const s = server();
    await runCommand(s.command, [
      ...base,
      "--daily",
      "09:00",
      "--timezone",
      "UTC",
      "--session-title",
      "Nightly check",
    ]);
    expect(s.createRRule.mock.calls[0]?.[0]).toMatchObject({
      sessionTitle: "Nightly check",
    });

    await runCommand(s.command, [
      ...base,
      "--once",
      "--now",
      "--session-title",
      "Nightly check",
    ]);
    expect(s.createOnce.mock.calls[0]?.[0]).toMatchObject({
      sessionTitle: "Nightly check",
    });
  });

  // TEST_SCENARIO: --in-session ties a one-time task to the Session --session names, by its id, over the calling Session's own
  it("ties a one-time task to the Session named", async () => {
    vi.stubEnv("PLATFORM_SESSION_ID", "sess-calling");
    const s = server();
    await runCommand(s.command, [
      ...base,
      "--once",
      "--at",
      "2026-10-01 09:00",
      "--timezone",
      "Europe/Prague",
      "--in-session",
      "report",
      "--session",
      "sess-named",
    ]);
    expect(s.createOnce).toHaveBeenCalledWith({
      name: "nightly",
      agentId: AGENT,
      task: "Check",
      timezone: "Europe/Prague",
      at: "2026-10-01T09:00",
      origin: { sessionId: "sess-named", mode: "report" },
    });
  });

  // TEST_SCENARIO: with no --session, the Session is the calling one: the first non-blank of the built-in variables, in their order
  it("defaults the Session to the calling Session's id", async () => {
    vi.stubEnv("PLATFORM_SESSION_ENV_VARS", undefined);
    vi.stubEnv("PLATFORM_SESSION_ID", " ");
    vi.stubEnv("HARNESS_SESSION_ID", "");
    vi.stubEnv("CLAUDE_CODE_SESSION_ID", "sess-claude");
    vi.stubEnv("CODEX_THREAD_ID", "sess-codex");
    const s = server();
    await runCommand(s.command, [
      ...base,
      "--once",
      "--now",
      "--in-session",
      "continue",
    ]);
    expect(s.createOnce.mock.calls[0]?.[0]).toMatchObject({
      origin: { sessionId: "sess-claude", mode: "continue" },
    });
  });

  // TEST_SCENARIO: PLATFORM_SESSION_ENV_VARS names the variables to read and their order, in place of the built-in list
  it("reads the variables PLATFORM_SESSION_ENV_VARS names", async () => {
    vi.stubEnv("PLATFORM_SESSION_ENV_VARS", "MY_HARNESS_ID, OTHER_ID");
    vi.stubEnv("PLATFORM_SESSION_ID", "sess-platform");
    vi.stubEnv("OTHER_ID", "sess-other");
    const s = server();
    await runCommand(s.command, [
      ...base,
      "--once",
      "--now",
      "--in-session",
      "report",
    ]);
    expect(s.createOnce.mock.calls[0]?.[0]).toMatchObject({
      origin: { sessionId: "sess-other", mode: "report" },
    });
  });

  // TEST_SCENARIO: no variable holding an id names no Session, so --in-session is refused and nothing is sent
  it("refuses --in-session with no Session to name", async () => {
    vi.stubEnv("PLATFORM_SESSION_ENV_VARS", "MY_HARNESS_ID");
    vi.stubEnv("MY_HARNESS_ID", " ");
    vi.stubEnv("PLATFORM_SESSION_ID", "sess-platform");
    const s = server();
    await runCommand(
      s.command,
      [...base, "--once", "--now", "--in-session", "continue"],
      EXIT_INVALID_INPUT,
    );
    expect(commandOutput.stderr).toContain(
      "--in-session continue needs the Session's id",
    );
    expect(s.createOnce).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: a fresh one-time task sends no Session, even when the calling Session's id is set; --session alone is refused
  it("sends no Session without --in-session", async () => {
    vi.stubEnv("PLATFORM_SESSION_ID", "sess-calling");
    const s = server();
    await runCommand(s.command, [...base, "--once", "--now"]);
    expect(s.createOnce.mock.calls[0]?.[0]).not.toHaveProperty("origin");

    await runCommand(
      s.command,
      [...base, "--once", "--now", "--session", "sess-named"],
      EXIT_INVALID_INPUT,
    );
    expect(commandOutput.stderr).toContain("--session needs --in-session");
    expect(s.createOnce).toHaveBeenCalledOnce();
  });

  // TEST_SCENARIO: --in-session belongs to a one-time task, so a recurring schedule with it is refused
  it("refuses --in-session without --once", async () => {
    const s = server();
    await runCommand(
      s.command,
      [...base, "--daily", "09:00", "--in-session", "continue"],
      EXIT_INVALID_INPUT,
    );
    expect(s.createRRule).not.toHaveBeenCalled();
  });
});
