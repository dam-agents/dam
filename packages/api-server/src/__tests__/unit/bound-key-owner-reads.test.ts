// TEST_OVERVIEW: a key bound to some Agents, such as the key an Agent acts as itself with, reads only those Agents. A read across the owner's Agents or of the owner's own data refuses it before the service is reached, while the owner's own calls go through; the artifact library reads go through to a library scoped to the key's Agents.
import type { ApiContext } from "api-server-api";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";
import { describe, expect, it, vi } from "vitest";

import { callerContext } from "../helpers/caller-context.js";

type User = ApiContext["user"];

const boundTo = (agentIds: User["agentIds"]): User => ({
  sub: "owner-1",
  preferredUsername: "test",
  scopes: ["agents:read"],
  agentIds,
  keyId: "key-1",
});

function setup(user: User) {
  const budgets = { reserved: vi.fn(async () => ({ agents: [] })) };
  const artifactLibrary = {
    listFolders: vi.fn(async () => []),
    folderShareUrl: vi.fn(async () => null),
    list: vi.fn(async () => []),
  };
  const starterKits = {
    updates: vi.fn(async () => []),
    updateChanges: vi.fn(async () => null),
  };
  const ctx = callerContext({
    budgets,
    artifactLibrary,
    starterKits,
    user,
  } as unknown as Partial<ApiContext>);
  markTermsProven(ctx);
  return {
    caller: appRouter.createCaller(ctx),
    budgets,
    artifactLibrary,
    starterKits,
  };
}

describe("a key bound to one agent", () => {
  // TEST_SCENARIO: the owner-wide reads the audit found open to a bound key: every agent's reserved resources, the owner's folders, and another agent's starter kit changes. Each refuses the key, and the service is never asked.
  it("is refused the reads that span the owner's agents", async () => {
    const { caller, budgets, artifactLibrary, starterKits } = setup(
      boundTo(["agent-a"]),
    );
    await expect(caller.budgets.reserved()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(caller.artifactLibrary.listFolders()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(
      caller.starterKits.updateChanges({ agentId: "agent-b" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(budgets.reserved).not.toHaveBeenCalled();
    expect(artifactLibrary.listFolders).not.toHaveBeenCalled();
    expect(starterKits.updateChanges).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the same reads still answer the owner, and a key bound to every agent.
  it("leaves the owner's reads as they were", async () => {
    const { caller, budgets, artifactLibrary } = setup(boundTo("*"));
    await caller.budgets.reserved();
    await caller.artifactLibrary.listFolders();
    expect(budgets.reserved).toHaveBeenCalled();
    expect(artifactLibrary.listFolders).toHaveBeenCalled();
  });

  // TEST_SCENARIO: the library's reads answer a key bound to one agent or to several: the library is built scoped to the key's agents, so the router lets the read through and the scope decides what it returns.
  it("lets the library's reads through to the scoped library", async () => {
    for (const agentIds of [["agent-a"], ["agent-a", "agent-b"]]) {
      const { caller, artifactLibrary } = setup(boundTo(agentIds));
      await caller.artifactLibrary.list();
      expect(artifactLibrary.list).toHaveBeenCalled();
    }
  });
});
