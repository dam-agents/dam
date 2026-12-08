// TEST_OVERVIEW: the one onboarding reset, offered by the card at the bottom of
// TEST_OVERVIEW: Settings › Internal features: it asks first, and only its
// TEST_OVERVIEW: confirmation changes anything — the reset, the fresh answers, the
// TEST_OVERVIEW: released one-shot and the entry route, so the person is routed by
// TEST_OVERVIEW: the same first-open logic a new person is. Cancel leaves every one
// TEST_OVERVIEW: of them alone.
import { describe, expect, it } from "vitest";

import {
  RESET_ONBOARDING_TITLE,
  runResetOnboarding,
} from "../../modules/getting-started/lib/reset-onboarding.js";

function world(confirmed: boolean) {
  const state = { steps: [] as string[], confirmBody: "" };
  return {
    state,
    deps: {
      confirm: async (
        body: string,
        title: string,
        options: { confirmLabel: string },
      ) => {
        state.confirmBody = body;
        state.steps.push(`confirm:${title}:${options.confirmLabel}`);
        return confirmed;
      },
      reset: async () => {
        state.steps.push("reset");
      },
      refresh: async () => {
        state.steps.push("refresh");
      },
      releaseLanding: () => {
        state.steps.push("release");
      },
      goHome: () => {
        state.steps.push("home");
      },
    },
  };
}

describe("restarting a person's onboarding", () => {
  // TEST_SCENARIO: the person confirms: the dialog says what starts again, that existing avatars stay and nothing is deleted, then the reset runs, the answers are fetched again, the one-shot is released and only then does the app go to its entry route, in that order.
  it("resets, refreshes, releases the landing, then goes home", async () => {
    const w = world(true);
    expect(await runResetOnboarding(w.deps)).toBe(true);
    expect(w.state.confirmBody).toMatch(
      /every avatar locks again.*checklist starts over/i,
    );
    expect(w.state.confirmBody).toMatch(/avatars already on your agents stay/i);
    expect(w.state.confirmBody).toMatch(/nothing.*deleted/i);
    expect(w.state.steps).toEqual([
      `confirm:${RESET_ONBOARDING_TITLE}:Restart`,
      "reset",
      "refresh",
      "release",
      "home",
    ]);
  });

  // TEST_SCENARIO: cancel does nothing at all — no reset, no refetch, no landing, no navigation.
  it("does nothing when the person cancels", async () => {
    const w = world(false);
    expect(await runResetOnboarding(w.deps)).toBe(false);
    expect(w.state.steps).toEqual([
      `confirm:${RESET_ONBOARDING_TITLE}:Restart`,
    ]);
  });
});
