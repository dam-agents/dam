// TEST_OVERVIEW: Who may open an Environment is for people alone. A key bound to the Owning Agent proves that Agent, which is refused setting its Environment Members, setting one Environment's members and listing every Environment, before the environments service is reached; it may read its own list, and the owner's own session reads it.
import { describe, expect, it, vi } from "vitest";
import type { Authenticated } from "api-server-api";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";
import {
  callerContext,
  keyCaller,
  signedIn,
} from "../helpers/caller-context.js";

function setup(user: Authenticated) {
  const environments = {
    agentMembers: vi.fn(async () => ["reviewer@example.com"]),
    setAgentMembers: vi.fn(async () => {}),
    setMembers: vi.fn(async () => {}),
    listAll: vi.fn(async () => []),
  };
  const ctx = callerContext({ environments }, user, {
    records: {
      environment: async (id) =>
        id === "agent-env" ? { owningAgentId: "agent-owning" } : null,
    },
  });
  markTermsProven(ctx);
  return { caller: appRouter.createCaller(ctx), environments };
}

describe("who may open an Environment", () => {
  // TEST_SCENARIO: a key bound to the Owning Agent proves that Agent, which cannot set either list nor list the owner's Environments, and the service is never reached for them.
  it("refuses a key bound to the Owning Agent", async () => {
    const { caller, environments } = setup(
      keyCaller(["agents:manage", "agents:read"], ["agent-owning"]),
    );

    await expect(
      caller.environments.setAgentMembers({
        owningAgentId: "agent-owning",
        emails: ["someone@example.com"],
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller.environments.setMembers({
        id: "agent-env",
        emails: ["someone@example.com"],
      }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(caller.environments.listAll()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(environments.setAgentMembers).not.toHaveBeenCalled();
    expect(environments.setMembers).not.toHaveBeenCalled();
    expect(environments.listAll).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the Agent reads who may open its own Environments, through the role `agent`, whose `environments:manage` includes reading them.
  it("lets the Owning Agent read its own list", async () => {
    const { caller } = setup(
      keyCaller(["agents:manage", "agents:read"], ["agent-owning"]),
    );

    expect(
      await caller.environments.agentMembers({ owningAgentId: "agent-owning" }),
    ).toEqual(["reviewer@example.com"]);
  });

  // TEST_SCENARIO: the owner's own session reads the list.
  it("lets the owner read it", async () => {
    const { caller } = setup(signedIn());

    expect(
      await caller.environments.agentMembers({ owningAgentId: "agent-owning" }),
    ).toEqual(["reviewer@example.com"]);
  });
});
