// TEST_OVERVIEW: `dam spend limit set` and `clear` send the limit's scope and amount, and the server decides whether the caller may set it. They work with an Agent's own key on its sub-agent. Such a key may not list its owner's connections, so `--connection` reads a name among the connections the sub-agent holds. A refusal of the server is printed in the server's words.
import { TRPCClientError } from "@trpc/client";
import { describe, expect, it, vi } from "vitest";
import type { AgentService } from "../modules/agent/index.js";
import type { AgentView } from "../modules/agent/domain/agent-view.js";
import {
  EXIT_INVALID_INPUT,
  EXIT_RUNTIME_FAILURE,
} from "../modules/shared/exit-codes.js";
import { buildLimitCommand } from "../modules/spend/commands/limit.js";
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
const KEY = { id: "conn-key", name: "anthropic", templateId: "anthropic" };
const PLAN = { id: "conn-plan", name: "bob", templateId: "bob" };
const agents = {
  list: async () =>
    ok([
      { id: BUILDER, name: "builder", channels: [] },
      { id: TESTER, name: "tester", channels: [], parentId: BUILDER },
    ] as unknown as AgentView[]),
} as unknown as AgentService;

function refusal(message: string): Error {
  return TRPCClientError.from({
    error: { code: -32003, message, data: { code: "FORBIDDEN" } },
  } as never);
}

const LIST_REFUSED = "This key may not list the account's connections.";

function server(
  caller: "the owner" | "an Agent's key",
  setLimit: (input: unknown) => Promise<void> = async () => {},
) {
  const mutate = vi.fn(setLimit);
  const accountMutate = vi.fn(async (_input: unknown) => {});
  const getAgentConnections = vi.fn(
    async ({ agentId }: { agentId: string }) => ({
      connections:
        agentId === TESTER ? [{ connectionId: KEY.id, connection: KEY }] : [],
    }),
  );
  return {
    mutate,
    accountMutate,
    getAgentConnections,
    deps: {
      ...okPreflightDeps(),
      createAgentService: () => agents,
      buildTrpc: () =>
        ({
          connections: {
            list: {
              query: async () => {
                if (caller === "an Agent's key") throw refusal(LIST_REFUSED);
                return [KEY, PLAN];
              },
            },
            getAgentConnections: { query: getAgentConnections },
          },
          spend: {
            setLimit: { mutate },
            setAccountLimit: { mutate: accountMutate },
          },
        }) as never,
    },
  };
}

describe("dam spend limit", () => {
  // TEST_SCENARIO: a limit across providers names the Agent and dollars; no connection is read, so an Agent's own key sets it on its sub-agent as the owner does
  it("sets an Agent's limit in dollars", async () => {
    const s = server("an Agent's key");
    const out = await runCommand(buildLimitCommand(s.deps), [
      "set",
      "tester",
      "--usd",
      "2",
    ]);

    expect(s.mutate).toHaveBeenCalledWith({
      scope: { kind: "agent", agentId: TESTER },
      amountMicros: 2_000_000,
    });
    expect(s.getAgentConnections).not.toHaveBeenCalled();
    expect(out).toContain(
      "The Agent spend limit of tester is now $2.00 a day.",
    );
  });

  // TEST_SCENARIO: clearing sends the scope with no amount
  it("clears an Agent's limit", async () => {
    const s = server("an Agent's key");
    const out = await runCommand(buildLimitCommand(s.deps), [
      "clear",
      "tester",
    ]);

    expect(s.mutate).toHaveBeenCalledWith({
      scope: { kind: "agent", agentId: TESTER },
      amountMicros: null,
    });
    expect(out).toContain("tester has no Agent spend limit now.");
  });

  // TEST_SCENARIO: the owner names a connection the account has; it is read from the account's list, and no Agent's grants are read
  it("reads a connection among the account's for the owner", async () => {
    const s = server("the owner");
    await runCommand(buildLimitCommand(s.deps), [
      "set",
      "tester",
      "--connection",
      "bob",
      "--amount",
      "0.5",
    ]);

    expect(s.mutate).toHaveBeenCalledWith({
      scope: { kind: "connection", agentId: TESTER, connectionId: PLAN.id },
      amountMicros: 500_000,
    });
    expect(s.getAgentConnections).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: an Agent's own key is refused the account's list, so the name is read among the connections the sub-agent named holds, and the limit is sent for that connection
  it("reads a connection among the sub-agent's for an Agent's key", async () => {
    const s = server("an Agent's key");
    const out = await runCommand(buildLimitCommand(s.deps), [
      "set",
      "tester",
      "--connection",
      "anthropic",
      "--amount",
      "1",
    ]);

    expect(s.getAgentConnections).toHaveBeenCalledWith({ agentId: TESTER });
    expect(s.mutate).toHaveBeenCalledWith({
      scope: { kind: "connection", agentId: TESTER, connectionId: KEY.id },
      amountMicros: 1_000_000,
    });
    expect(out).toContain(
      "The anthropic spend limit of tester is now $1.00 a day.",
    );
  });

  // TEST_SCENARIO: an Agent's own key names a connection the sub-agent does not hold; nothing is sent, and the error says where the name was read
  it("sends nothing for a connection the sub-agent does not hold", async () => {
    const s = server("an Agent's key");
    await runCommand(
      buildLimitCommand(s.deps),
      ["set", "tester", "--connection", "bob", "--amount", "1"],
      EXIT_INVALID_INPUT,
    );

    expect(s.mutate).not.toHaveBeenCalled();
    expect(commandOutput.stderr).toContain(
      "error: no connection of that name among the ones tester holds: bob",
    );
  });

  // TEST_SCENARIO: a limit for all Agents is set on the account, so it goes to the account's own call and never to the call that names an Agent
  it("sends a limit for all Agents to the account's call", async () => {
    const s = server("the owner");
    const out = await runCommand(buildLimitCommand(s.deps), [
      "set",
      "--me",
      "--usd",
      "50",
    ]);

    expect(s.accountMutate).toHaveBeenCalledWith({
      scope: { kind: "owner" },
      amountMicros: 50_000_000,
    });
    expect(s.mutate).not.toHaveBeenCalled();
    expect(out).toContain("Your spend limit (all Agents) is now $50.00 a day.");
  });

  // TEST_SCENARIO: an Agent's own key sets a limit for all Agents on a connection; there is no Agent whose connections stand in, so the server's refusal of the list is printed and nothing is sent
  it("prints the server's refusal of the list for a limit for all Agents", async () => {
    const s = server("an Agent's key");
    await runCommand(
      buildLimitCommand(s.deps),
      ["set", "--me", "--connection", "anthropic", "--amount", "1"],
      EXIT_RUNTIME_FAILURE,
    );

    expect(s.mutate).not.toHaveBeenCalled();
    expect(s.accountMutate).not.toHaveBeenCalled();
    expect(commandOutput.stderr).toContain(LIST_REFUSED);
  });

  // TEST_SCENARIO: the server refuses the limit, here because it is higher than the parent's own; the user reads the server's sentence, and the command fails
  it("prints the server's refusal of the limit, and fails", async () => {
    const sentence =
      "A sub-agent's spend limit is no higher than its parent's own limit of the same kind: builder has $10.00 a day. The owner, signed in, sets a higher one.";
    const s = server("an Agent's key", async () => {
      throw refusal(sentence);
    });
    const out = await runCommand(
      buildLimitCommand(s.deps),
      ["set", "tester", "--usd", "11"],
      EXIT_RUNTIME_FAILURE,
    );

    expect(commandOutput.stderr).toContain(sentence);
    expect(out).toBe("");
  });
});
