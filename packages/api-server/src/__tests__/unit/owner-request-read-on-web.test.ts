// TEST_OVERVIEW: what a card outside the web UI gets of a Restricted Agent's held request to a host outside its organization. Its owner answers such a request by reading all it carries, and a card shows an address only, so the view marks the request as read in the web UI, which keeps it off every card, and carries none of its content.
import type { ApprovalPayload } from "api-server-api";
import { describe, expect, it } from "vitest";
import { createOwnerRequestPorts } from "../../modules/approvals/services/owner-request-ports.js";
import {
  makeFakeApprovalsRepo,
  makePendingApprovalRow,
} from "../helpers/approvals-fakes.js";

function viewOf(payload: ApprovalPayload) {
  const fake = makeFakeApprovalsRepo();
  fake.setInitial(
    makePendingApprovalRow({
      id: "request-1",
      type: "ext_authz",
      payload,
      status: "pending",
    }),
  );
  return createOwnerRequestPorts({
    repo: fake.repo,
    waiters: { count: () => 0 } as never,
    releaseTurnWaits: async () => 0 as never,
    promotionRulesOf: async () => [],
  }).view("request-1");
}

describe("the card view of a held network request", () => {
  // TEST_SCENARIO: the request waits with its content. The view says it is read in the web UI, and neither a header's value nor the body is anywhere in it.
  it("marks a request that waits with its content, and leaves the content out", async () => {
    const view = await viewOf({
      kind: "ext_authz",
      host: "pastebin.com",
      method: "POST",
      path: "/api",
      viaAgentId: "agent-1",
      contentKey: "k".repeat(64),
      content: {
        headers: [["x-note", "s3cr3t-header"]],
        body: { text: "s3cr3t-body" },
        bodyBytes: 11,
      },
    });

    expect(view?.readOnWeb).toBe(true);
    expect(JSON.stringify(view)).not.toContain("s3cr3t");
  });

  // TEST_SCENARIO: an ordinary held request carries no content and is not marked, so it reaches a card as before.
  it("leaves an ordinary held request unmarked", async () => {
    const view = await viewOf({
      kind: "ext_authz",
      host: "pastebin.com",
      method: "GET",
      path: "/",
      viaAgentId: "agent-1",
    });

    expect(view?.readOnWeb).toBeUndefined();
  });
});
