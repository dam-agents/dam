// TEST_OVERVIEW: who opens an Environment by a role on its Owning Agent is answered by the one access decision, for `appAddresses:read` on the Environment: the owner and an editor matched by a verified email do, a stranger and an editor whose email is not verified do not, and an Owning Agent that no longer exists opens to nobody.
import { accountOfUser, type EnvironmentResource } from "api-server-api";
import { describe, expect, it } from "vitest";
import {
  opensEnvironment,
  personAtAddress,
  type GateVisitor,
} from "../../modules/environments/domain/gate.js";
import { createEnvironmentResources } from "../../modules/environments/services/environment-resource.js";

const owning = {
  kind: "agent" as const,
  id: "agent-owning",
  account: { kind: "account" as const, id: accountOfUser("ada"), owner: "ada" },
  parent: null,
  editors: ["ben@example.test"],
  actsAsOwner: false,
  restricted: false,
};
const none = async () => [];
const environmentOf = createEnvironmentResources({
  agentResource: async (id) => (id === owning.id ? owning : null),
  members: {
    ofAgent: none,
    ofEnvironment: none,
    agentsOfAgent: none,
    agentsOfEnvironment: none,
  },
});
const roleOpens = async (owningAgentId: string, visitor: GateVisitor) => {
  const environment: EnvironmentResource | null = await environmentOf({
    agentId: "agent-env",
    owningAgentId,
  });
  return opensEnvironment(personAtAddress(visitor), environment);
};

describe("opening an Environment by a role on its Owning Agent", () => {
  // TEST_SCENARIO: Ada owns the Owning Agent and Ben is on its Editor List; each opens it, Ben by his verified email in any letter case. Kim holds no role, an unverified Ben matches no list, and an Environment whose Owning Agent is gone opens to nobody, its owner included.
  it("lets in the owner and the editors, and nobody else", async () => {
    expect(await roleOpens("agent-owning", { sub: "ada", email: null })).toBe(
      true,
    );
    expect(
      await roleOpens("agent-owning", {
        sub: "ben",
        email: "Ben@Example.test",
      }),
    ).toBe(true);
    expect(
      await roleOpens("agent-owning", {
        sub: "kim",
        email: "kim@example.test",
      }),
    ).toBe(false);
    expect(await roleOpens("agent-owning", { sub: "ben", email: null })).toBe(
      false,
    );
    expect(await roleOpens("agent-gone", { sub: "ada", email: null })).toBe(
      false,
    );
  });
});
