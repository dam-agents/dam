// TEST_OVERVIEW: what a Slack card gets of a held web search whose query was flagged. Slack is outside the cluster, and the card is posted before the owner answered. So the view built for the card holds the query with each found text replaced by its kind, in the query and in the summary line, and names the kinds. A search with nothing found keeps its query as written.
import type { WebSearchPayload } from "api-server-api";
import { describe, expect, it } from "vitest";
import { createOwnerRequestPorts } from "../../modules/approvals/services/owner-request-ports.js";
import {
  makeFakeApprovalsRepo,
  makePendingApprovalRow,
} from "../helpers/approvals-fakes.js";

function portsWith(payload: WebSearchPayload) {
  const fake = makeFakeApprovalsRepo();
  fake.setInitial(
    makePendingApprovalRow({
      id: "search-1",
      type: "web_search",
      payload,
      status: "pending",
    }),
  );
  return createOwnerRequestPorts({
    repo: fake.repo,
    waiters: { count: () => 0 } as never,
    releaseTurnWaits: async () => 0 as never,
    promotionRulesOf: async () => [],
  });
}

describe("the card view of a flagged web search", () => {
  // TEST_SCENARIO: the query holds an email address. The card's query and its summary say "[an email address]" in its place, and the address is nowhere in the view.
  it("replaces the found text in the query and the summary", async () => {
    const view = await portsWith({
      kind: "web_search",
      query: "who is jana@example.com",
      key: "query:k",
      platform: true,
      flagged: {
        kinds: ["email"],
        spans: [{ kind: "email", start: 7, end: 23 }],
      },
    }).view("search-1");

    expect(view?.search).toEqual({
      query: "who is [an email address]",
      followUps: 0,
      flagged: ["email"],
    });
    expect(view?.summary).toBe("Web search: who is [an email address]");
    expect(JSON.stringify(view)).not.toContain("jana@example.com");
  });

  // TEST_SCENARIO: a search with nothing found is shown as written.
  it("keeps the query of a clean search", async () => {
    const view = await portsWith({
      kind: "web_search",
      query: "dam release notes",
      key: "query:k",
      platform: true,
    }).view("search-1");
    expect(view?.search).toEqual({
      query: "dam release notes",
      followUps: 0,
      flagged: null,
    });
    expect(view?.summary).toBe("Web search: dam release notes");
  });
});
