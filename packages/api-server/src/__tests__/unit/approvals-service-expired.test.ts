import { describe, expect, test } from "vitest";

import type { PendingApprovalRow } from "../../modules/approvals/domain/types.js";
import type { ApprovalsRepository } from "../../modules/approvals/infrastructure/approvals-repository.js";
import { createApprovalsService } from "../../modules/approvals/services/approvals-service.js";

function extAuthzRow(
  overrides: Partial<PendingApprovalRow> = {},
): PendingApprovalRow {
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
      path: "/v1/data",
    },
    createdAt: new Date(),
    expiresAt: new Date(Date.now() - 60_000),
    resolvedAt: null,
    verdict: null,
    decidedBy: null,
    status: "expired",
    deliveredAt: null,
    ...overrides,
  };
}

function makeService(seed: PendingApprovalRow) {
  const rows = [seed];
  const inserts: { verdict: string; agentId: string }[] = [];
  const repo: ApprovalsRepository = {
    insertPending: async () => true,
    insertIfAbsent: async () => true,
    insertSettled: async () => true,
    getPending: async (id) => rows.find((r) => r.id === id) ?? null,
    findActivePendingExtAuthz: async () => null,
    findActivePendingWebSearch: async () => null,
    findActivePendingMcpToolCall: async () => null,
    findActivePendingSlackPost: async () => null,
    consumeAllowOnce: async () => null,
    consumeDenyOnce: async () => null,
    listPendingForOwner: async () => rows,
    listPendingForInstance: async () => rows,
    resolvePending: async (id, verdict, decidedBy) => {
      const row = rows.find((r) => r.id === id && r.status === "pending");
      if (!row) return false;
      row.status = "resolved";
      if (verdict !== "deny_once") row.verdict = verdict;
      row.decidedBy = decidedBy;
      row.resolvedAt = new Date();
      return true;
    },
    resolveExpired: async (id, verdict, decidedBy) => {
      const row = rows.find((r) => r.id === id && r.status === "expired");
      if (!row) return false;
      row.status = "resolved";
      row.verdict = verdict;
      row.decidedBy = decidedBy;
      row.resolvedAt = new Date();
      row.deliveredAt = new Date();
      return true;
    },
    markDelivered: async () => {},
    correctResolvedVerdict: async () => false,
    listResolvedUndelivered: async () => [],
    listPendingRouted: async () => [],
    countSince: async () => 0,
    raiseRoute: async () => false,
    clearRefusal: async () => false,
    expirePending: async () => false,
    expireOverdue: async () => [],
    deleteForAgent: async () => {},
    listDistinctAgentIds: async () => [],
    listPendingChildEgressRequests: async () => [],
    listPendingWiderChildEgressRequests: async () => [],
    listAgentsWithPendingChildEgressRequests: async () => [],
  };
  const service = createApprovalsService({
    repo,
    webSearchRuleWriter: { write: async () => {} },
    egressRuleWriter: {
      insert: async (input) => {
        inserts.push({ verdict: input.verdict, agentId: input.agentId });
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
  });
  return { rows, service, inserts };
}

describe("approvals verdicts on expired requests (#2125)", () => {
  test("approvePermanent writes the rule and resolves an expired row", async () => {
    const { rows, service, inserts } = makeService(extAuthzRow());
    const outcome = await service.approvePermanent("appr-1");
    expect(inserts).toHaveLength(1);
    expect(inserts[0].agentId).toBe("agent-1");
    expect(outcome.outcome).toBe("rule_written_expired");
    expect(rows[0].status).toBe("resolved");
    expect(rows[0].deliveredAt).not.toBeNull();
  });

  test("denyForever resolves an expired row", async () => {
    const { rows, service } = makeService(extAuthzRow());
    await service.denyForever("appr-1");
    expect(rows[0].status).toBe("resolved");
    expect(rows[0].verdict).toBe("deny");
  });

  test("a live pending row still resolves via the CAS path (applied)", async () => {
    const { rows, service } = makeService(
      extAuthzRow({
        status: "pending",
        expiresAt: new Date(Date.now() + 60_000),
      }),
    );
    const outcome = await service.approvePermanent("appr-1");
    expect(outcome.outcome).toBe("applied");
    expect(rows[0].status).toBe("resolved");
  });
});
