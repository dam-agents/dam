// TEST_OVERVIEW: Whose rules and approvals an egress request falls under: always the Agent that sent it. An ordinary agent decides by its own rules. An Environment is a sub-agent like any other, so it decides by its own rules too, under its own agent id and never its parent's, and the result names the Environment, by its name or its id when the row is gone, so an approval says where the request came from. An Environment whose parent is gone or belongs to someone else resolves to nothing, so the gate denies it.
import { describe, expect, it } from "vitest";
import {
  createEgressIdentityResolver,
  type AgentIdentity,
} from "../../modules/environments/services/egress-identity.js";

function resolver(agents: AgentIdentity[], names: Record<string, string> = {}) {
  return createEgressIdentityResolver({
    identityOf: async (id) => agents.find((a) => a.agentId === id) ?? null,
    environmentName: async (id) => names[id] ?? null,
  });
}

describe("the egress identity", () => {
  // TEST_SCENARIO: an ordinary agent is its own identity. An Environment is its own identity as well, with its own agent id and its name, or its id when the row is gone.
  it("resolves an Environment to its own agent id, naming it", async () => {
    const r = resolver(
      [
        { owner: "alice", agentId: "agent-parent" },
        { owner: "alice", agentId: "agent-env", environmentOf: "agent-parent" },
        {
          owner: "alice",
          agentId: "agent-gone-row",
          environmentOf: "agent-parent",
        },
      ],
      { "agent-env": "pr-42" },
    );

    expect(await r.resolve("agent-parent")).toEqual({
      ownerSub: "alice",
      agentId: "agent-parent",
    });
    expect(await r.resolve("agent-env")).toEqual({
      ownerSub: "alice",
      agentId: "agent-env",
      environment: "pr-42",
    });
    expect(await r.resolve("agent-gone-row")).toEqual({
      ownerSub: "alice",
      agentId: "agent-gone-row",
      environment: "agent-gone-row",
    });
  });

  // TEST_SCENARIO: the parent's rules are never the Environment's, so no Environment, of any name, resolves to its parent's id, and its requests never fall under the parent's rules or approvals.
  it("never resolves an Environment to its parent's id", async () => {
    const agents: AgentIdentity[] = [
      { owner: "alice", agentId: "agent-parent" },
      { owner: "alice", agentId: "agent-env-1", environmentOf: "agent-parent" },
      { owner: "alice", agentId: "agent-env-2", environmentOf: "agent-parent" },
    ];
    const r = resolver(agents, { "agent-env-1": "pr-1" });

    for (const env of ["agent-env-1", "agent-env-2"]) {
      const identity = await r.resolve(env);
      expect(identity?.agentId).toBe(env);
      expect(identity?.agentId).not.toBe("agent-parent");
    }
  });

  // TEST_SCENARIO: an Environment whose parent is gone, or is someone else's, resolves to nothing, and so does an id no Agent holds.
  it("resolves nothing across owners or without the parent", async () => {
    const r = resolver([
      { owner: "bob", agentId: "agent-bobs" },
      { owner: "alice", agentId: "agent-env", environmentOf: "agent-bobs" },
      { owner: "alice", agentId: "agent-orphan", environmentOf: "agent-none" },
    ]);

    expect(await r.resolve("agent-env")).toBeNull();
    expect(await r.resolve("agent-orphan")).toBeNull();
    expect(await r.resolve("agent-unknown")).toBeNull();
  });
});
