import { describe, expect, it } from "vitest";
import { boundOf } from "../../core/giving.js";
import {
  giftRefusal,
  takeBackRefusal,
  type Giving,
  type HeldGrant,
} from "../../modules/connections/domain/giving.js";

// TEST_OVERVIEW: the rules that hold a gift of Connections to what its giver holds, as pure decisions: whose grants bound a request, which gift is refused, and what an Agent may take back.

const person: Giving["by"] = { kind: "user", id: "ada" };
const builder: Giving["by"] = { kind: "agent", id: "builder" };

function giving(by: Giving["by"], parents: Record<string, string>): Giving {
  return {
    by,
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

describe("whose grants bound a gift", () => {
  const parents = { tester: "builder" };

  // TEST_SCENARIO: an Agent that acts is the bound itself, whoever it gives to: its sub-agent, itself, or an Agent that is not its own
  it.each(["tester", "builder", "scratch"])(
    "holds an Agent that gives to %s to what that Agent holds",
    async (target) => {
      expect(await boundOf(giving(builder, parents), false, target)).toBe(
        "builder",
      );
    },
  );

  // TEST_SCENARIO: an Agent is never read as signed in, and a wrong flag must not lift its bound
  it("holds an Agent to itself even when the request is flagged signed in", async () => {
    expect(await boundOf(giving(builder, parents), true, "tester")).toBe(
      "builder",
    );
  });

  // TEST_SCENARIO: a person signed in gives a sub-agent more than its parent holds, so nothing bounds them
  it("bounds a person signed in by nothing, on a sub-agent too", async () => {
    expect(await boundOf(giving(person, parents), true, "tester")).toBeNull();
    expect(await boundOf(giving(person, parents), true, "scratch")).toBeNull();
  });

  // TEST_SCENARIO: a person's API key, which an Agent or a script may hold, gives a sub-agent only what its parent holds
  it("holds a person's API key on a sub-agent to that sub-agent's parent", async () => {
    expect(await boundOf(giving(person, parents), false, "tester")).toBe(
      "builder",
    );
  });

  // TEST_SCENARIO: an Agent the account holds has no parent, so a person's API key gives it what the person owns, as before
  it("bounds a person's API key by nothing on an Agent with no parent", async () => {
    expect(await boundOf(giving(person, parents), false, "scratch")).toBeNull();
  });
});

describe("which gift is refused", () => {
  // TEST_SCENARIO: every Connection of the gift is one the bounding Agent holds with no channel limit
  it("lets through a gift of Connections the bounding Agent holds", () => {
    const holds = new Map([held("weather"), held("news")]);
    expect(giftRefusal(["weather", "news"], holds)).toBeNull();
    expect(giftRefusal([], holds)).toBeNull();
  });

  // TEST_SCENARIO: one Connection of the gift is not among the bounding Agent's grants
  it("refuses a Connection the bounding Agent does not hold, and names it", () => {
    const holds = new Map([held("weather")]);
    expect(giftRefusal(["weather", "news"], holds)).toEqual({
      reason: "not-held",
      connectionId: "news",
    });
    expect(giftRefusal(["news"], new Map())).toEqual({
      reason: "not-held",
      connectionId: "news",
    });
  });

  // TEST_SCENARIO: the bounding Agent holds the Connection limited to some Slack channels, and nothing would hold the sub-agent to that limit
  it("refuses a Connection the bounding Agent holds with a channel limit", () => {
    const holds = new Map([held("slack", { channels: ["C1"] })]);
    expect(giftRefusal(["slack"], holds)).toEqual({
      reason: "channel-limited",
      connectionId: "slack",
    });
    expect(
      giftRefusal(["slack"], new Map([held("slack", { channels: [] })])),
    ).toEqual({ reason: "channel-limited", connectionId: "slack" });
  });
});

describe("what an Agent takes back", () => {
  const isProvider = (id: string) => id.startsWith("provider");

  // TEST_SCENARIO: nothing is asked about who gave a Connection: an Agent takes any of them back while the target keeps a model provider
  it("lets an Agent take back any Connection that is no model provider", () => {
    expect(
      takeBackRefusal({
        toRevoke: ["weather", "news"],
        isProvider,
        desired: new Set(["provider-a"]),
      }),
    ).toBeNull();
    expect(
      takeBackRefusal({
        toRevoke: ["weather"],
        isProvider,
        desired: new Set(),
      }),
    ).toBeNull();
  });

  // TEST_SCENARIO: taking the Connection would leave the target with no model provider
  it("refuses to take a last model provider", () => {
    expect(
      takeBackRefusal({
        toRevoke: ["provider-a"],
        isProvider,
        desired: new Set(["weather"]),
      }),
    ).toEqual({ reason: "last-provider", connectionId: "provider-a" });
  });

  // TEST_SCENARIO: every model provider is taken at once; the refusal names the first
  it("refuses to take every model provider at once", () => {
    expect(
      takeBackRefusal({
        toRevoke: ["provider-a", "provider-b"],
        isProvider,
        desired: new Set(),
      }),
    ).toEqual({ reason: "last-provider", connectionId: "provider-a" });
  });

  // TEST_SCENARIO: the target keeps another model provider, or gets one in the same set
  it("lets an Agent take a provider when another stays or arrives", () => {
    expect(
      takeBackRefusal({
        toRevoke: ["provider-a"],
        isProvider,
        desired: new Set(["provider-b"]),
      }),
    ).toBeNull();
    expect(
      takeBackRefusal({
        toRevoke: ["provider-a"],
        isProvider,
        desired: new Set(["provider-c"]),
      }),
    ).toBeNull();
  });
});
