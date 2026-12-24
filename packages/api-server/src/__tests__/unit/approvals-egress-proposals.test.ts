import { egressProposalInputSchema } from "api-server-api";
import { describe, expect, it, vi } from "vitest";

import { configureLogger } from "../../core/logger.js";
import * as securityLogModule from "../../core/security-log.js";
import { createEgressProposals } from "../../modules/approvals/services/egress-proposals.js";
import {
  allowMethods,
  fakeRuleWriter,
  makeFakeApprovalsRepo,
  makeTestApprovalsService,
} from "../helpers/approvals-fakes.js";

/**
 * TEST_OVERVIEW: an Agent proposes an egress rule to its owner ahead of need. The proposal waits as an approval; the same rule proposed again joins it, only the owner's verdict writes a rule, and the Agent reads back the verdict.
 */

configureLogger({ level: "error", write: () => {} });

function world(
  opts: {
    allowed?: boolean;
    restricted?: boolean;
    parent?: { reaches: boolean };
  } = {},
) {
  const repo = allowMethods(makeFakeApprovalsRepo().repo, [
    "insertPending",
    "getPending",
    "listPendingForInstance",
    "resolvePending",
  ]);
  const written: {
    agentId: string;
    host: string;
    method: string;
    pathPattern: string;
  }[] = [];
  const askedOfParent: unknown[] = [];
  const proposals = createEgressProposals({
    repo,
    ruleMatcher: {
      match: async () =>
        opts.allowed
          ? {
              verdict: "allow",
              rule: {} as never,
            }
          : null,
    },
    agentId: "agent-1",
    ownerSub: "owner-1",
    parentOf: async () => (opts.parent ? "builder" : null),
    reaches: async (agentId) => (allow) => {
      askedOfParent.push([agentId, allow]);
      return opts.parent?.reaches === true;
    },
    ...(opts.restricted ? { isRestricted: async () => true } : {}),
  });
  const approvals = makeTestApprovalsService({
    repo,
    egressRuleWriter: fakeRuleWriter((rule) => void written.push(rule)),
  });
  return { proposals, approvals, written, repo, askedOfParent };
}

const issues = {
  host: "api.github.com",
  method: "POST",
  path: "/repos/acme/sandbox/issues",
  reason: "file the issue a test asks for",
} as const;

describe("egress proposals", () => {
  // TEST_SCENARIO: the agent proposes a rule twice and gets one proposal; the owner's allow writes exactly the proposed rule, and the agent reads that it was allowed.
  it("writes the proposed rule only when the owner allows it", async () => {
    const w = world();
    const first = await w.proposals.propose(issues);
    expect(first).toMatchObject({ status: "pending" });
    expect(await w.proposals.propose(issues)).toEqual(first);
    expect(w.written).toHaveLength(0);

    const id = (first as { id: string }).id;
    await w.approvals.approvePermanent(id);
    expect(w.written).toMatchObject([
      {
        host: "api.github.com",
        method: "POST",
        pathPattern: "/repos/acme/sandbox/issues",
        verdict: "allow",
        agentId: "agent-1",
      },
    ]);
    expect(await w.proposals.status(id)).toEqual({ id, status: "allowed" });
  });

  // TEST_SCENARIO: a proposed path may carry a query, and the audit line of the proposal keeps the path and the names of its parameters, never a value.
  it("logs the path of a proposal without its query values", async () => {
    const log = vi.spyOn(securityLogModule, "securityLog");
    await world().proposals.propose({
      ...issues,
      path: "/repos/acme/sandbox/issues?sig=s3cr3t",
    });
    expect(JSON.stringify(log.mock.calls)).not.toContain("s3cr3t");
    expect(log.mock.calls[0]?.[2].detail).toMatchObject({
      path: "/repos/acme/sandbox/issues",
      queryParameters: ["sig"],
    });
    log.mockRestore();
  });

  // TEST_SCENARIO: a declined proposal writes no rule, and a rule that already lets the request through files no proposal at all.
  it("writes nothing on a decline and files nothing already allowed", async () => {
    const w = world();
    const proposed = (await w.proposals.propose(issues)) as { id: string };
    await w.approvals.dismiss(proposed.id);
    expect(w.written).toHaveLength(0);
    expect(await w.proposals.status(proposed.id)).toEqual({
      id: proposed.id,
      status: "declined",
    });

    expect(await world({ allowed: true }).proposals.propose(issues)).toEqual({
      status: "already-allowed",
    });
  });

  // TEST_SCENARIO: nobody can allow a rule for a Restricted Agent, so its proposal is refused with that reason, and asking again is refused again: nothing was filed to join. A host a Connection already gives it still answers "already allowed".
  it("refuses a Restricted Agent's proposal and tells it why", async () => {
    const w = world({ restricted: true });
    await expect(w.proposals.propose(issues)).rejects.toThrow(
      "this agent is restricted, so nobody can allow a network rule for it",
    );
    await expect(w.proposals.propose(issues)).rejects.toThrow("restricted");

    expect(
      await world({ restricted: true, allowed: true }).proposals.propose(
        issues,
      ),
    ).toEqual({ status: "already-allowed" });
  });

  // TEST_SCENARIO: agent-1 is a sub-agent of builder and proposes a rule builder's own rules do not cover, although agent-1's own rules would already let the request through. The proposal names builder, and the owner's allow writes the rule for both, so agent-1 can then use it.
  it("proposes a sub-agent's rule for its parent too when the parent lacks it", async () => {
    const w = world({ allowed: true, parent: { reaches: false } });
    const { id } = (await w.proposals.propose(issues)) as { id: string };
    expect(w.askedOfParent).toEqual([
      [
        "builder",
        { host: issues.host, method: issues.method, pathPattern: issues.path },
      ],
    ]);
    expect((await w.repo.getPending(id))?.payload).toMatchObject({
      parentAgentId: "builder",
    });

    await w.approvals.approvePermanent(id);
    expect(w.written.map((rule) => [rule.agentId, rule.pathPattern])).toEqual([
      ["agent-1", issues.path],
      ["builder", issues.path],
    ]);
  });

  // TEST_SCENARIO: builder's rules already cover what its sub-agent proposes, so the owner is asked about the sub-agent alone, and the allow writes nothing for builder.
  it("names no parent when the parent's rules cover the proposal", async () => {
    const w = world({ parent: { reaches: true } });
    const { id } = (await w.proposals.propose(issues)) as { id: string };
    expect((await w.repo.getPending(id))?.payload).not.toHaveProperty(
      "parentAgentId",
    );
    await w.approvals.approvePermanent(id);
    expect(w.written.map((rule) => rule.agentId)).toEqual(["agent-1"]);
  });

  // TEST_SCENARIO: the owner reads the agent's path and reason in a terminal too, so a control character that could rewrite what the owner sees is refused.
  it("refuses control characters in the agent's text", () => {
    for (const bad of [
      { ...issues, reason: "ok\u001b[2K" },
      { ...issues, path: "/repos/\u0007" },
    ]) {
      expect(egressProposalInputSchema.safeParse(bad).success).toBe(false);
    }
    expect(egressProposalInputSchema.safeParse(issues).success).toBe(true);
  });
});
