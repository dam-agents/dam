// TEST_OVERVIEW: what the app does when a GitHub sign-in returns on an Agent's page. It decides nothing while a query it depends on is still loading, because each one changes the answer; then the owner is asked what the Agent reaches, anyone else is told, and a sign-in that is no account, or that the Agent holds already, asks nothing.
import { describe, expect, it } from "vitest";

import { signInFollowUpStep } from "../../modules/connections/lib/sign-in-follow-up.js";

const loaded = {
  isAccount: true,
  agentsLoaded: true,
  grantsLoaded: true,
  viewerSetsScope: true,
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

  it("asks nothing for an account the agent already holds, or for a sign-in that is no account", () => {
    expect(signInFollowUpStep({ ...loaded, held: true })).toBe("done");
    expect(signInFollowUpStep({ ...loaded, isAccount: false })).toBe("done");
  });
});
