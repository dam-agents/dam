// TEST_OVERVIEW: The `dam kit` commands that report an agent's kit work, in place of the platform tools they replace: `onboarding checklist` sends each `<id>=<label>` step and prints the checklist the server keeps, `onboarding tick` ticks one, `onboarding complete` ends the onboarding, `report-update` reports a Kit Update done at its commit and `cancel-update` cancels it. Each names the agent: the one `--agent` names, else the agent it runs in, from PLATFORM_AGENT_ID; with neither, nothing is sent. A step that is not `<id>=<label>` is refused before anything is sent, and a refusal from the server is printed.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentService } from "../modules/agent/index.js";
import type { AgentView } from "../modules/agent/domain/agent-view.js";
import {
  buildCancelUpdateCommand,
  buildOnboardingChecklistCommand,
  buildOnboardingCompleteCommand,
  buildOnboardingTickCommand,
  buildReportUpdateCommand,
  parseStep,
} from "../modules/kit/commands/report.js";
import {
  EXIT_INVALID_INPUT,
  EXIT_RUNTIME_FAILURE,
} from "../modules/shared/exit-codes.js";
import type { TrpcClient } from "../modules/shared/trpc/trpc-client.js";
import {
  captureCommandOutput,
  commandOutput,
  okPreflightDeps,
  runCommand,
} from "./command-harness.js";

captureCommandOutput();

const COMMIT = "b".repeat(40);
const AGENT = "agent-00000000000000a1";
const OTHER = "agent-00000000000000b2";

const agents = {
  list: async () => ({
    ok: true,
    value: [
      { id: OTHER, name: "reviewer", channels: [] },
    ] as unknown as AgentView[],
  }),
} as unknown as AgentService;

beforeEach(() => vi.stubEnv("PLATFORM_AGENT_ID", AGENT));
afterEach(() => vi.unstubAllEnvs());

function deps() {
  const steps = [
    { id: "repo", label: "Tell me which repository to watch", done: true },
    { id: "slack", label: "Invite the bot = your channel", done: false },
  ];
  const starterKits = {
    setOnboardingChecklist: { mutate: vi.fn(async () => steps) },
    completeOnboardingStep: { mutate: vi.fn(async () => steps) },
    completeOnboarding: { mutate: vi.fn(async () => undefined) },
    reportUpdated: { mutate: vi.fn(async () => undefined) },
    cancelUpdate: { mutate: vi.fn(async () => undefined) },
  };
  return {
    starterKits,
    deps: {
      ...okPreflightDeps(),
      createAgentService: () => agents,
      buildTrpc: () => ({ starterKits }) as unknown as TrpcClient,
    },
  };
}

describe("dam kit, reporting an agent's kit work", () => {
  // TEST_SCENARIO: a step's id is what comes before the first "=", its label all that follows; a step with no id or no label is not a step.
  it("reads a step as <id>=<label>", () => {
    expect(parseStep("slack=Invite the bot = your channel")).toEqual({
      id: "slack",
      label: "Invite the bot = your channel",
    });
    expect(parseStep("=label")).toBeUndefined();
    expect(parseStep("repo=")).toBeUndefined();
    expect(parseStep("repo")).toBeUndefined();
  });

  // TEST_SCENARIO: the checklist sends every step, for the agent it runs in, and prints the checklist the server keeps, ticked steps marked.
  it("sets the onboarding checklist and prints it", async () => {
    const { starterKits, deps: d } = deps();
    const out = await runCommand(buildOnboardingChecklistCommand(d), [
      "repo=Tell me which repository to watch",
      "slack=Invite the bot = your channel",
    ]);
    expect(starterKits.setOnboardingChecklist.mutate).toHaveBeenCalledWith({
      agentId: AGENT,
      steps: [
        { id: "repo", label: "Tell me which repository to watch" },
        { id: "slack", label: "Invite the bot = your channel" },
      ],
    });
    expect(out).toBe(
      "Onboarding checklist: 1/2 done\n[x] repo: Tell me which repository to watch\n[ ] slack: Invite the bot = your channel\n",
    );
  });

  // TEST_SCENARIO: a step that is not <id>=<label> is refused and nothing is sent.
  it("refuses a malformed step before sending anything", async () => {
    const { starterKits, deps: d } = deps();
    await runCommand(
      buildOnboardingChecklistCommand(d),
      ["repo=Tell me", "just-a-label"],
      EXIT_INVALID_INPUT,
    );
    expect(commandOutput.stderr).toContain('invalid step "just-a-label"');
    expect(starterKits.setOnboardingChecklist.mutate).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: tick, complete, report-update and cancel-update each call their one procedure for the agent it runs in, the commit as given.
  it("ticks, completes, reports and cancels", async () => {
    const { starterKits, deps: d } = deps();
    const ticked = await runCommand(buildOnboardingTickCommand(d), [
      "repo",
      "--json",
    ]);
    expect(starterKits.completeOnboardingStep.mutate).toHaveBeenCalledWith({
      agentId: AGENT,
      id: "repo",
    });
    expect(JSON.parse(ticked)).toEqual({
      steps: expect.arrayContaining([expect.objectContaining({ id: "repo" })]),
    });
    expect(await runCommand(buildOnboardingCompleteCommand(d), [])).toContain(
      "Onboarding marked complete",
    );
    expect(starterKits.completeOnboarding.mutate).toHaveBeenCalledWith({
      agentId: AGENT,
    });
    expect(await runCommand(buildReportUpdateCommand(d), [COMMIT])).toBe(
      `Kit update to ${COMMIT} recorded.\n`,
    );
    expect(starterKits.reportUpdated.mutate).toHaveBeenCalledWith({
      agentId: AGENT,
      commit: COMMIT,
    });
    expect(await runCommand(buildCancelUpdateCommand(d), [])).toBe(
      "Kit update cancelled.\n",
    );
    expect(starterKits.cancelUpdate.mutate).toHaveBeenCalledWith({
      agentId: AGENT,
    });
  });

  // TEST_SCENARIO: --agent names another agent by name, and the call carries its id; with no --agent outside an agent's sandbox the command asks for one and sends nothing.
  it("acts on the agent --agent names, and asks for one outside a sandbox", async () => {
    const { starterKits, deps: d } = deps();
    await runCommand(buildOnboardingCompleteCommand(d), [
      "--agent",
      "reviewer",
    ]);
    expect(starterKits.completeOnboarding.mutate).toHaveBeenCalledWith({
      agentId: OTHER,
    });
    vi.stubEnv("PLATFORM_AGENT_ID", "");
    const empty = deps();
    await runCommand(
      buildCancelUpdateCommand(empty.deps),
      [],
      EXIT_INVALID_INPUT,
    );
    expect(commandOutput.stderr).toContain("--agent <agent>");
    expect(empty.starterKits.cancelUpdate.mutate).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: a refusal from the server, such as a key whose owner switched schedules off, is printed and exits 1.
  it("prints the server's refusal", async () => {
    const { starterKits, deps: d } = deps();
    const refusal = Object.assign(
      new Error("The key does not hold schedules:manage."),
      { data: { code: "FORBIDDEN" } },
    );
    starterKits.completeOnboarding.mutate.mockRejectedValueOnce(refusal);
    await runCommand(
      buildOnboardingCompleteCommand(d),
      [],
      EXIT_RUNTIME_FAILURE,
    );
    expect(commandOutput.stderr).toContain(
      "The key does not hold schedules:manage.",
    );
    expect(commandOutput.stdout).toBe("");
  });
});
