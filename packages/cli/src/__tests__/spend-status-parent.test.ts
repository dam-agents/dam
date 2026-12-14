// TEST_OVERVIEW: `dam spend status <agent>` for a sub-agent lists its parent's limits beside its own, since they count its calls too, as the platform tool it replaces did. A limit set on the parent is named as the parent's, in the table and in the line that says which limit stops it first. An Agent's own key may not list its owner's connections, so a connection limit is named from the status itself.
import type { SpendLimitView, SpendStatus } from "api-server-api";
import { TRPCClientError } from "@trpc/client";
import { describe, expect, it } from "vitest";
import type { AgentService } from "../modules/agent/index.js";
import type { AgentView } from "../modules/agent/domain/agent-view.js";
import { buildStatusCommand } from "../modules/spend/commands/status.js";
import type { TrpcClient } from "../modules/shared/trpc/trpc-client.js";
import {
  captureCommandOutput,
  ok,
  okPreflightDeps,
  runCommand,
} from "./command-harness.js";

captureCommandOutput();

const PARENT = "agent-00000000000000b1";
const TESTER: AgentView = {
  id: "agent-00000000000000c1",
  name: "tester",
  templateId: "claude-code",
  image: "claude-code:latest",
  state: "running",
  channels: [],
  parentId: PARENT,
};

const limit = (
  id: string,
  scope: SpendLimitView["scope"],
  leftMicros: number,
): SpendLimitView => ({
  id,
  scope,
  unit: "usd",
  amountMicros: 10_000_000,
  extensions: 0,
  effectiveMicros: 10_000_000,
  spentMicros: 10_000_000 - leftMicros,
  leftMicros,
  state: "ok",
});

const STATUS = {
  day: "2026-12-11",
  resetsAt: "2026-12-12T00:00:00.000Z",
  limits: [
    limit("own", { kind: "agent", agentId: TESTER.id }, 8_000_000),
    limit("parents", { kind: "agent", agentId: PARENT }, 2_000_000),
    limit(
      "parents-key",
      { kind: "connection", agentId: PARENT, connectionId: "conn-key" },
      5_000_000,
    ),
  ],
  ceiling: null,
  spent: [],
  spentByConnection: [],
  ownerSpentByConnection: [],
  binding: [
    {
      connectionId: "conn-key",
      connectionName: "anthropic",
      unit: "usd",
      leftMicros: 2_000_000,
      stopsFirst: { kind: "agent", limitId: "parents", leftMicros: 2_000_000 },
      candidates: [],
    },
  ],
} as unknown as SpendStatus;

function status() {
  const trpc = {
    spend: { status: { query: async () => STATUS } },
    connections: {
      list: {
        query: async () => {
          throw TRPCClientError.from({
            error: {
              code: -32003,
              message: "This key may not list the account's connections.",
              data: { code: "FORBIDDEN" },
            },
          } as never);
        },
      },
    },
  } as unknown as TrpcClient;
  return runCommand(
    buildStatusCommand({
      ...okPreflightDeps(),
      buildTrpc: () => trpc,
      createAgentService: () =>
        ({
          get: async () => ok(TESTER),
          list: async () => ok([TESTER]),
        }) as unknown as AgentService,
    }),
    [TESTER.id],
  );
}

describe("dam spend status for a sub-agent", () => {
  // TEST_SCENARIO: the sub-agent's own limit keeps its name, its parent's Agent limit and its parent's limit on a connection are named as the parent's, and the connection is named from the status although the key may not list connections.
  it("names its parent's limits as the parent's", async () => {
    const out = await status();
    expect(out).toMatch(/^Agent spend limit\s/m);
    expect(out).toMatch(/^Parent's Agent spend limit\s/m);
    expect(out).toMatch(/^Parent's anthropic spend limit\s/m);
  });

  // TEST_SCENARIO: the parent's Agent limit stops the sub-agent first, and the line says it is the parent's.
  it("says the parent's limit stops it first", async () => {
    const out = await status();
    expect(out).toContain(
      "Stops first on anthropic: the parent's Agent spend limit, $2.00 left.",
    );
  });
});
