// TEST_OVERVIEW: the GitHub links of a skill are built from a version and a path an Agent can choose, so they never leave the repository they name and never carry other text.
import { expect, test } from "vitest";

import { gitBlobUrl, gitCompareUrl } from "../../lib/git-source.js";

const REPO = "https://github.com/acme/skills";
const A = "a".repeat(40);
const B = "b".repeat(40);

test("links two commits, and a file at one", () => {
  expect(gitCompareUrl(REPO, A, B)).toBe(`${REPO}/compare/${A}...${B}`);
  expect(gitBlobUrl(REPO, A, "skills/my skill/SKILL.md")).toBe(
    `${REPO}/blob/${A}/skills/my%20skill/SKILL.md`,
  );
});

test("gives no link for a version or a path that would point elsewhere", () => {
  for (const version of ["../../../evil/repo/issues/new?body=x", "main", ""])
    expect(gitCompareUrl(REPO, version, B)).toBeNull();
  for (const path of ["../../../evil/x", "a/../../b", "a?x=1", "a//b"])
    expect(gitBlobUrl(REPO, A, path)).toBeNull();
});
