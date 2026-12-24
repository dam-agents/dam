// TEST_OVERVIEW: the owner's verdicts on a held web search. Allow once and deny answer only the held search. Always allow and always deny write the agent's one web search rule, never an egress rule and never anything about the query, and they still write it when the hold already expired, so the agent's next search is answered by the rule. When two permanent answers race, only the one that settles the search writes the rule. Allowing a whole host has no meaning for a search, so it changes nothing.
import { describe, expect, it } from "vitest";
import type { PendingApprovalRow } from "../../modules/approvals/domain/types.js";
import {
  allowMethods,
  fakeRuleWriter,
  makeFakeApprovalsRepo,
  makePendingApprovalRow,
  makeTestApprovalsService,
} from "../helpers/approvals-fakes.js";

function searchRow(status: PendingApprovalRow["status"]): PendingApprovalRow {
  return makePendingApprovalRow({
    id: "search-1",
    type: "web_search",
    payload: { kind: "web_search", query: "dam news", key: "query:k" },
    status,
  });
}

function makeService(seed: PendingApprovalRow) {
  const fake = makeFakeApprovalsRepo();
  fake.setInitial(seed);
  const webSearchRules: {
    agentIds: readonly string[];
    verdict: string;
    decidedBy: string;
  }[] = [];
  const egressRules: unknown[] = [];
  const service = makeTestApprovalsService({
    repo: allowMethods(fake.repo, [
      "getPending",
      "resolvePending",
      "resolveExpired",
    ]),
    webSearchRuleWriter: {
      write: async (input) => void webSearchRules.push(input),
    },
    egressRuleWriter: fakeRuleWriter((rule) => {
      egressRules.push(rule);
      throw new Error("a web search verdict writes no egress rule");
    }),
  });
  return { rows: fake.rows, service, webSearchRules, egressRules };
}

describe("verdicts on a held web search", () => {
  // TEST_SCENARIO: a search whose query was flagged as holding personal data or a secret takes the once answers only. Always allow and always deny change nothing and write no rule, while it waits and after it expired, so one click on such a search can never decide every later search.
  it("writes no rule from a flagged search", async () => {
    const flagged = (status: PendingApprovalRow["status"]) =>
      makePendingApprovalRow({
        id: "search-1",
        type: "web_search",
        payload: {
          kind: "web_search",
          query: "who is jana@example.com",
          key: "query:k",
          flagged: {
            kinds: ["email"],
            spans: [{ kind: "email", start: 7, end: 23 }],
          },
        },
        status,
      });
    for (const status of ["pending", "expired"] as const) {
      const w = makeService(flagged(status));
      expect((await w.service.approvePermanent("search-1")).outcome).toBe(
        "not_actionable",
      );
      expect((await w.service.denyForever("search-1")).outcome).toBe(
        "not_actionable",
      );
      expect(w.webSearchRules).toEqual([]);
      expect(w.rows[0]!.status).toBe(status);
    }

    const once = makeService(flagged("pending"));
    expect((await once.service.approveOnce("search-1")).outcome).toBe(
      "applied",
    );
    expect(once.rows[0]!.verdict).toBe("allow_once");
  });

  // TEST_SCENARIO: allow once and deny answer the one held search and write no rule.
  it("answers once without a rule", async () => {
    const allowed = makeService(searchRow("pending"));
    expect((await allowed.service.approveOnce("search-1")).outcome).toBe(
      "applied",
    );
    expect(allowed.rows[0]!.verdict).toBe("allow_once");

    const denied = makeService(searchRow("pending"));
    expect((await denied.service.dismiss("search-1")).outcome).toBe("applied");
    expect(denied.rows[0]!.verdict).toBe("deny_once");
    expect([...allowed.webSearchRules, ...denied.webSearchRules]).toEqual([]);
  });

  // TEST_SCENARIO: always allow and always deny write the agent's web search rule, by the owner, and resolve the held search with the same verdict.
  it("writes the agent's web search rule when always", async () => {
    const allowed = makeService(searchRow("pending"));
    const outcome = await allowed.service.approvePermanent("search-1");
    expect(outcome).toEqual({
      outcome: "applied",
      type: "web_search",
      rule: null,
    });
    expect(allowed.webSearchRules).toEqual([
      { agentIds: ["agent-1"], verdict: "allow", decidedBy: "owner-1" },
    ]);

    const denied = makeService(searchRow("pending"));
    await denied.service.denyForever("search-1");
    expect(denied.webSearchRules).toEqual([
      { agentIds: ["agent-1"], verdict: "deny", decidedBy: "owner-1" },
    ]);
    expect(denied.rows[0]!.verdict).toBe("deny");
    expect([...allowed.egressRules, ...denied.egressRules]).toEqual([]);
  });

  // TEST_SCENARIO: a hold that already expired, as an unattended run's does at once, still takes a permanent verdict, so the next run's search is answered by the rule.
  it("writes the rule on an expired search", async () => {
    const { service, webSearchRules } = makeService(searchRow("expired"));
    expect((await service.approvePermanent("search-1")).outcome).toBe(
      "rule_written_expired",
    );
    expect(webSearchRules).toHaveLength(1);
  });

  // TEST_SCENARIO: always allow and always deny given at the same time both read the search as waiting; only the answer that settles it writes the rule, so the stored rule matches the settled verdict and the losing answer changes nothing.
  it("lets only the winning answer write the rule", async () => {
    const { rows, service, webSearchRules } = makeService(searchRow("pending"));
    const [allowed, denied] = await Promise.all([
      service.approvePermanent("search-1"),
      service.denyForever("search-1"),
    ]);

    expect(allowed.outcome).toBe("applied");
    expect(denied.outcome).toBe("not_actionable");
    expect(rows[0]!.verdict).toBe("allow");
    expect(webSearchRules).toEqual([
      { agentIds: ["agent-1"], verdict: "allow", decidedBy: "owner-1" },
    ]);
  });

  // TEST_SCENARIO: allowing a whole host does not apply to a search, so it writes nothing.
  it("does nothing for allow all of a host", async () => {
    const { service, webSearchRules, egressRules } = makeService(
      searchRow("pending"),
    );
    expect((await service.approveHost("search-1")).outcome).toBe(
      "not_actionable",
    );
    expect([...webSearchRules, ...egressRules]).toEqual([]);
  });
});
