// TEST_OVERVIEW: the tool an Agent reads its spend limits with names the limit that stops it first. For a sub-agent that can be a limit of its parent, which counts the sub-agent's calls too, and the tool says so instead of calling it the Agent's own.
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { SpendLimitView, SpendStatus } from "api-server-api";
import { describe, expect, it } from "vitest";

import { registerSpendLimitsTool } from "../../apps/harness-api-server/spend-limits-tool.js";

const DOLLAR = 1_000_000;

const limit = (
  id: string,
  scope: SpendLimitView["scope"],
  left: number,
): SpendLimitView => ({
  id,
  scope,
  unit: "usd",
  amountMicros: 10 * DOLLAR,
  extensions: 0,
  effectiveMicros: 10 * DOLLAR,
  spentMicros: (10 - left) * DOLLAR,
  leftMicros: left * DOLLAR,
  state: "ok",
});

async function read(agentId: string, status: SpendStatus) {
  let handler: (() => Promise<{ content: { text: string }[] }>) | undefined;
  registerSpendLimitsTool(
    {
      tool: (...args: unknown[]) => {
        handler = args.at(-1) as typeof handler;
      },
    } as unknown as McpServer,
    { agentId, status: async () => status },
  );
  const result = await handler!();
  return JSON.parse(result.content[0]!.text) as {
    stopsFirst: { provider: string; limit: string }[];
  };
}

const status = (
  limits: SpendLimitView[],
  stopsFirst: { id: string; kind: "agent" | "connection" }[],
): SpendStatus => ({
  day: "2026-12-10",
  resetsAt: "2026-12-11T00:00:00.000Z",
  limits,
  ceiling: null,
  spent: [],
  spentByConnection: [],
  ownerSpentByConnection: [],
  binding: stopsFirst.map(({ id, kind }) => ({
    connectionId: kind === "connection" ? "conn-key" : null,
    connectionName: kind === "connection" ? "Anthropic" : null,
    unit: "usd",
    leftMicros: DOLLAR,
    stopsFirst: { kind, limitId: id, leftMicros: DOLLAR },
    others: [],
  })),
});

describe("the spend limits tool", () => {
  const limits = [
    limit("testers", { kind: "agent", agentId: "tester" }, 5),
    limit("builders", { kind: "agent", agentId: "builder" }, 1),
    limit(
      "builders-on-key",
      { kind: "connection", agentId: "builder", connectionId: "conn-key" },
      1,
    ),
  ];

  // TEST_SCENARIO: tester is a sub-agent of builder, and builder's limits have the least left. tester reads them as its parent's, across providers and on one provider.
  it("names a parent's limit as the parent's for a sub-agent", async () => {
    const answer = await read(
      "tester",
      status(limits, [
        { id: "builders", kind: "agent" },
        { id: "builders-on-key", kind: "connection" },
      ]),
    );
    expect(answer.stopsFirst).toEqual([
      {
        provider: "all paid providers",
        limit: "your parent's agent limit",
        left: "$1.00",
      },
      {
        provider: "Anthropic",
        limit: "your parent's limit on this provider",
        left: "$1.00",
      },
    ]);
  });

  // TEST_SCENARIO: the same limits read by builder, and tester's own limit read by tester: each is the reading Agent's own.
  it("names an Agent's own limit as its own", async () => {
    const builders = await read(
      "builder",
      status(limits, [{ id: "builders", kind: "agent" }]),
    );
    expect(builders.stopsFirst).toMatchObject([{ limit: "your agent limit" }]);
    const testers = await read(
      "tester",
      status(limits, [{ id: "testers", kind: "agent" }]),
    );
    expect(testers.stopsFirst).toMatchObject([{ limit: "your agent limit" }]);
  });
});
