// TEST_OVERVIEW: `dam metrics` tells which sub-agent of an Agent cost what, as the platform tool it replaces did. The rows come from the spend breakdown the command already reads: each sub-agent is one line however many units it spent in, the Agent's own calls are not a sub-agent, and the sub-agents beyond those the server lists are one line of their own. The JSON carries the same rows. Narrowed to one session, there are none.
import type { SpendBreakdown } from "api-server-api";
import { describe, expect, it, vi } from "vitest";
import type { AgentService } from "../modules/agent/index.js";
import type { AgentView } from "../modules/agent/domain/agent-view.js";
import { buildMetricsCommand } from "../modules/metrics/commands/show.js";
import type { TrpcClient } from "../modules/shared/trpc/trpc-client.js";
import {
  captureCommandOutput,
  commandOutput,
  ok,
  okPreflightDeps,
  runCommand,
} from "./command-harness.js";

captureCommandOutput();

const BUILDER: AgentView = {
  id: "agent-00000000000000b1",
  name: "builder",
  templateId: "claude-code",
  image: "claude-code:latest",
  state: "hibernated",
  channels: [],
};

const row = (
  agentId: string,
  agentName: string,
  unit: "usd" | "usd_list",
  costMicros: number,
  calls: number,
) => ({ agentId, agentName, unit, costMicros, calls, awaitingCalls: 0 });

const BREAKDOWN = {
  from: "2026-12-05",
  to: "2026-12-11",
  totals: [{ unit: "usd", costMicros: 12_300_000, calls: 42 }],
  byDay: [],
  byAgent: [],
  byModel: [],
  byConnection: [],
  modelTimeMs: 0,
  bySessionType: [],
  byCallingAgent: [
    row("agent-00000000000000c1", "tester", "usd", 2_500_000, 4),
    row("agent-00000000000000c1", "tester", "usd_list", 1_000_000, 1),
    row(BUILDER.id, "builder", "usd", 9_000_000, 30),
    row("agent-00000000000000c2", "reviewer", "usd", 500_000, 2),
  ],
  otherSubAgents: {
    count: 3,
    amounts: [{ unit: "usd", costMicros: 300_000, calls: 6, awaitingCalls: 0 }],
  },
} as unknown as SpendBreakdown;

function metrics(args: string[]) {
  const trpc = {
    spend: {
      metering: {
        query: async () => ({
          startedAt: "2026-12-01T00:00:00.000Z",
          startDay: "2026-12-01",
        }),
      },
      breakdown: { query: async () => BREAKDOWN },
      sessions: { query: async () => ({ rows: [], truncated: false }) },
      calls: { query: async () => ({ calls: [] }) },
    },
    metrics: { overview: { query: async () => ({ contextPerCall: [] }) } },
  } as unknown as TrpcClient;
  return runCommand(
    buildMetricsCommand({
      ...okPreflightDeps(),
      buildTrpc: () => trpc,
      tokenProvider: { getValidAccessToken: vi.fn() } as never,
      createAgentService: () =>
        ({
          get: async () => ok(BUILDER),
          list: async () => ok([BUILDER]),
        }) as unknown as AgentService,
      createSessionsPort: vi.fn(),
    }),
    [BUILDER.id, ...args],
  );
}

describe("dam metrics, by sub-agent", () => {
  // TEST_SCENARIO: the report has one line per sub-agent with its calls and its spend in every unit, none for the Agent itself, and one line for the sub-agents the server did not list one by one.
  it("lists each sub-agent once and the rest as one line", async () => {
    const out = await metrics([]);
    const section = out.slice(
      out.indexOf("SPEND BY SUB-AGENT"),
      out.indexOf("\nSESSIONS\n"),
    );
    expect(section).toMatch(/tester\s+5\s+\$2\.50; /);
    expect(section).toMatch(/reviewer\s+2\s+\$0\.50/);
    expect(section).toMatch(/3 more\s+6\s+\$0\.30/);
    expect(section).not.toContain("builder");
  });

  // TEST_SCENARIO: the JSON carries the sub-agents' rows and the rest, without the Agent's own row.
  it("carries the sub-agent rows in the JSON", async () => {
    const parsed = JSON.parse(await metrics(["--json"])) as {
      bySubAgent: { agentId: string }[];
      otherSubAgents: { count: number };
    };
    expect(parsed.bySubAgent.map((r) => r.agentId)).toEqual([
      "agent-00000000000000c1",
      "agent-00000000000000c1",
      "agent-00000000000000c2",
    ]);
    expect(parsed.otherSubAgents.count).toBe(3);
  });

  // TEST_SCENARIO: narrowed to one session, the breakdown is not the session's, so no sub-agent rows are shown.
  it("shows no sub-agent rows for one session", async () => {
    const parsed = JSON.parse(
      await metrics(["--session", "sess-1", "--json"]),
    ) as { bySubAgent: unknown; otherSubAgents: unknown };
    expect(parsed.bySubAgent).toBeNull();
    expect(parsed.otherSubAgents).toBeNull();
    expect(commandOutput.stderr).toBe("");
  });
});
