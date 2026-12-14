import type { ApprovalView } from "api-server-api";
import { describe, expect, it } from "vitest";

import {
  approvalGroupKey,
  groupBy,
} from "../../modules/approvals/lib/group-approvals.js";
import { egressApprovalsWaiting } from "../../modules/approvals/lib/waiting-egress.js";
import { describeWebSearchControlRestart } from "../../modules/egress-rules/gateway-restart-copy.js";
import {
  ruleChoiceOf,
  verdictOfChoice,
} from "../../modules/egress-rules/web-search-rule-choice.js";
import {
  approvalDetail,
  approvalHeadline,
  approvalPromptTitle,
  approvalReason,
  flaggedDetailSegments,
} from "../../modules/home/lib/approval-copy.js";

// TEST_OVERVIEW: a held web search where the owner meets it: in the agent's chat beside its waiting network approvals, and on Home. It reads as a web search, shows the query or says the model chooses it, and says an allowed search can run more queries the model writes, except for a search of the platform's own tool, which runs only the query shown. Two requests for the same search are one approval with a count. The setting that turns control on warns that the gateway restarts and names a stored rule that would answer in place of the hold, and its rule reads as ask, allow or deny.

const NOW = new Date("2026-11-10T12:00:00Z");

function search(overrides: Partial<ApprovalView> = {}): ApprovalView {
  return {
    id: "ws-1",
    type: "web_search",
    agentId: "a-1",
    sessionId: null,
    payload: {
      kind: "web_search",
      query: "dam release notes",
      key: "query:k1",
    },
    createdAt: "2026-11-10T11:59:00Z",
    expiresAt: "2026-11-10T12:20:00Z",
    resolvedAt: null,
    verdict: null,
    status: "pending",
    ...overrides,
  };
}

