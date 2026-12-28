import { describe, expect, it } from "vitest";
import {
  agentsAnsweredFor,
  type PendingApprovalRow,
} from "../../modules/approvals/domain/types.js";
import { createOwnerRequestPorts } from "../../modules/approvals/services/owner-request-ports.js";
import type { EgressRuleWriter } from "../../modules/approvals/services/approvals-service.js";
import {
  fakeRuleWriter,
  makeFakeApprovalsRepo,
  makePendingApprovalRow,
  makeTestApprovalsService,
} from "../helpers/approvals-fakes.js";

/**
 * TEST_OVERVIEW: the owner's answer to a request that names a parent. Tester is a sub-agent of builder, and tester asked for something builder is not allowed either, so an allow is for both. An allow that stays writes both rules through one call, a denial and an allow once touch nothing of builder, a rule builder holds against it stops the answer, and an API key that is not bound to both Agents cannot answer at all.
 */

const TESTER = "tester";
const BUILDER = "builder";

const network = (
  parentAgentId: string | undefined,
  status: PendingApprovalRow["status"] = "pending",
) =>
  makePendingApprovalRow({
    agentId: TESTER,
    payload: {
      kind: "ext_authz",
      host: "api.example.com",
      method: "GET",
      path: "/v1/data",
      ...(parentAgentId === undefined ? {} : { parentAgentId }),
    },
    status,
  });

const search = () =>
  makePendingApprovalRow({
    type: "web_search",
    agentId: TESTER,
    payload: {
      kind: "web_search",
      query: "dam news",
      key: "query:k",
      parentAgentId: BUILDER,
    },
  });

function world(
  row: PendingApprovalRow,
  opts: { binding?: readonly string[]; writer?: EgressRuleWriter } = {},
) {
  const fake = makeFakeApprovalsRepo();
  fake.setInitial(row);
  const rules: [string, string, string, string][] = [];
  const searchRules: [readonly string[], string][] = [];
  const service = makeTestApprovalsService({
    repo: fake.repo,
    egressRuleWriter:
      opts.writer ??
      fakeRuleWriter(({ agentId, verdict, method, pathPattern }) =>
        rules.push([agentId, verdict, method, pathPattern]),
      ),
    webSearchRuleWriter: {
      write: async ({ agentIds, verdict }) =>
        void searchRules.push([agentIds, verdict]),
    },
    ...(opts.binding ? { agentBinding: opts.binding } : {}),
  });
  return { fake, service, rules, searchRules };
}

describe("an answer to a request that names a parent", () => {
  it.each(["pending", "expired"] as const)(
    "writes the allowed path for both, from a %s request",
    async (status) => {
      const w = world(network(BUILDER, status));
      await w.service.approvePermanent("appr-1");
      expect(w.rules).toEqual([
        [TESTER, "allow", "GET", "/v1/data"],
        [BUILDER, "allow", "GET", "/v1/data"],
      ]);
      expect(w.fake.rows[0]).toMatchObject({ verdict: "allow" });
    },
  );

  it("writes the allowed host for both", async () => {
    const w = world(network(BUILDER));
    await w.service.approveHost("appr-1");
    expect(w.rules).toEqual([
      [TESTER, "allow", "*", "*"],
      [BUILDER, "allow", "*", "*"],
    ]);
  });

  it("writes the web search rule for both", async () => {
    const w = world(search());
    await w.service.approvePermanent("appr-1");
    expect(w.searchRules).toEqual([[[TESTER, BUILDER], "allow"]]);
  });

  it("writes a denial for the sub-agent alone", async () => {
    const path = world(network(BUILDER));
    await path.service.denyForever("appr-1");
    expect(path.rules).toEqual([[TESTER, "deny", "GET", "/v1/data"]]);

    const query = world(search());
    await query.service.denyForever("appr-1");
    expect(query.searchRules).toEqual([[[TESTER], "deny"]]);
  });

  it("writes nothing for an allow once or a dismissal", async () => {
    const once = world(network(BUILDER));
    await once.service.approveOnce("appr-1");
    const dismissed = world(network(BUILDER));
    await dismissed.service.dismiss("appr-1");
    expect([...once.rules, ...dismissed.rules]).toEqual([]);
    expect(once.fake.rows[0]).toMatchObject({ verdict: "allow_once" });
  });

  it("writes for the sub-agent alone when the request names no parent", async () => {
    const w = world(network(undefined));
    await w.service.approvePermanent("appr-1");
    expect(w.rules).toEqual([[TESTER, "allow", "GET", "/v1/data"]]);
  });

  it("stays unanswered when the parent holds the opposite rule, and says where to find it", async () => {
    const w = world(network(BUILDER), {
      writer: {
        insertForEach: async () => ({
          kind: "verdict-clash",
          agentId: BUILDER,
          existing: { id: "rule-1", verdict: "deny", source: "manual" },
        }),
      },
    });
    await expect(w.service.approvePermanent("appr-1")).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining("its parent's Network access"),
    });
    expect(w.fake.rows[0]).toMatchObject({ status: "pending", verdict: null });
  });
});

describe("an API key bound to one of the two", () => {
  it.each([TESTER, BUILDER])(
    "bound to %s, answers nothing that names both",
    async (binding) => {
      for (const answer of [
        "approveOnce",
        "approvePermanent",
        "approveHost",
        "denyForever",
        "dismiss",
      ] as const) {
        const w = world(network(BUILDER), { binding: [binding] });
        await expect(w.service[answer]("appr-1")).rejects.toMatchObject({
          code: "FORBIDDEN",
        });
        expect(w.rules).toEqual([]);
        expect(w.fake.rows[0]).toMatchObject({ status: "pending" });
      }
    },
  );

  it("bound to the sub-agent, answers what is about the sub-agent alone", async () => {
    const w = world(network(undefined), { binding: [TESTER] });
    await w.service.approvePermanent("appr-1");
    expect(w.rules).toEqual([[TESTER, "allow", "GET", "/v1/data"]]);
  });
});

describe("the Agents an answer is about", () => {
  it("are the one that asked, and the parent the request names", () => {
    expect(agentsAnsweredFor(network(BUILDER))).toEqual([TESTER, BUILDER]);
    expect(agentsAnsweredFor(search())).toEqual([TESTER, BUILDER]);
    expect(agentsAnsweredFor(network(undefined))).toEqual([TESTER]);
  });
});

describe("the restart a card outside the web app warns of", () => {
  // TEST_SCENARIO: an allow of the path makes a gateway open requests to the host, unless it already does. Tester's already does, so the card warns only when the request names builder and builder's does not.
  it("is a restart of either Agent's network access", async () => {
    const opened = [
      {
        id: "rule-1",
        host: "api.example.com",
        method: "GET",
        pathPattern: "/v2/*",
        source: "manual" as const,
      },
    ];
    const restartOf = async (
      parentAgentId: string | undefined,
      openedOn: readonly string[],
    ) => {
      const fake = makeFakeApprovalsRepo();
      fake.setInitial(network(parentAgentId));
      const view = await createOwnerRequestPorts({
        repo: fake.repo,
        waiters: { count: () => 0 } as never,
        releaseTurnWaits: async () => 0 as never,
        promotionRulesOf: async (agentId) =>
          openedOn.includes(agentId) ? opened : [],
      }).view("appr-1");
      return view?.restart.path;
    };
    expect(await restartOf(undefined, [TESTER])).toBe(false);
    expect(await restartOf(BUILDER, [TESTER])).toBe(true);
    expect(await restartOf(BUILDER, [TESTER, BUILDER])).toBe(false);
  });
});
