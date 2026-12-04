// TEST_OVERVIEW: an Agent key acts on its own Agent and its sub-agents, never on the owner's account. A read of the owner's account refuses it before the service is reached, while an owner key that holds the read goes through; the artifact library's read across Agents goes through to a library scoped to the key's Agent.
import type { ApiContext } from "api-server-api";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";
import { describe, expect, it, vi } from "vitest";

import { callerContext } from "../helpers/caller-context.js";
import { agentKey, ownerKey } from "../helpers/callers.js";

type User = ApiContext["user"];

const AGENT_A = agentKey("agent-a", [
  "artifacts:read",
  "kits:read",
  "spend:read",
]);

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

describe("an agent key", () => {
  // TEST_SCENARIO: reads of the owner's account: every agent's reserved resources, the owner's folders, and a starter kit's changes. Each refuses the key even when it holds the scope, and the service is never asked.
  it("is refused the reads of the owner's account", async () => {
    const { caller, budgets, artifactLibrary, starterKits } = setup(AGENT_A);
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

  // TEST_SCENARIO: the same reads answer an owner key that holds them.
  it("leaves the reads to an owner key", async () => {
    const { caller, budgets, artifactLibrary } = setup(
      ownerKey(["spend:read", "artifacts:read"]),
    );
    await caller.budgets.reserved();
    await caller.artifactLibrary.listFolders();
    expect(budgets.reserved).toHaveBeenCalled();
    expect(artifactLibrary.listFolders).toHaveBeenCalled();
  });

  // TEST_SCENARIO: the library's read across Agents answers the key: the library is built scoped to the key's Agent, so the router lets the read through and the scope decides what it returns.
  it("lets the library's read across agents through to the scoped library", async () => {
    const { caller, artifactLibrary } = setup(AGENT_A);
    await caller.artifactLibrary.list();
    expect(artifactLibrary.list).toHaveBeenCalled();
  });
});
