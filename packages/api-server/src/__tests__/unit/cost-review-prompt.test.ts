// TEST_OVERVIEW: the first turn of a cost review names the skill that holds the procedure, and, for an agent without it, the `dam` command that reads its own measured spend. The platform tools for telemetry and spend are gone, so the turn names none of them.
import { describe, expect, it } from "vitest";
import {
  COST_REVIEW_SKILL,
  composeCostReviewPrompt,
} from "../../modules/cost-reviews/domain/cost-review-prompt.js";

describe("the cost review prompt", () => {
  // TEST_SCENARIO: the prompt names the skill, and the agent's own metrics through the CLI as the fallback, and no removed tool.
  it("points at the skill and at dam metrics on the agent itself", () => {
    const prompt = composeCostReviewPrompt();
    expect(prompt).toContain(COST_REVIEW_SKILL);
    expect(prompt).toContain('dam metrics "$PLATFORM_AGENT_ID" --since 168');
    for (const tool of [
      "get_metrics",
      "get_logs",
      "get_spans",
      "describe_spend_limits",
    ])
      expect(prompt).not.toContain(tool);
  });
});
