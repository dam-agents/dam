/**
 * TEST_OVERVIEW: Knowledge base share freeze and existing-share maintenance.
 * Creating new shares must be refused with PRECONDITION_FAILED, while
 * existing active shares stay inspectable, refreshable (including narrowing
 * share roots), rotatable, and revocable. A knowledge base's share is
 * republished on `artifacts:manage` on that knowledge base, with its roots
 * unchanged, and republishing creates none.
 */
import { TRPCError } from "@trpc/server";
import type { Agent, Authenticated } from "api-server-api";
import { appRouter } from "api-server-api/router";
import { describe, expect, it, vi } from "vitest";
import type { KbShareRow } from "../../modules/kb-shares/domain/types.js";
import {
  createKbSharesService,
  KB_SHARE_CREATION_PAUSED_MESSAGE,
} from "../../modules/kb-shares/services/kb-shares-service.js";
import {
  agentKeyCaller,
  callerContext,
  signedIn,
  type AccessWorld,
} from "../helpers/caller-context.js";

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

function makeHarness(
  initialRow: KbShareRow | null,
  as: Authenticated = signedIn("user-1"),
  world: AccessWorld = {},
) {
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
  const caller = appRouter.createCaller(
    callerContext(
      { kbShares: service, terms: { isAccepted: async () => true } },
      as,
      world,
    ),
  );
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

  // TEST_SCENARIO: A shared knowledge base republishes its share with its own key: the publish is queued for it, with the roots it is shared with unchanged, and it reads the share's status.
  it("republishes its own share with its own key", async () => {
    const { caller, order, requestFlush, updateRoots } = makeHarness(
      ACTIVE_ROW,
      agentKeyCaller("kb-1", ["artifacts:manage", "knowledge:read"], {
        ownerSub: "user-1",
      }),
    );
    const republished = await caller.kbShares.republish({ agentId: "kb-1" });
    expect(republished.agentId).toBe("kb-1");
    expect(republished.roots).toEqual(["wiki", "notes"]);
    expect(requestFlush).toHaveBeenCalledWith("kb-1");
    expect(updateRoots).not.toHaveBeenCalled();
    expect(order).toEqual(["requestFlush"]);
    await expect(caller.kbShares.status({ agentId: "kb-1" })).resolves.toEqual(
      expect.objectContaining({ agentId: "kb-1" }),
    );
  });

  // TEST_SCENARIO: An unshared knowledge base asking to republish is told it is not shared, and nothing is created or published.
  it("creates nothing for an unshared knowledge base", async () => {
    const { caller, requestFlush } = makeHarness(
      null,
      agentKeyCaller("kb-1", ["artifacts:manage"], { ownerSub: "user-1" }),
    );
    await expect(
      caller.kbShares.republish({ agentId: "kb-1" }),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: "this knowledge base is not shared",
    });
    expect(requestFlush).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: Republishing takes `artifacts:manage` on the knowledge base: the owner signed in republishes it, a parent's key, which holds no `artifacts:manage` on its sub-agent, is refused, and so is the knowledge base's own key without the permission.
  it("republishes for whoever manages the knowledge base's artifacts", async () => {
    const owner = makeHarness(ACTIVE_ROW);
    await expect(
      owner.caller.kbShares.republish({ agentId: "kb-1" }),
    ).resolves.toMatchObject({ agentId: "kb-1" });
    expect(owner.requestFlush).toHaveBeenCalledWith("kb-1");
    const parent = makeHarness(
      ACTIVE_ROW,
      agentKeyCaller("builder", ["artifacts:manage"], {
        subAgents: ["artifacts:read", "knowledge:read"],
        ownerSub: "user-1",
      }),
      { parents: { "kb-1": "builder" } },
    );
    await expect(
      parent.caller.kbShares.republish({ agentId: "kb-1" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(parent.requestFlush).not.toHaveBeenCalled();
    const narrowed = makeHarness(
      ACTIVE_ROW,
      agentKeyCaller("kb-1", ["knowledge:read"], { ownerSub: "user-1" }),
    );
    await expect(
      narrowed.caller.kbShares.republish({ agentId: "kb-1" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(narrowed.requestFlush).not.toHaveBeenCalled();
  });
});
