// TEST_OVERVIEW: `dam approval list` marks a request that the owner answers for a sub-agent and its parent, with the parent's id, so an approve in the terminal never opens the parent unsaid.
import { describe, expect, it } from "vitest";
import type { ApprovalView } from "api-server-api";
import { buildListCommand } from "../modules/approval/commands/list.js";
import {
  captureCommandOutput,
  okPreflightDeps,
  runCommand,
} from "./command-harness.js";

captureCommandOutput();

const request = (id: string, parentAgentId?: string) =>
  ({
    id,
    type: "ext_authz",
    agentId: "tester",
    status: "pending",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    payload: {
      kind: "ext_authz",
      host: "a.test",
      method: "GET",
      path: "/",
      ...(parentAgentId === undefined ? {} : { parentAgentId }),
    },
  }) as ApprovalView;

describe("dam approval list", () => {
  it("marks a request that is for the parent too", async () => {
    const rows = [request("req-both", "builder"), request("req-alone")];
    const out = await runCommand(
      buildListCommand({
        ...okPreflightDeps(),
        buildTrpc: () => ({
          approvals: { listForOwner: { query: async () => rows } },
        }),
        createAgentService: () => {
          throw new Error("no Agent was named");
        },
      } as never),
      [],
    );
    const lineOf = (id: string) =>
      out.split("\n").find((line) => line.startsWith(id));
    expect(lineOf("req-both")).toContain("also for its parent builder");
    expect(lineOf("req-alone")).toContain("a.test");
    expect(lineOf("req-alone")).not.toContain("parent");
  });
});
