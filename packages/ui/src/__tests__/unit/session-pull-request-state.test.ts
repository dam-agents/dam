import type { PullRequestLink, SessionRepository } from "agent-runtime-api";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { SessionRepositoryBadges } from "../../modules/changes/components/session-repository-badges.js";
import { pullRequestStatus } from "../../modules/changes/lib/pull-request-state.js";

vi.mock("../../modules/agents/components/agent-link.js", () => ({
  AgentLink: (props: { children: unknown; className?: string }) =>
    createElement("a", { className: props.className }, props.children as never),
}));

// TEST_OVERVIEW: a repository badge in the sessions list shows where its pull request stands: its color follows the pull request's state, the way Claude Code colors its pull request indicator, and its tooltip names the state, so the color is not the only signal.

function link(overrides: Partial<PullRequestLink> = {}): PullRequestLink {
  return {
    number: 7,
    url: "https://github.com/acme/dam/pull/7",
    state: "pending",
    conflicts: false,
    ...overrides,
  };
}

function badge(pullRequest: PullRequestLink): string {
  const repository: SessionRepository = {
    name: "acme/dam",
    path: "/work/dam",
    branch: "fix/one",
    pullRequest,
  };
  return renderToStaticMarkup(
    createElement(SessionRepositoryBadges, { repositories: [repository] }),
  );
}

describe("pull request badge state", () => {
  // TEST_SCENARIO: each review state has its own color from the issue's table — gray draft, yellow pending, green approved, red changes requested, purple merged — and a closed pull request is red but struck through, so it is not read as changes requested.
  it("colors the badge by the pull request's state", () => {
    for (const [state, variant, label, struck] of [
      ["draft", "muted", "Draft", false],
      ["pending", "pending", "Review pending", false],
      ["changes-requested", "danger", "Changes requested", false],
      ["merged", "template", "Merged", false],
      ["closed", "danger", "Closed", true],
    ] as const) {
      expect(pullRequestStatus(link({ state }))).toEqual({
        variant,
        label,
        struck,
      });
    }
  });

  // TEST_SCENARIO: merge conflicts show over the review color of an open pull request, and the tooltip still names the review state under them; a runtime that reports no state keeps the muted badge it had before.
  it("shows merge conflicts over the review state", () => {
    expect(
      pullRequestStatus(link({ state: "approved", conflicts: true })),
    ).toEqual({
      variant: "conflict",
      label: "Merge conflicts · Approved",
      struck: false,
    });
    expect(
      pullRequestStatus({
        number: 7,
        url: "https://github.com/acme/dam/pull/7",
      }),
    ).toEqual({ variant: "muted", label: null, struck: false });
  });

  // TEST_SCENARIO: the badge a user hovers names the pull request's state in its tooltip, and the closed one strikes its number through.
  it("names the state in the badge's tooltip", () => {
    const approved = badge(link({ state: "approved" }));
    expect(approved).toContain("Pull request #7: Approved");
    expect(approved).toContain("bg-success-light");

    const closed = badge(link({ state: "closed" }));
    expect(closed).toContain("Pull request #7: Closed");
    expect(closed).toContain("line-through");
  });
});
