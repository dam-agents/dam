// TEST_OVERVIEW: The `dam kb` commands, in place of the platform tools they replace: `status` reads the share of the knowledge base it names, and says when it is not shared; `refresh` asks the server to publish the share of the knowledge base it runs in, or the one `--agent` names, again, and prints the share it reports.
import { describe, expect, it, vi } from "vitest";
import type { KbShareView } from "api-server-api";
import type { AgentService } from "../modules/agent/index.js";
import type { AgentView } from "../modules/agent/domain/agent-view.js";
import {
  buildRefreshCommand,
  buildStatusCommand,
} from "../modules/kb/commands/kb.js";
import type { TrpcClient } from "../modules/shared/trpc/trpc-client.js";
import {
  captureCommandOutput,
  ok,
  okPreflightDeps,
  runCommand,
} from "./command-harness.js";

captureCommandOutput();

const HANDBOOK: AgentView = {
  id: "agent-00000000000000k1",
  name: "handbook",
  templateId: "claude-code",
  image: "claude-code:latest",
  state: "running",
  channels: [],
};

const SHARE: KbShareView = {
  agentId: HANDBOOK.id,
  publicName: "Handbook",
  roots: ["wiki"],
  publishState: "publishing",
  publishError: null,
  snapshotCreatedAt: "2026-12-10T00:00:00.000Z",
  documentCount: 12,
  totalSizeBytes: 2048,
  queryCount: 3,
  lastUsedAt: null,
  createdAt: "2026-11-01T00:00:00.000Z",
};

function deps(status: KbShareView | null) {
  const kbShares = {
    status: { query: vi.fn(async () => status) },
    republish: { mutate: vi.fn(async () => SHARE) },
  };
  return {
    kbShares,
    deps: {
      ...okPreflightDeps(),
      buildTrpc: () => ({ kbShares }) as unknown as TrpcClient,
      createAgentService: () =>
        ({
          get: async () => ok(HANDBOOK),
          list: async () => ok([HANDBOOK]),
        }) as unknown as AgentService,
    },
  };
}

describe("dam kb", () => {
  // TEST_SCENARIO: status reads the share of the knowledge base it names, and its JSON says when it is not shared.
  it("reads the share's status", async () => {
    const unshared = deps(null);
    expect(
      JSON.parse(
        await runCommand(buildStatusCommand(unshared.deps), [
          "handbook",
          "--json",
        ]),
      ),
    ).toEqual({ shared: false });
    expect(unshared.kbShares.status.query).toHaveBeenCalledWith({
      agentId: HANDBOOK.id,
    });
    const shared = deps(SHARE);
    const out = await runCommand(buildStatusCommand(shared.deps), ["handbook"]);
    expect(out).toContain('Shared as "Handbook", roots wiki');
    expect(out).toContain("12 documents");
  });

  // TEST_SCENARIO: refresh names the knowledge base it runs in, from PLATFORM_AGENT_ID, or the one --agent names by name, and prints the share the server reports.
  it("publishes the share again", async () => {
    vi.stubEnv("PLATFORM_AGENT_ID", "agent-00000000000000a1");
    try {
      const { kbShares, deps: d } = deps(SHARE);
      const out = await runCommand(buildRefreshCommand(d), []);
      expect(kbShares.republish.mutate).toHaveBeenCalledWith({
        agentId: "agent-00000000000000a1",
      });
      expect(out).toContain("Publishing again.");
      expect(out).toContain("Publish: publishing");
      await runCommand(buildRefreshCommand(d), ["--agent", "handbook"]);
      expect(kbShares.republish.mutate).toHaveBeenLastCalledWith({
        agentId: HANDBOOK.id,
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
