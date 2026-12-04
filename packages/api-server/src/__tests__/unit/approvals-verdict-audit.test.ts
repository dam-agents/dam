// TEST_OVERVIEW: a permanent answer to a held network request writes the rule the owner chose, and the audit line of that answer names the rule without the query values the request carried. The rule keeps the whole path, because it matches it; the log keeps the path and the names of its query parameters.
import { describe, expect, it, vi, type MockInstance } from "vitest";
import type { PendingApprovalRow } from "../../modules/approvals/domain/types.js";
import { createApprovalsService } from "../../modules/approvals/services/approvals-service.js";
import * as securityLogModule from "../../core/security-log.js";
import { makeFakeApprovalsRepo } from "../helpers/approvals-fakes.js";

const PATH = "/v1/x?X-Amz-Signature=s3cr3t&sig=a%20b";

function row(overrides: Partial<PendingApprovalRow> = {}): PendingApprovalRow {
  return {
    id: "appr-1",
    type: "ext_authz",
    agentId: "agent-1",
    ownerSub: "owner-1",
    sessionId: null,
    payload: {
      kind: "ext_authz",
      host: "api.example.com",
      method: "GET",
      path: PATH,
    },
    createdAt: new Date(),
    expiresAt: new Date(Date.now() + 60_000),
    resolvedAt: null,
    verdict: null,
    decidedBy: null,
    status: "pending",
    deliveredAt: null,
    ...overrides,
  };
}

function world(
  seed: PendingApprovalRow = row(),
  writeKind: "inserted" | "verdict-clash" = "inserted",
) {
  const repo = makeFakeApprovalsRepo();
  repo.setInitial(seed);
  const written: { pathPattern: string; verdict: string }[] = [];
  const service = createApprovalsService({
    repo: repo.repo,
    webSearchRuleWriter: { write: async () => {} },
    egressRuleWriter: {
      insert: async (input) => {
        written.push({
          pathPattern: input.pathPattern,
          verdict: input.verdict,
        });
        if (writeKind === "verdict-clash")
          return {
            kind: "verdict-clash",
            existing: {
              id: "rule-existing",
              verdict: "deny" as const,
              source: "manual" as const,
            },
          };
        return {
          kind: "inserted",
          row: { id: input.id, verdict: input.verdict, source: "inbox" },
        };
      },
    },
    wrapperFrameSender: { send: async () => {} },
    isAgentOwnedBy: async () => true,
    ownerSub: "owner-1",
    actor: "owner-1",
    actorEmail: null,
    agentBinding: "*",
    childEgressSwitch: { turnOnForRootOf: async () => {} },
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

    expect(w.written).toEqual([{ pathPattern: PATH, verdict: "allow" }]);
    expect(auditLineOf(log, "approval.verdict")).toMatchObject({
      pathPattern: "/v1/x",
      queryParameters: ["X-Amz-Signature", "sig"],
    });
    expectNoQueryValue(log);
    log.mockRestore();
  });

  // TEST_SCENARIO: the owner denies a held request for good, and the rule that remembers the deny keeps the whole path while its audit line keeps the names only.
  it("names a remembered deny without its query values", async () => {
    const log = vi.spyOn(securityLogModule, "securityLog");
    const w = world();

    await w.service.denyForever("appr-1");

    expect(w.written).toEqual([{ pathPattern: PATH, verdict: "deny" }]);
    expect(auditLineOf(log, "approval.verdict")).toMatchObject({
      pathPattern: "/v1/x",
      queryParameters: ["X-Amz-Signature", "sig"],
    });
    expectNoQueryValue(log);
    log.mockRestore();
  });

  // TEST_SCENARIO: the owner lets a driver's sub-agents have the same reach. The rule it writes keeps the whole path, and that answer's audit line keeps the names only, beside the note that it granted the reach.
  it("names a rule granted to children without its query values", async () => {
    const log = vi.spyOn(securityLogModule, "securityLog");
    const w = world(
      row({
        type: "egress_proposal",
        payload: {
          kind: "egress_proposal",
          host: "api.example.com",
          method: "GET",
          path: PATH,
          reason: "the child needs this host",
          forAgentId: "agent-child",
          widerThanDriver: true,
        },
      }),
    );

    await w.service.approveForChildren("appr-1");

    expect(w.written).toEqual([{ pathPattern: PATH, verdict: "allow" }]);
    expect(auditLineOf(log, "approval.verdict")).toMatchObject({
      pathPattern: "/v1/x",
      queryParameters: ["X-Amz-Signature", "sig"],
      childEgressGranted: true,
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
