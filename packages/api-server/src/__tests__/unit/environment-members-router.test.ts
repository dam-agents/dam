// TEST_OVERVIEW: Who may open an Environment is the owner's to decide. The Owning Agent's own key holds no Environment scope, so it is refused reading and setting the agent's Environment Members and setting one Environment's members; listing every Environment is of the owner's account, which no Agent key reaches, whatever it holds. All are refused before the environments service is reached; the owner's own session reads them.
import { describe, expect, it, vi } from "vitest";
import type { ApiContext } from "api-server-api";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";
import { callerContext } from "../helpers/caller-context.js";
import { agentKey, person } from "../helpers/callers.js";
import { AGENT_OWN_KEY_SCOPES } from "../../modules/api-keys/index.js";

type User = ApiContext["user"];

function setup(user: User) {
  const environments = {
    agentMembers: vi.fn(async () => ["reviewer@example.com"]),
    setAgentMembers: vi.fn(async () => {}),
    setMembers: vi.fn(async () => {}),
    listAll: vi.fn(async () => []),
  };
  const ctx = callerContext({ environments, user });
  markTermsProven(ctx);
  return { caller: appRouter.createCaller(ctx), environments };
}

describe("who may open an Environment", () => {
  // TEST_SCENARIO: the Owning Agent's own key cannot read or set either list, nor list the owner's Environments, and the service is never reached.
  it("refuses the Owning Agent's own key", async () => {
    const { caller, environments } = setup(
      agentKey(
        "agent-owning",
        AGENT_OWN_KEY_SCOPES.itself,
        AGENT_OWN_KEY_SCOPES.subAgents,
      ),
    );

    await expect(
      caller.environments.agentMembers({ owningAgentId: "agent-owning" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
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
    expect(environments.agentMembers).not.toHaveBeenCalled();
    expect(environments.setAgentMembers).not.toHaveBeenCalled();
    expect(environments.setMembers).not.toHaveBeenCalled();
    expect(environments.listAll).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: an Agent key that holds Environment scopes is still refused the list of every Environment, which is of the owner's account.
  it("refuses any agent key the list of every Environment", async () => {
    const { caller, environments } = setup(
      agentKey("agent-owning", ["environments:read", "environments:manage"]),
    );
    await expect(caller.environments.listAll()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(environments.listAll).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the owner's own session reads the list.
  it("lets the owner read it", async () => {
    const { caller } = setup(person());

    expect(
      await caller.environments.agentMembers({ owningAgentId: "agent-owning" }),
    ).toEqual(["reviewer@example.com"]);
  });
});
