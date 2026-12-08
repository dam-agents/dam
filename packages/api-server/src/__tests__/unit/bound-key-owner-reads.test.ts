// TEST_OVERVIEW: a key bound to some Agents, such as the key an Agent acts as itself with, reads only those Agents. A read across the owner's Agents or of the owner's own data refuses it before the service is reached, while the owner's own calls go through; the artifact library's read across Agents goes through to a library scoped to the key's Agent.
import { KEY_PERMISSIONS, ROLES, type Authenticated } from "api-server-api";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";
import { describe, expect, it, vi } from "vitest";

import {
  callerContext,
  userKeyCaller,
  agentKeyCaller,
} from "../helpers/caller-context.js";

const agentKey: Authenticated = agentKeyCaller("agent-a", ROLES.agent);
const ownerKey: Authenticated = userKeyCaller(KEY_PERMISSIONS);

function setup(user: Authenticated) {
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
  const ctx = callerContext({ budgets, artifactLibrary, starterKits }, user);
  markTermsProven(ctx);
  return {
    caller: appRouter.createCaller(ctx),
    budgets,
    artifactLibrary,
    starterKits,
  };
}

describe("a key bound to one agent", () => {
  // TEST_SCENARIO: the owner-wide reads the audit found open to a bound key: every agent's reserved resources, the owner's folders, and another agent's starter kit changes. The key proves agent-a, which never acts on the owner's account, so each refuses it and the service is never asked.
  it("is refused the reads that span the owner's agents", async () => {
    const { caller, budgets, artifactLibrary, starterKits } = setup(agentKey);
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

  // TEST_SCENARIO: the same reads still answer the owner's own key.
  it("leaves the owner's reads as they were", async () => {
    const { caller, budgets, artifactLibrary } = setup(ownerKey);
    await caller.budgets.reserved();
    await caller.artifactLibrary.listFolders();
    expect(budgets.reserved).toHaveBeenCalled();
    expect(artifactLibrary.listFolders).toHaveBeenCalled();
  });

  // TEST_SCENARIO: the library's read across Agents answers a key bound to one agent: the read names the Agent itself, and the library built for the request's Agents decides what it returns.
  it("lets the library's reads through to the scoped library", async () => {
    const { caller, artifactLibrary } = setup(agentKey);
    await caller.artifactLibrary.list();
    expect(artifactLibrary.list).toHaveBeenCalled();
  });
});
