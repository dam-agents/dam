/**
 * TEST_OVERVIEW: Knowledge base share freeze and existing-share maintenance.
 * Creating new shares must be refused with PRECONDITION_FAILED on both the
 * tRPC service and the agent MCP tool, while existing active shares stay
 * inspectable, refreshable (including narrowing share roots), rotatable, and
 * revocable.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { TRPCError } from "@trpc/server";
import type { Agent, ApiContext } from "api-server-api";
import { appRouter } from "api-server-api/router";
import { describe, expect, it, vi } from "vitest";
import { kbShareAgentOps } from "../../modules/kb-shares/compose.js";
import type { KbShareRow } from "../../modules/kb-shares/domain/types.js";
import { registerKbShareTools } from "../../modules/kb-shares/mcp-tools.js";
import {
  createKbSharesService,
  KB_SHARE_CREATION_PAUSED_MESSAGE,
} from "../../modules/kb-shares/services/kb-shares-service.js";

const ACTIVE_ROW: KbShareRow = {
  id: "kbs-0123456789ab",
  agentId: "kb-1",
  owner: "user-1",
  secret: "secret_0123456789abcdef0123456789abcdef01234",
  publicName: "Handbook",
  roots: ["wiki", "notes"],
  status: "active",
  snapshotId: "snap-1",
  snapshotManifestKey: "kb-shares/kbs-0123456789ab/snap-1/manifest.json",
  snapshotCreatedAt: new Date("2026-12-01T00:00:00.000Z"),
  documentCount: 4,
  totalSizeBytes: 1024,
  publishState: "idle",
  publishError: null,
  publishToken: null,
  staleSnapshots: [],
  queryCount: 7,
  lastUsedAt: new Date("2026-12-06T00:00:00.000Z"),
  dirtyAt: null,
  createdAt: new Date("2026-11-01T00:00:00.000Z"),
  updatedAt: new Date("2026-12-06T00:00:00.000Z"),
};

function makeKbAgent(id = "kb-1"): Agent {
  return {
    id,
    name: "Handbook",
    kbShareRoots: ["wiki"],
  } as Agent;
}

function makeHarness(initialRow: KbShareRow | null) {
  let active = initialRow ? { ...initialRow } : null;
  const order: string[] = [];
  const updateRoots = vi.fn(
    async (_agentId: string, roots: readonly string[]) => {
      order.push("updateRoots");
      if (!active) return false;
      active = { ...active, roots: [...roots] };
      return true;
    },
  );
  const requestFlush = vi.fn(async () => {
    order.push("requestFlush");
  });
  const unconfigurePod = vi.fn(async () => {});
  const purgeShareObjects = vi.fn(async () => {});
  const service = createKbSharesService({
    owner: "user-1",
    agents: {
      get: async (id) => (id === "kb-1" ? makeKbAgent(id) : null),
    },
    findActiveByAgent: async (agentId) =>
      active && active.agentId === agentId ? active : null,
    listActiveByOwner: async () => (active ? [active] : []),
    updateSecret: async (_agentId, secret) => {
      if (!active) return false;
      active = { ...active, secret };
      return true;
    },
    updateRoots,
    revokeByAgent: async (agentId) => {
      if (!active || active.agentId !== agentId) return null;
      const revoked = { ...active, status: "revoked" as const };
      active = null;
      return revoked;
    },
    purgeShareObjects,
    requestFlush,
    unconfigurePod,
  });
  const caller = appRouter.createCaller({
    kbShares: service,
    terms: { isAccepted: async () => true },
    user: {
      sub: "user-1",
      preferredUsername: "u",
      holder: { kind: "person" },
      agentIds: "*",
    },
  } as unknown as ApiContext);
  return {
    service,
    caller,
    order,
    updateRoots,
    requestFlush,
    unconfigurePod,
    purgeShareObjects,
  };
}

async function connectMcp(initialRow: KbShareRow | null) {
  const { service } = makeHarness(initialRow);
  const server = new McpServer({ name: "test", version: "1.0.0" });
  registerKbShareTools(server, {
    agentId: "kb-1",
    ops: kbShareAgentOps(service),
  });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await client.connect(clientTransport);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

describe("kb-shares service freeze", () => {
  // TEST_SCENARIO: An owner tries to create a new knowledge base share via tRPC while sharing is paused. Creation must fail with PRECONDITION_FAILED and explain that no new shares can be created.
  it("refuses kbShares.create with PRECONDITION_FAILED", async () => {
    const { service } = makeHarness(null);
    await expect(
      service.create({ agentId: "kb-1", roots: ["wiki"] }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof TRPCError &&
        err.code === "PRECONDITION_FAILED" &&
        err.message === KB_SHARE_CREATION_PAUSED_MESSAGE,
    );
  });

  // TEST_SCENARIO: Existing active shares in production must keep working while new creation is frozen. Status, list, reveal, rotate, refresh, and revoke all operate cleanly on an active share.
  it("keeps status, list, reveal, rotate, refresh, and revoke working for active shares", async () => {
    const { service, requestFlush, unconfigurePod, purgeShareObjects } =
      makeHarness(ACTIVE_ROW);

    const status = await service.status("kb-1");
    expect(status?.agentId).toBe("kb-1");
    expect((await service.list()).map((s) => s.agentId)).toEqual(["kb-1"]);

    const revealed = await service.reveal("kb-1");
    expect(revealed.shareString).toBe(
      `kbshare_0123456789ab_${ACTIVE_ROW.secret}`,
    );

    const rotated = await service.rotate("kb-1");
    expect(rotated.shareString).not.toBe(revealed.shareString);
    expect(rotated.shareString).toMatch(/^kbshare_0123456789ab_/);

    const refreshed = await service.refresh({ agentId: "kb-1" });
    expect(refreshed.agentId).toBe("kb-1");
    expect(requestFlush).toHaveBeenCalledWith("kb-1");

    await service.revoke("kb-1");
    expect(await service.status("kb-1")).toBeNull();
    expect(unconfigurePod).toHaveBeenCalledWith("kb-1");
    expect(purgeShareObjects).toHaveBeenCalledTimes(1);
  });

  // TEST_SCENARIO: A v0.3.5 client narrows an existing share's roots via tRPC kbShares.refresh({ agentId, roots }). The router schema must preserve roots, and refresh must persist the updated roots before queuing the publish.
  it("updates share roots before queuing publish when refresh receives roots", async () => {
    const { caller, order, updateRoots, requestFlush } =
      makeHarness(ACTIVE_ROW);

    const refreshed = await caller.kbShares.refresh({
      agentId: "kb-1",
      roots: ["wiki"],
    });
    expect(updateRoots).toHaveBeenCalledWith("kb-1", ["wiki"]);
    expect(requestFlush).toHaveBeenCalledWith("kb-1");
    expect(order).toEqual(["updateRoots", "requestFlush"]);
    expect(refreshed.roots).toEqual(["wiki"]);
  });

  // TEST_SCENARIO: An agent on an unshared knowledge base invokes share_knowledge_base through the production MCP wiring. The tool must return an error result with the paused message instead of creating a share.
  it("refuses new shares through MCP share_knowledge_base", async () => {
    const { client, close } = await connectMcp(null);
    try {
      const result = await client.callTool({
        name: "share_knowledge_base",
        arguments: {},
      });
      expect(result.isError).toBe(true);
      const text = (result.content as { type: string; text?: string }[])
        .map((c) => c.text ?? "")
        .join("");
      expect(text).toBe(KB_SHARE_CREATION_PAUSED_MESSAGE);
    } finally {
      await close();
    }
  });

  // TEST_SCENARIO: An agent on an already-shared knowledge base invokes share_knowledge_base through the production MCP wiring. Because the share already exists, it returns the current share status without creating a new share.
  it("returns existing status for an active share through MCP share_knowledge_base", async () => {
    const { client, close } = await connectMcp(ACTIVE_ROW);
    try {
      const result = await client.callTool({
        name: "share_knowledge_base",
        arguments: {},
      });
      expect(result.isError).toBeUndefined();
      const text = (result.content as { type: string; text?: string }[])
        .map((c) => c.text ?? "")
        .join("");
      const parsed = JSON.parse(text) as { share: { agentId: string } };
      expect(parsed.share.agentId).toBe("kb-1");
    } finally {
      await close();
    }
  });
});
