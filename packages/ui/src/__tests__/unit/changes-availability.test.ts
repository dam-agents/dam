import type { ChangeSet } from "agent-runtime-api";
import { describe, expect, it } from "vitest";

import { hasGitRepositories } from "../../modules/changes/lib/availability.js";

// TEST_OVERVIEW: the answer the change set list gives about an agent's repositories, which decides if the Changes tab exists once it has answered. A settled list holds one entry per repository, so an empty one is an agent with no repository. A list that has not arrived, or one that stands in for another agent's list after a switch, answers nothing.

const answer = (changeSets: ChangeSet[] | undefined, placeholder = false) => ({
  data: changeSets === undefined ? undefined : { changeSets },
  isPlaceholderData: placeholder,
});

describe("the repositories the change set list answers for", () => {
  it("TEST_SCENARIO: a settled empty list is no repository", () => {
    expect(hasGitRepositories(answer([]))).toBe(false);
  });

  it("TEST_SCENARIO: switching from an agent without a repository to one with a repository answers nothing while the previous agent's empty list stands in, so the switch carries no verdict over to the new agent", () => {
    expect(hasGitRepositories(answer([], true))).toBe(undefined);
    expect(hasGitRepositories(answer(undefined, true))).toBe(undefined);
    expect(hasGitRepositories(answer(undefined))).toBe(undefined);
  });
});
