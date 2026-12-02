// TEST_OVERVIEW: The root of an Agent's launch chain is the Agent whose network rules decide a child's requests and whose spend its model calls count for. A sub-agent that an Agent created with its own key has no Invocation, so its creator is a link of the chain by the inheritance record. Without that link such a sub-agent would be its own root: it would fall under no rules of its creator, and its spend would escape its creator's limit.
import { describe, expect, it } from "vitest";
import { createDriverResolution } from "../../modules/invocations/services/driver-resolution.js";
import { createEgressIdentityResolver } from "../../modules/environments/services/egress-identity.js";

type Links = Record<string, string>;

function chain(drivers: Links, creators: Links = {}) {
  return createDriverResolution({
    repo: {
      get: async (agentId) =>
        drivers[agentId] === undefined
          ? null
          : ({ driverAgentId: drivers[agentId] } as never),
    },
    creatorOf: async (agentId) => creators[agentId] ?? null,
  });
}

describe("the root of a launch chain", () => {
  // TEST_SCENARIO: an Agent nobody launched is its own root, and a sub-agent the tools launched resolves to the Driver of its Invocation, as before.
  it("follows the Driver of an Invocation", async () => {
    const r = chain({ "agent-target": "agent-driver" });
    expect(await r.resolveRoot("agent-driver")).toBe("agent-driver");
    expect(await r.resolveRoot("agent-target")).toBe("agent-driver");
  });

  // TEST_SCENARIO: a sub-agent an Agent created with its key resolves to that creator, though it has no Invocation.
  it("follows the creator of a sub-agent created with a key", async () => {
    const r = chain({}, { "agent-sub": "agent-creator" });
    expect(await r.resolveRoot("agent-sub")).toBe("agent-creator");
  });

  // TEST_SCENARIO: the two kinds of link mix in one chain. A sub-agent the tools launched from a sub-agent created with a key resolves through both to the creator, so no launch below a creator starts a chain of its own.
  it("walks both kinds of link in one chain", async () => {
    const r = chain(
      { "agent-tool-child": "agent-sub" },
      { "agent-sub": "agent-creator" },
    );
    expect(await r.resolveRoot("agent-tool-child")).toBe("agent-creator");
  });

  // TEST_SCENARIO: a chain that never ends, such as two records that name each other, resolves to nothing, so the gate denies its requests.
  it("resolves nothing for a chain with no root", async () => {
    const r = chain({ "agent-a": "agent-b" }, { "agent-b": "agent-a" });
    expect(await r.resolveRoot("agent-a")).toBeNull();
  });

  // TEST_SCENARIO: the egress gate decides the requests of a sub-agent created with a key under its creator: the identity it resolves is the creator's, so the creator's rules match and a held request shows on the creator.
  it("puts a sub-agent's egress under its creator", async () => {
    const identity = createEgressIdentityResolver({
      resolveRoot: (agentId) =>
        chain({}, { "agent-sub": "agent-creator" }).resolveRoot(agentId),
      identityOf: async (agentId) => ({ owner: "alice", agentId }),
      environmentName: async () => null,
      nearestOwnEgress: async () => null,
    });
    expect(await identity.resolve("agent-sub")).toEqual({
      ownerSub: "alice",
      agentId: "agent-creator",
    });
  });
});
