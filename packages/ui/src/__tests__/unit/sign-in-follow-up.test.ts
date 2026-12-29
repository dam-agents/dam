// TEST_OVERVIEW: what the app does when a GitHub sign-in returns on an Agent's page. It decides nothing while a query it depends on is still loading, because each one changes the answer; then the owner is asked what the Agent reaches, anyone else is told, and a sign-in that is no account, or that the Agent holds already, asks nothing. The owner of a sub-agent is told and not asked, since a sub-agent reaches what its parent reaches.
import { describe, expect, it } from "vitest";

import { signInFollowUpStep } from "../../modules/connections/lib/sign-in-follow-up.js";

const loaded = {
  isAccount: true,
  agentsLoaded: true,
  grantsLoaded: true,
  viewerSetsScope: true,
  heldAsParent: false,
  held: false,
};

describe("signInFollowUpStep", () => {
  // TEST_SCENARIO: the page loads after the redirect, and the connections answer before the Agents or the Agent's grants do. Until all three have answered, the viewer looks like someone who is not the owner and the Agent looks like one that holds nothing, so the app waits instead of closing with a notice or asking about an account the Agent already holds.
  it("waits until the connections, the agents and the grants have loaded", () => {
    expect(signInFollowUpStep({ ...loaded, isAccount: undefined })).toBe(
      "wait",
    );
    expect(
      signInFollowUpStep({
        ...loaded,
        agentsLoaded: false,
        viewerSetsScope: false,
      }),
    ).toBe("wait");
    expect(signInFollowUpStep({ ...loaded, grantsLoaded: false })).toBe("wait");
  });

  it("asks the owner what the agent reaches", () => {
    expect(signInFollowUpStep(loaded)).toBe("ask");
  });

  it("tells anyone else that the sign-in is there", () => {
    expect(signInFollowUpStep({ ...loaded, viewerSetsScope: false })).toBe(
      "tell",
    );
  });

  // TEST_SCENARIO: the owner signs in to GitHub from a sub-agent's page. The sub-agent holds an account only as its parent holds it, and its parent does not hold this new one, so the owner is told the sign-in is there and is not asked what the sub-agent reaches; an account the sub-agent already holds still asks nothing.
  it("tells the owner of a sub-agent instead of asking", () => {
    expect(signInFollowUpStep({ ...loaded, heldAsParent: true })).toBe("tell");
    expect(
      signInFollowUpStep({ ...loaded, heldAsParent: true, held: true }),
    ).toBe("done");
  });

  it("asks nothing for an account the agent already holds, or for a sign-in that is no account", () => {
    expect(signInFollowUpStep({ ...loaded, held: true })).toBe("done");
    expect(signInFollowUpStep({ ...loaded, isAccount: false })).toBe("done");
  });
});
