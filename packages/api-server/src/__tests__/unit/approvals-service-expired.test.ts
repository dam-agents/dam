import { describe, expect, test } from "vitest";

import type { PendingApprovalRow } from "../../modules/approvals/domain/types.js";
import {
  makeFakeApprovalsRepo,
  makePendingApprovalRow,
  makeTestApprovalsService,
} from "../helpers/approvals-fakes.js";

function extAuthzRow(
  overrides: Partial<PendingApprovalRow> = {},
): PendingApprovalRow {
  return makePendingApprovalRow({
    expiresAt: new Date(Date.now() - 60_000),
    status: "expired",
    ...overrides,
  });
}

function makeService(seed: PendingApprovalRow) {
  const fake = makeFakeApprovalsRepo();
  fake.setInitial(seed);
  const inserts: { verdict: string; agentId: string }[] = [];
  const service = makeTestApprovalsService({
    repo: fake.repo,
    egressRuleWriter: {
      insert: async (input) => {
        inserts.push({ verdict: input.verdict, agentId: input.agentId });
        return {
          kind: "inserted",
          row: { id: input.id, verdict: input.verdict, source: "inbox" },
        };
      },
    },
  });
  return { rows: fake.rows, service, inserts };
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