describe("a held web search", () => {
  // TEST_SCENARIO: the approval names the search and its query, and its note says how many more queries an allowed search may run.
  it("reads as a web search with its query", () => {
    const approval = search();
    expect(approvalHeadline(approval)).toBe("Wants to search the web");
    expect(approvalPromptTitle(approval)).toBe("Allow this web search?");
    expect(approvalDetail(approval)).toBe("dam release notes");
    expect(approvalReason(approval)).toContain("up to 2 more queries");
  });

  // TEST_SCENARIO: a search of the platform's own search tool runs exactly the query the owner sees, so its approval reads as any web search and has no note about more queries.
  it("has no note about more queries for a platform search", () => {
    const approval = search({
      payload: {
        kind: "web_search",
        query: "dam release notes",
        key: "query:k1",
        platform: true,
      },
    });
    expect(approvalPromptTitle(approval)).toBe("Allow this web search?");
    expect(approvalDetail(approval)).toBe("dam release notes");
    expect(approvalReason(approval)).toBeNull();
  });

  // TEST_SCENARIO: a search whose query looks like it holds personal data or a secret says which kinds, and that an allow sends that text to the search provider. Its detail is cut into parts so the card marks exactly the found text, and the parts joined are the detail line. A Messages search keeps its note about more queries after the warning.
  it("warns about a flagged query and marks the found text", () => {
    const flagged = {
      kinds: ["email" as const, "api_key" as const],
      spans: [
        { kind: "email" as const, start: 7, end: 23 },
        { kind: "api_key" as const, start: 28, end: 48 },
      ],
    };
    const query = "who is jana@example.com key AKIAIOSFODNN7EXAMPLE now";
    const platform = search({
      payload: {
        kind: "web_search",
        query,
        key: "query:k1",
        platform: true,
        flagged,
      },
    });
    expect(approvalReason(platform)).toBe(
      "This query looks like it holds an email address and an API key. If you allow it, that text goes to the search provider.",
    );
    const segments = flaggedDetailSegments(platform)!;
    expect(segments).toEqual([
      { text: "who is ", flagged: false },
      { text: "jana@example.com", flagged: true },
      { text: " key ", flagged: false },
      { text: "AKIAIOSFODNN7EXAMPLE", flagged: true },
      { text: " now", flagged: false },
    ]);
    expect(segments.map((segment) => segment.text).join("")).toBe(
      approvalDetail(platform),
    );

    const messages = search({
      payload: {
        kind: "web_search",
        query,
        key: "query:k1",
        flagged,
      },
    });
    expect(approvalReason(messages)).toContain("looks like it holds");
    expect(approvalReason(messages)).toContain("up to 2 more queries");
    expect(
      flaggedDetailSegments(messages)!
        .map((segment) => segment.text)
        .join(""),
    ).toBe(approvalDetail(messages));
  });

  // TEST_SCENARIO: a search with nothing found has no parts to mark, and neither has a flagged search whose finds all lie past the shown part of the query.
  it("marks nothing without a place to mark", () => {
    expect(flaggedDetailSegments(search())).toBeNull();
    expect(
      flaggedDetailSegments(
        search({
          payload: {
            kind: "web_search",
            query: "dam release notes",
            key: "query:k1",
            flagged: { kinds: ["email"], spans: [] },
          },
        }),
      ),
    ).toBeNull();
  });

  // TEST_SCENARIO: a search whose query the model writes itself says so instead of a query.
  it("says the model chooses the query when none is known", () => {
    const approval = search({
      payload: { kind: "web_search", query: null, key: "body:b" },
    });
    expect(approvalDetail(approval)).toBe("The model chooses the query");
  });

  // TEST_SCENARIO: the chat shows a waiting search beside the network approvals. A sub-agent's search is its own and waits in the sub-agent's chat, never on its parent's page.
  it("waits in the chat of the agent that searched", () => {
    const own = search();
    const child = search({
      id: "ws-child",
      agentId: "child-1",
      payload: { kind: "web_search", query: "q", key: "query:k2" },
    });
    expect(egressApprovalsWaiting([own, child], "a-1", NOW)).toEqual([own]);
    expect(egressApprovalsWaiting([own, child], "child-1", NOW)).toEqual([
      child,
    ]);
  });

  // TEST_SCENARIO: two requests for the same search are one approval with a count, and another search is its own.
  it("groups the same search together", () => {
    const groups = groupBy(
      [
        search({ id: "a" }),
        search({ id: "b" }),
        search({
          id: "c",
          payload: { kind: "web_search", query: "other", key: "query:k3" },
        }),
      ],
      approvalGroupKey,
    );
    expect(groups.map((g) => g.map((a) => a.id))).toEqual([["a", "b"], ["c"]]);
  });
});

describe("the web search setting", () => {
  // TEST_SCENARIO: turning control on or off warns that the agent's network access restarts, and says which way.
  it("warns of the gateway restart", () => {
    expect(describeWebSearchControlRestart(true)).toMatch(
      /^Network access restarts .* to start reading/,
    );
    expect(describeWebSearchControlRestart(false)).toContain("to stop reading");
  });

  // TEST_SCENARIO: a stored rule answers every search in place of the hold, so turning control on names it; turning control off does not, because nothing is held then.
  it("names a stored rule when control turns on", () => {
    expect(describeWebSearchControlRestart(true, "Always allow")).toContain(
      'The agent\'s stored web search rule, "Always allow", then answers every search without asking you.',
    );
    expect(describeWebSearchControlRestart(true)).not.toContain("stored");
    expect(
      describeWebSearchControlRestart(false, "Always allow"),
    ).not.toContain("stored");
  });

  // TEST_SCENARIO: no rule reads as asking each time, and choosing ask clears the rule.
  it("maps the rule to its choice and back", () => {
    expect(ruleChoiceOf(undefined)).toBe("ask");
    expect(ruleChoiceOf("allow")).toBe("allow");
    expect(verdictOfChoice("ask")).toBeNull();
    expect(verdictOfChoice("deny")).toBe("deny");
  });
});
