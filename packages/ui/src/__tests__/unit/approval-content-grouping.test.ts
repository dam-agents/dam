// TEST_OVERVIEW: which waiting network approvals share one card. Requests to one address share a card and one answer covers them, except a request that waits with its content: its owner answers it by reading all of it, so it always has a card of its own.
import type { ApprovalView } from "api-server-api";
import { describe, expect, it } from "vitest";

import {
  approvalGroupKey,
  groupBy,
} from "../../modules/approvals/lib/group-approvals.js";

function request(id: string, contentKey?: string): ApprovalView {
  return {
    id,
    agentId: "agent-1",
    status: "pending",
    payload: {
      kind: "ext_authz",
      host: "httpbin.org",
      method: "GET",
      path: "/get",
      viaAgentId: "agent-1",
      ...(contentKey === undefined ? {} : { contentKey }),
    },
  } as ApprovalView;
}

describe("the card a waiting network approval is on", () => {
  // TEST_SCENARIO: two requests of a Restricted Agent go to the same address and differ in one header, so each waits with its own content. They are on two cards, and so are two that carry the same content key.
  it("gives each request that waits with its content its own card", () => {
    const groups = groupBy(
      [request("a", "key-1"), request("b", "key-2"), request("c", "key-2")],
      approvalGroupKey,
    );
    expect(groups.map((group) => group.map((item) => item.id))).toEqual([
      ["a"],
      ["b"],
      ["c"],
    ]);
  });

  // TEST_SCENARIO: two ordinary requests to one address carry no content and keep sharing a card.
  it("keeps ordinary requests to one address on one card", () => {
    const groups = groupBy([request("a"), request("b")], approvalGroupKey);
    expect(groups).toHaveLength(1);
  });
});
