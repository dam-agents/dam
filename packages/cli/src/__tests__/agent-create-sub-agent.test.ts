// TEST_OVERVIEW: `dam agent create <name> --parent <ref>` makes a sub-agent through the one call the server offers for it. The call carries a closed list of fields and never the ordinary create; a flag that would hand the sub-agent a template, a provider, a connection, a setting or an environment variable is refused by name before any call; a refusal of the server is printed in its words with a failing exit, and a call that never reached the server says so as every command does. The list of Agents names each sub-agent's parent.
import { TRPCClientError } from "@trpc/client";
import { describe, expect, it, vi } from "vitest";
import { buildCreateCommand } from "../modules/agent/commands/create.js";
import { agentRows } from "../modules/agent/commands/list.js";
import type { AgentView } from "../modules/agent/domain/agent-view.js";
import type { TrpcClient } from "../modules/shared/trpc/trpc-client.js";
import {
  EXIT_AGENT_NOT_RESOLVED,
  EXIT_INVALID_INPUT,
  EXIT_RUNTIME_FAILURE,
  EXIT_SUCCESS,
} from "../modules/shared/exit-codes.js";
import {
  captureCommandOutput,
  commandOutput,
  ok,
  okPreflightDeps,
  runCommand,
} from "./command-harness.js";

captureCommandOutput();

const builder: AgentView = {
  id: "agent-00000000000000b1",
  name: "builder",
  templateId: "claude-code",
  image: "claude-code:latest",
  state: "running",
  channels: [],
};

const tester: AgentView = {
  ...builder,
  id: "agent-00000000000000c1",
  name: "tester",
  state: "starting",
  parentId: builder.id,
};

function setup(agents: AgentView[] = [builder]) {
  const create = vi.fn();
  const createSubAgent = vi.fn().mockResolvedValue(tester);
  const listTemplates = vi.fn();
  const trpc = {
    templates: { list: { query: listTemplates } },
    agents: {
      create: { mutate: create },
      createSubAgent: { mutate: createSubAgent },
    },
  } as unknown as TrpcClient;
  const command = buildCreateCommand({
    ...okPreflightDeps(),
    buildTrpc: () => trpc,
    createAgentService: () => ({
      list: vi.fn().mockResolvedValue(ok(agents)),
      get: vi.fn(async (id: string) =>
        ok(agents.find((a) => a.id === id) ?? null),
      ),
      deleteAgent: vi.fn(),
      restart: vi.fn(),
      setDisabled: vi.fn(),
      sleep: vi.fn(),
      linkTicket: vi.fn(),
      wake: vi.fn(),
      updateIdentity: vi.fn(),
      unlockedCharacters: vi.fn(),
      runtimeFleet: vi.fn(),
    }),
  });
  const run = (args: string[], exitCode: number) =>
    runCommand(command, ["tester", ...args], exitCode);
  return { run, create, createSubAgent, listTemplates };
}

