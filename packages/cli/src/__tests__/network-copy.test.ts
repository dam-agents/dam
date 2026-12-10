// TEST_OVERVIEW: `dam network copy` asks the server to copy a sub-agent's parent's network rules for one host. It sends the sub-agent and the host and nothing else, so what is copied is decided by the server. Before it sends, it reads the rules of both Agents to warn when the copy restarts the sub-agent's network gateway, as `dam network create` does. A refusal of the server is printed in the server's words.
import { TRPCClientError } from "@trpc/client";
import { describe, expect, it, vi } from "vitest";
import type { AgentService } from "../modules/agent/index.js";
import type { AgentView } from "../modules/agent/domain/agent-view.js";
import { buildCopyCommand } from "../modules/egress/commands/copy.js";
import {
  EXIT_INVALID_INPUT,
  EXIT_RUNTIME_FAILURE,
} from "../modules/shared/exit-codes.js";
import {
  captureCommandOutput,
  commandOutput,
  ok,
  okPreflightDeps,
  runCommand,
} from "./command-harness.js";

captureCommandOutput();

const BUILDER = "agent-00000000000000b1";
const TESTER = "agent-00000000000000c2";
const agents = {
  list: async () =>
    ok([
      { id: BUILDER, name: "builder", channels: [] },
      { id: TESTER, name: "tester", channels: [], parentId: BUILDER },
    ] as unknown as AgentView[]),
} as unknown as AgentService;

const rule = (
  agentId: string,
  host: string,
  over: { method?: string; pathPattern?: string; verdict?: string } = {},
) => ({
  id: `${agentId}-${host}-${over.method ?? "*"}`,
  agentId,
  host,
  method: "*",
  pathPattern: "*",
  verdict: "allow",
  source: "manual",
  ...over,
});

function server(
  rules: Record<string, ReturnType<typeof rule>[]>,
  copy: (input: { agentId: string; host: string }) => Promise<unknown>,
) {
  const listForAgent = vi.fn(async ({ agentId }: { agentId: string }) => [
    ...(rules[agentId] ?? []),
  ]);
  const mutate = vi.fn(copy);
  return {
    listForAgent,
    mutate,
    deps: {
      ...okPreflightDeps(),
      createAgentService: () => agents,
      buildTrpc: () =>
        ({
          egressRules: {
            listForAgent: { query: listForAgent },
            copy: { mutate },
          },
        }) as never,
    },
  };
}

function refusal(message: string): Error {
  return TRPCClientError.from({
    error: { code: -32003, message, data: { code: "FORBIDDEN" } },
  } as never);
}

describe("dam network copy", () => {
  // TEST_SCENARIO: the sub-agent is named by name; the call carries its id and the host as typed, and the count printed is what the server wrote
  it("sends the sub-agent and the host, and prints what the server wrote", async () => {
    const s = server({}, async ({ host }) => ({
      host,
      written: [rule(TESTER, host, { verdict: "deny", method: "DELETE" })],
    }));
    const out = await runCommand(buildCopyCommand(s.deps), [
      "tester",
      "--host",
      "api.weather.test",
      "--yes",
    ]);

    expect(s.mutate).toHaveBeenCalledTimes(1);
    expect(s.mutate).toHaveBeenCalledWith({
      agentId: TESTER,
      host: "api.weather.test",
    });
    expect(s.listForAgent).not.toHaveBeenCalled();
    expect(out).toContain("✓ Copied 1 rule(s) for api.weather.test to tester.");
  });

  // TEST_SCENARIO: the server writes nothing because the sub-agent already holds every rule of its parent for the host; the command says so instead of a count of zero
  it("says when the sub-agent already holds the rules", async () => {
    const s = server({}, async ({ host }) => ({ host, written: [] }));
    const out = await runCommand(buildCopyCommand(s.deps), [
      "tester",
      "--host",
      "api.weather.test",
      "--yes",
    ]);
    expect(out).toContain(
      "✓ tester already holds these rules for api.weather.test.",
    );
  });

  // TEST_SCENARIO: the parent's rule for the host names a method, so the copy makes the sub-agent's gateway inspect that host and restart; on stdin that is no terminal the command stops before it sends, and asks for --yes
  it("stops before a copy that restarts the gateway, without --yes", async () => {
    const s = server(
      {
        [BUILDER]: [
          rule(BUILDER, "API.weather.test", { method: "GET" }),
          rule(BUILDER, "api.news.test", { method: "GET" }),
        ],
        [TESTER]: [],
      },
      async () => {
        throw new Error("must not be sent");
      },
    );
    await runCommand(
      buildCopyCommand(s.deps),
      ["tester", "--host", "api.weather.test"],
      EXIT_INVALID_INPUT,
    );

    expect(s.listForAgent.mock.calls.map(([q]) => q.agentId).sort()).toEqual([
      BUILDER,
      TESTER,
    ]);
    expect(s.mutate).not.toHaveBeenCalled();
    expect(commandOutput.stderr).toContain(
      "this copy restarts the network gateway; pass --yes",
    );
  });

  // TEST_SCENARIO: the parent's rule for the named host is host-wide and the one that names a method is for another host, so the copy changes no inspection, and the command sends it without a question
  it("sends a copy that restarts nothing without a question", async () => {
    const s = server(
      {
        [BUILDER]: [
          rule(BUILDER, "api.weather.test"),
          rule(BUILDER, "api.news.test", { method: "GET" }),
        ],
        [TESTER]: [],
      },
      async ({ host }) => ({ host, written: [rule(TESTER, host)] }),
    );
    await runCommand(buildCopyCommand(s.deps), [
      "tester",
      "--host",
      "api.weather.test",
    ]);
    expect(s.mutate).toHaveBeenCalledTimes(1);
    expect(commandOutput.stderr).toBe("");
  });

  // TEST_SCENARIO: the server refuses the copy, here because the sub-agent holds a deny for the host; the user reads the server's sentence, and the command fails
  it("prints the server's refusal, and fails", async () => {
    const sentence =
      "tester holds a deny for api.weather.test that the copy would lift; the owner changes it.";
    const s = server({}, async () => {
      throw refusal(sentence);
    });
    await runCommand(
      buildCopyCommand(s.deps),
      ["tester", "--host", "api.weather.test", "--yes"],
      EXIT_RUNTIME_FAILURE,
    );
    expect(commandOutput.stderr).toContain(sentence);
  });
});
