import { describe, expect, it } from "vitest";
import { grantBoundary } from "../../core/escalation.js";
import {
  grantEscalation,
  revokeRefusal,
  type GrantCheck,
  type HeldGrant,
} from "../../modules/connections/domain/grant-escalation.js";

// TEST_OVERVIEW: the rules that hold a grant of Connections to what its granting principal holds, as pure decisions: whose grants bound a request, which grant is refused, and what an Agent may take back.

const person: GrantCheck["principal"] = { kind: "user", id: "ada" };
const builder: GrantCheck["principal"] = { kind: "agent", id: "builder" };

function grantCheck(
  principal: GrantCheck["principal"],
  parents: Record<string, string>,
): GrantCheck {
  return {
    principal,
    parentOf: async (agentId) => parents[agentId] ?? null,
    reaches: async () => () => true,
  };
}

function held(
  connectionId: string,
  over: Partial<HeldGrant> = {},
): [string, HeldGrant] {
  return [
    connectionId,
    {
      connectionId,
      scope: null,
      toolAccess: null,
      channels: null,
      ...over,
    },
  ];
}

describe("whose grants bound a request", () => {
  const parents = { tester: "builder" };

  // TEST_SCENARIO: an Agent that acts is the boundary itself, whoever it grants to: its sub-agent, itself, or an Agent that is not its own
  it.each(["tester", "builder", "scratch"])(
    "holds an Agent that grants to %s to what that Agent holds",
    async (target) => {
      expect(
        await grantBoundary(grantCheck(builder, parents), false, target),
      ).toBe("builder");
    },
  );

  // TEST_SCENARIO: an Agent is never read as signed in, and a wrong flag must not lift its boundary
  it("holds an Agent to itself even when the request is flagged signed in", async () => {
    expect(
      await grantBoundary(grantCheck(builder, parents), true, "tester"),
    ).toBe("builder");
  });

  // TEST_SCENARIO: a person signed in grants a sub-agent more than its parent holds, so nothing bounds them
  it("bounds a person signed in by nothing, on a sub-agent too", async () => {
    expect(
      await grantBoundary(grantCheck(person, parents), true, "tester"),
    ).toBeNull();
    expect(
      await grantBoundary(grantCheck(person, parents), true, "scratch"),
    ).toBeNull();
  });

  // TEST_SCENARIO: a person's API key, which an Agent or a script may hold, grants a sub-agent only what its parent holds
  it("holds a person's API key on a sub-agent to that sub-agent's parent", async () => {
    expect(
      await grantBoundary(grantCheck(person, parents), false, "tester"),
    ).toBe("builder");
  });

  // TEST_SCENARIO: an Agent the account holds has no parent, so a person's API key grants it what the person owns, as before
  it("bounds a person's API key by nothing on an Agent with no parent", async () => {
    expect(
      await grantBoundary(grantCheck(person, parents), false, "scratch"),
    ).toBeNull();
  });
});

describe("which grant is refused", () => {
  // TEST_SCENARIO: every Connection of the grant is one the boundary Agent holds with no channel limit
  it("lets through a grant of Connections the boundary Agent holds", () => {
    const holds = new Map([held("weather"), held("news")]);
    expect(grantEscalation(["weather", "news"], holds)).toBeNull();
    expect(grantEscalation([], holds)).toBeNull();
  });

  // TEST_SCENARIO: one Connection of the grant is not among the boundary Agent's grants
  it("refuses a Connection the boundary Agent does not hold, and names it", () => {
    const holds = new Map([held("weather")]);
    expect(grantEscalation(["weather", "news"], holds)).toEqual({
      reason: "not-held",
      connectionId: "news",
    });
    expect(grantEscalation(["news"], new Map())).toEqual({
      reason: "not-held",
      connectionId: "news",
    });
  });

  // TEST_SCENARIO: the boundary Agent holds the Connection limited to some Slack channels, and nothing would hold the sub-agent to that limit
  it("refuses a Connection the boundary Agent holds with a channel limit", () => {
    const holds = new Map([held("slack", { channels: ["C1"] })]);
    expect(grantEscalation(["slack"], holds)).toEqual({
      reason: "channel-limited",
      connectionId: "slack",
    });
    expect(
      grantEscalation(["slack"], new Map([held("slack", { channels: [] })])),
    ).toEqual({ reason: "channel-limited", connectionId: "slack" });
  });
});

describe("what an Agent takes back", () => {
  const isProvider = (id: string) => id.startsWith("provider");

  // TEST_SCENARIO: nothing is asked about who granted a Connection: an Agent takes any of them back while the target keeps a model provider
  it("lets an Agent take back any Connection that is no model provider", () => {
    expect(
      revokeRefusal({
        toRevoke: ["weather", "news"],
        isProvider,
        desired: new Set(["provider-a"]),
      }),
    ).toBeNull();
    expect(
      revokeRefusal({
        toRevoke: ["weather"],
        isProvider,
        desired: new Set(),
      }),
    ).toBeNull();
  });

  // TEST_SCENARIO: taking the Connection would leave the target with no model provider
  it("refuses to take a last model provider", () => {
    expect(
      revokeRefusal({
        toRevoke: ["provider-a"],
        isProvider,
        desired: new Set(["weather"]),
      }),
    ).toEqual({ reason: "last-provider", connectionId: "provider-a" });
  });

  // TEST_SCENARIO: every model provider is taken at once; the refusal names the first
  it("refuses to take every model provider at once", () => {
    expect(
      revokeRefusal({
        toRevoke: ["provider-a", "provider-b"],
        isProvider,
        desired: new Set(),
      }),
    ).toEqual({ reason: "last-provider", connectionId: "provider-a" });
  });

  // TEST_SCENARIO: the target keeps another model provider, or gets one in the same set
  it("lets an Agent take a provider when another stays or arrives", () => {
    expect(
      revokeRefusal({
        toRevoke: ["provider-a"],
        isProvider,
        desired: new Set(["provider-b"]),
      }),
    ).toBeNull();
    expect(
      revokeRefusal({
        toRevoke: ["provider-a"],
        isProvider,
        desired: new Set(["provider-c"]),
      }),
    ).toBeNull();
  });
});