describe("dam agent create --parent", () => {
  /** TEST_SCENARIO: the parent is named by its name or by its id. The one
   * call for sub-agents gets the parent's id and the name, and nothing else;
   * the ordinary create and the template list are never called. */
  it.each([builder.name, builder.id])(
    "makes a sub-agent of the parent named by %s",
    async (ref) => {
      const { run, create, createSubAgent, listTemplates } = setup();
      const out = await run(["--parent", ref], EXIT_SUCCESS);
      expect(createSubAgent).toHaveBeenCalledWith({
        parentId: builder.id,
        name: "tester",
      });
      expect(create).not.toHaveBeenCalled();
      expect(listTemplates).not.toHaveBeenCalled();
      expect(out).toBe(
        `✓ Created agent "tester" (${tester.id}), a sub-agent of "builder". State: starting.\n` +
          `[tester](platform://agent?id=${tester.id})\n`,
      );
    },
  );

  /** TEST_SCENARIO: the last line is the link the agent pastes into its
   * reply for the chat to show the sub-agent's card. A new sub-agent has no
   * session yet, so the link names the Agent alone; the brackets and
   * backslashes of its name are escaped, so they cannot end the link's text
   * early. */
  it("prints the sub-agent's link, with no session and its name escaped", async () => {
    const { run, createSubAgent } = setup();
    createSubAgent.mockResolvedValue({ ...tester, name: "a]b[c\\" });
    const out = await run(["--parent", "builder"], EXIT_SUCCESS);
    expect(out.split("\n").at(-2)).toBe(
      `[a\\]b\\[c\\\\](platform://agent?id=${tester.id})`,
    );
  });

  /** TEST_SCENARIO: the flags a sub-agent takes are sent as they are, and
   * --json prints what the server answered, parent included. */
  it("sends the description, harness and model, and prints the answer as JSON", async () => {
    const { run, createSubAgent } = setup();
    const out = await run(
      [
        "--parent",
        "builder",
        "--description",
        "Runs the tests",
        "--harness",
        "pi",
        "--model",
        "openai/gpt-test",
        "--json",
      ],
      EXIT_SUCCESS,
    );
    expect(createSubAgent).toHaveBeenCalledWith({
      parentId: builder.id,
      name: "tester",
      description: "Runs the tests",
      harness: "pi",
      model: "openai/gpt-test",
    });
    expect(JSON.parse(out)).toEqual(tester);
  });

  /** TEST_SCENARIO: each flag that would grant the sub-agent something of the
   * caller's own choosing. The command names the flag and makes no call. */
  it.each([
    ["--template", "claude-code"],
    ["--provider", "conn-1"],
    ["--kit", "spotlights"],
    ["--connection", "github"],
    ["--slack-channel", "C1"],
    ["--skip-schedule", "nightly"],
    ["--setting", "effort=high"],
    ["--env", "TOKEN=1"],
  ])("refuses %s with --parent", async (flag, value) => {
    const { run, create, createSubAgent } = setup();
    await run(["--parent", "builder", flag, value], EXIT_INVALID_INPUT);
    expect(commandOutput.stderr).toContain(
      `error: ${flag} cannot go with --parent`,
    );
    expect(create).not.toHaveBeenCalled();
    expect(createSubAgent).not.toHaveBeenCalled();
  });

  /** TEST_SCENARIO: a parent the caller does not see. Nothing is made. */
  it("fails when no agent matches the parent", async () => {
    const { run, createSubAgent } = setup();
    await run(["--parent", "scratch"], EXIT_AGENT_NOT_RESOLVED);
    expect(commandOutput.stderr).toContain('no agent named "scratch"');
    expect(createSubAgent).not.toHaveBeenCalled();
  });

  /** TEST_SCENARIO: the server refuses, as it does a sub-agent that asks for
   * a sub-agent of its own. The command prints the server's sentence and
   * fails. */
  it("prints the server's refusal and fails", async () => {
    const { run, createSubAgent } = setup();
    createSubAgent.mockRejectedValue(
      TRPCClientError.from({
        error: {
          code: -32003,
          message:
            "A sub-agent has no sub-agents: sub-agents are one level deep.",
          data: { code: "FORBIDDEN" },
        },
      } as never),
    );
    await run(["--parent", "builder"], EXIT_RUNTIME_FAILURE);
    expect(commandOutput.stderr).toBe(
      'error: failed to create a sub-agent of "builder": A sub-agent has no sub-agents: sub-agents are one level deep.\n',
    );
    expect(commandOutput.stdout).toBe("");
  });

  /** TEST_SCENARIO: the call never reaches the server, as when the agent's
   * gateway restarts under it. The command says it could not reach the
   * server, in the words every other command uses, so a caller that runs a
   * command again on that line runs this one again too. */
  it("says it cannot reach the server when the call never got an answer", async () => {
    const { run, createSubAgent } = setup();
    createSubAgent.mockRejectedValue(
      new TRPCClientError("fetch failed", {
        cause: new TypeError("fetch failed"),
      }),
    );
    await run(["--parent", "builder"], EXIT_RUNTIME_FAILURE);
    expect(commandOutput.stderr).toMatch(
      /^error: cannot reach server `[^`]+`: fetch failed\n$/,
    );
  });
});

describe("the list of Agents", () => {
  /** TEST_SCENARIO: no listed Agent is a sub-agent. The table is the four
   * columns it always was. */
  it("has no PARENT column when no agent is a sub-agent", () => {
    expect(agentRows([builder])).toEqual([
      ["NAME", "ID", "TEMPLATE", "STATE"],
      ["builder", builder.id, "claude-code", "running"],
    ]);
  });

  /** TEST_SCENARIO: a parent and its sub-agent are listed. The sub-agent's
   * row names its parent. A sub-agent that lists only itself shows its
   * parent's id, since it does not see the parent. */
  it("names the parent of each sub-agent, or its id when the parent is not listed", () => {
    expect(agentRows([tester, builder])).toEqual([
      ["NAME", "ID", "TEMPLATE", "STATE", "PARENT"],
      ["builder", builder.id, "claude-code", "running", "-"],
      ["tester", tester.id, "claude-code", "starting", "builder"],
    ]);
    expect(agentRows([tester])[1]).toEqual([
      "tester",
      tester.id,
      "claude-code",
      "starting",
      builder.id,
    ]);
  });
});
