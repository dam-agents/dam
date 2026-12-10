import { describe, expect, it } from "vitest";
import {
  type HarnessConfigCatalog,
  platformSubagentSettingsError,
} from "agent-runtime-api";

/**
 * TEST_OVERVIEW: A session's platform sub-agent settings are checked against
 * the chosen harness's catalog when they are set, so a value the sub-agent
 * could never run with is refused then.
 */
const codex: HarnessConfigCatalog = {
  options: [
    {
      id: "effort",
      name: "Effort",
      category: "thought_level",
      choices: [
        { value: "minimal", name: "Minimal" },
        { value: "high", name: "High" },
      ],
    },
    {
      id: "approvals",
      name: "Approvals",
      category: "approvals",
      choices: [
        { value: "auto", name: "Auto" },
        { value: "ask", name: "Ask", needsApproval: true },
      ],
    },
  ],
  modelConstraints: { mini: { effort: ["high"] } },
};
const check = (settings: Record<string, string>) =>
  platformSubagentSettingsError(settings, (h) =>
    h === "codex" ? codex : undefined,
  );

describe("platformSubagentSettingsError", () => {
  /** TEST_SCENARIO: A value needs a harness to be judged against; a value
   * the harness does not offer, one that waits for an approval nobody gives,
   * and one the set model excludes are refused. A harness the agent no
   * longer carries is not refused, so it never blocks the session's other
   * settings. */
  it("refuses what the sub-agent could never run with", () => {
    expect(check({ "platformSubagent.effort": "high" })).toMatch(
      /need a harness/,
    );
    expect(
      check({
        "platformSubagent.harness": "codex",
        "platformSubagent.effort": "xhigh",
      }),
    ).toMatch(/Unsupported subagent setting: effort=xhigh/);
    expect(
      check({
        "platformSubagent.harness": "codex",
        "platformSubagent.approvals": "ask",
      }),
    ).toMatch(
      /A subagent setting asks for no approvals, and approvals=ask does/,
    );
    expect(
      check({
        "platformSubagent.harness": "codex",
        "platformSubagent.model": "openai/mini",
        "platformSubagent.effort": "minimal",
      }),
    ).toMatch(/not available for openai\/mini/);
    expect(
      check({
        "platformSubagent.harness": "codex",
        "platformSubagent.model": "openai/mini",
        "platformSubagent.effort": "high",
        "platformSubagent.approvals": "auto",
      }),
    ).toBeUndefined();
    expect(
      check({
        "platformSubagent.harness": "gone",
        "platformSubagent.effort": "high",
      }),
    ).toBeUndefined();
  });
});
