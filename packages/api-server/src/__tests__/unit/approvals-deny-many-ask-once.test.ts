import { describe, expect, test } from "vitest";

import type { PendingApprovalRow } from "../../modules/approvals/domain/types.js";
import {
  makeFakeApprovalsRepo,
  makePendingApprovalRow,
  makeTestApprovalsService,
} from "../helpers/approvals-fakes.js";

// TEST_OVERVIEW: denying several waiting requests at once and Ask once. The confirmation of that action says each request is denied once and nothing is remembered, so the agent asks again if it tries again. So a tool call held for an Ask once rule that is denied this way is refused and resolved as deny once, and no answer is stored on its rule: the next call asks again. A Deny on the call's own card is different: that card says the answer will be remembered, and it is.

function askOnceCall(id: string): PendingApprovalRow {
  return makePendingApprovalRow({
    id,
    type: "mcp_tool_call",
    payload: {
      kind: "mcp_tool_call",
      connectionId: "conn-a",
      connectionName: "Notes",
      templateId: "notes",
      tool: "notes_write",
      key: `key-${id}`,
      argumentsBytes: 2,
      askOnceRules: ["rule-1"],
    },
  });
}

function makeService(rows: PendingApprovalRow[]) {
  const remembered: { ruleIds: readonly string[]; verdict: string }[] = [];
  const fake = makeFakeApprovalsRepo();
  for (const item of rows) fake.setInitial(item);
  const service = makeTestApprovalsService({
    repo: fake.repo,
    toolAnswerWriter: {
      remember: async (ruleIds, answer) => {
        remembered.push({ ruleIds, verdict: answer.verdict });
        return [];
      },
    },
  });
  const verdictOf = async (id: string) =>
    (await fake.repo.getPending(id))?.verdict;
  return { service, remembered, verdictOf };
}

describe("denying several requests at once, with an Ask once rule", () => {
  // TEST_SCENARIO: two calls wait for one Ask once rule and the owner denies both with one action. Both are denied once, and the rule gets no remembered answer, as the confirmation promised.
  test("refuses the calls and stores no answer", async () => {
    const { service, remembered, verdictOf } = makeService([
      askOnceCall("a"),
      askOnceCall("b"),
    ]);
    expect(await service.dismissMany(["a", "b"])).toEqual({ applied: 2 });
    expect(await verdictOf("a")).toBe("deny_once");
    expect(await verdictOf("b")).toBe("deny_once");
    expect(remembered).toEqual([]);
  });

  // TEST_SCENARIO: the owner answers Deny on the card of one such call, which says the answer is remembered. The deny is stored as the rule's answer.
  test("still stores the answer of a Deny on the call's own card", async () => {
    const { service, remembered, verdictOf } = makeService([askOnceCall("a")]);
    expect((await service.dismiss("a")).outcome).toBe("applied");
    expect(await verdictOf("a")).toBe("deny_once");
    expect(remembered).toEqual([{ ruleIds: ["rule-1"], verdict: "deny" }]);
  });
});
