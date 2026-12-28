// TEST_OVERVIEW: a permanent answer to a held network request writes the rule the owner chose, and the audit line of that answer names the rule without the query values the request carried. The rule keeps the whole path, because it matches it; the log keeps the path and the names of its query parameters.
import { describe, expect, it, vi, type MockInstance } from "vitest";
import type { PendingApprovalRow } from "../../modules/approvals/domain/types.js";
import * as securityLogModule from "../../core/security-log.js";
import {
  fakeRuleWriter,
  makeFakeApprovalsRepo,
  makePendingApprovalRow,
  makeTestApprovalsService,
} from "../helpers/approvals-fakes.js";

const PATH = "/v1/x?X-Amz-Signature=s3cr3t&sig=a%20b";

function row(overrides: Partial<PendingApprovalRow> = {}): PendingApprovalRow {
  return makePendingApprovalRow({
    payload: {
      kind: "ext_authz",
      host: "api.example.com",
      method: "GET",
      path: PATH,
    },
    ...overrides,
  });
}

function world(
  seed: PendingApprovalRow = row(),
  writeKind: "inserted" | "verdict-clash" = "inserted",
) {
  const repo = makeFakeApprovalsRepo();
  repo.setInitial(seed);
  const written: { pathPattern: string; verdict: string }[] = [];
  const service = makeTestApprovalsService({
    repo: repo.repo,
    egressRuleWriter:
      writeKind === "verdict-clash"
        ? {
            insertForEach: async ([agentId], rule) => {
              written.push(rule);
              return {
                kind: "verdict-clash",
                agentId: agentId!,
                existing: {
                  id: "rule-existing",
                  verdict: "deny",
                  source: "manual",
                },
              };
            },
          }
        : fakeRuleWriter((rule) => void written.push(rule)),
  });
  return { service, written };
}

function auditLineOf(
  log: MockInstance<typeof securityLogModule.securityLog>,
  event: string,
): Record<string, unknown> {
  const call = log.mock.calls.find(([, name]) => name === event);
  if (!call) throw new Error(`no ${event} line`);
  return call[2].detail as Record<string, unknown>;
}

function expectNoQueryValue(
  log: MockInstance<typeof securityLogModule.securityLog>,
): void {
  const lines = JSON.stringify(log.mock.calls);
  expect(lines).not.toContain("s3cr3t");
  expect(lines).not.toContain("a%20b");
}

describe("the audit line of a permanent answer", () => {
  // TEST_SCENARIO: the owner allows a held request for good. The rule it writes matches the whole path, and the audit line of the answer names that path and its parameter names, never a query value.
  it("names the rule's path without its query values", async () => {
    const log = vi.spyOn(securityLogModule, "securityLog");
    const w = world();

    await w.service.approvePermanent("appr-1");

    expect(w.written).toMatchObject([{ pathPattern: PATH, verdict: "allow" }]);
    expect(auditLineOf(log, "approval.verdict")).toMatchObject({
      pathPattern: "/v1/x",
      queryParameters: ["X-Amz-Signature", "sig"],
    });
    expectNoQueryValue(log);
    log.mockRestore();
  });

  // TEST_SCENARIO: the request names the sub-agent's parent, so the answer writes two rules, and its one audit line names both: the sub-agent's as every answer's, and the parent's beside it.
  it("names the parent's rule beside the sub-agent's", async () => {
    const log = vi.spyOn(securityLogModule, "securityLog");
    const asked = row();
    const w = world({
      ...asked,
      payload: { ...asked.payload, parentAgentId: "builder" },
    } as PendingApprovalRow);

    await w.service.approvePermanent("appr-1");

    expect(auditLineOf(log, "approval.verdict")).toMatchObject({
      ruleWritten: true,
      ruleId: "rule-agent-1",
      forParent: { ruleWritten: true, ruleId: "rule-builder" },
    });
    log.mockRestore();
  });

  // TEST_SCENARIO: the owner denies a held request for good, and the rule that remembers the deny keeps the whole path while its audit line keeps the names only.
  it("names a remembered deny without its query values", async () => {
    const log = vi.spyOn(securityLogModule, "securityLog");
    const w = world();

    await w.service.denyForever("appr-1");

    expect(w.written).toMatchObject([{ pathPattern: PATH, verdict: "deny" }]);
    expect(auditLineOf(log, "approval.verdict")).toMatchObject({
      pathPattern: "/v1/x",
      queryParameters: ["X-Amz-Signature", "sig"],
    });
    expectNoQueryValue(log);
    log.mockRestore();
  });
});

describe("the audit line of a verdict a rule already contradicts", () => {
  // TEST_SCENARIO: another rule already says the opposite of the owner's permanent answer, so no rule is written and the answer is refused. The line that records the clash names the path the answer tried to write, and the names of its query parameters only.
  it("names the attempted rule's path without its query values", async () => {
    const log = vi.spyOn(securityLogModule, "securityLog");
    const w = world(row(), "verdict-clash");

    await expect(w.service.approvePermanent("appr-1")).rejects.toThrow(
      "an equivalent rule already exists",
    );

    expect(auditLineOf(log, "approval.verdict_conflict")).toMatchObject({
      pathPattern: "/v1/x",
      queryParameters: ["X-Amz-Signature", "sig"],
      existingRuleId: "rule-existing",
    });
    expectNoQueryValue(log);
    log.mockRestore();
  });
});
