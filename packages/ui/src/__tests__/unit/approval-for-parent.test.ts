// @vitest-environment happy-dom
// TEST_OVERVIEW: how the web app shows a request the owner answers for a sub-agent and its parent. Tester is a sub-agent of builder. The card says an allow is for both and names builder, the same request of tester alone is another card, and a restart of either's network access is asked about before an allow that stays; a denial is written on tester alone, so it asks about tester alone.
import type { ApprovalView, PromotionRule } from "api-server-api";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  rules: new Map<string, unknown[]>(),
  confirm: vi.fn(async (..._args: unknown[]) => true),
}));

vi.mock("../../store.js", () => ({
  useStore: (select: (s: Record<string, unknown>) => unknown) =>
    select({ showConfirm: state.confirm }),
}));
vi.mock("../../modules/agents/api/queries.js", () => ({
  useAgent: (id: string | null) =>
    id === "builder" ? { id, name: "Builder" } : null,
}));
vi.mock("../../modules/egress-rules/api/queries.js", () => ({
  fetchEgressRulesForAgent: async (agentId: string) =>
    state.rules.get(agentId) ?? [],
}));

const { AllowedForParentNote } =
  await import("../../modules/approvals/components/allowed-for-parent-note.js");
const { useEgressApprovalRestart } =
  await import("../../modules/approvals/lib/egress-approval-restart.js");
const { approvalGroupKey } =
  await import("../../modules/approvals/lib/group-approvals.js");

const network = (parentAgentId?: string) =>
  ({
    id: "request-1",
    agentId: "tester",
    status: "pending",
    payload: {
      kind: "ext_authz",
      host: "api.weather.test",
      method: "GET",
      path: "/today",
      ...(parentAgentId === undefined ? {} : { parentAgentId }),
    },
  }) as ApprovalView;
const search = (parentAgentId?: string) =>
  ({
    ...network(),
    payload: {
      kind: "web_search",
      query: "dam news",
      key: "query:k",
      ...(parentAgentId === undefined ? {} : { parentAgentId }),
    },
  }) as ApprovalView;

const noteOf = (approval: ApprovalView) => {
  const holder = document.createElement("div");
  holder.innerHTML = renderToStaticMarkup(
    createElement(AllowedForParentNote, { approval }),
  );
  return holder.textContent;
};

const inspected: PromotionRule & { id: string } = {
  id: "rule-1",
  host: "api.weather.test",
  method: "GET",
  pathPattern: "/tomorrow",
  source: "manual",
};

const restartOf = (approval: ApprovalView) => {
  let restart: ReturnType<typeof useEgressApprovalRestart> | undefined;
  const Probe = () => {
    restart = useEgressApprovalRestart(approval);
    return null;
  };
  renderToStaticMarkup(createElement(Probe));
  return restart!;
};

beforeEach(() => {
  state.rules = new Map();
  state.confirm.mockClear();
});

describe("the card of a request that is for the parent too", () => {
  it("says an allow is for both, and names the parent", () => {
    for (const approval of [network("builder"), search("builder")])
      expect(noteOf(approval)).toBe(
        "Its parent, Builder, is not allowed this yet. If you allow it, you allow it for both.",
      );
  });

  it("says so without a name when the reader does not see the parent", () => {
    expect(noteOf(network("hidden"))).toBe(
      "Its parent is not allowed this yet. If you allow it, you allow it for both.",
    );
  });

  it("says nothing when the request is the agent's alone", () => {
    expect(noteOf(network())).toBe("");
    expect(noteOf(search())).toBe("");
  });

  it("is apart from the card of the same request of the sub-agent alone", () => {
    for (const request of [network, search]) {
      expect(approvalGroupKey(request("builder"))).not.toBe(
        approvalGroupKey(request()),
      );
      expect(approvalGroupKey(request("builder"))).toBe(
        approvalGroupKey(request("builder")),
      );
    }
  });
});

describe("the question before a restart of network access", () => {
  // TEST_SCENARIO: tester's gateway already reads requests to the host and builder's does not, so only builder's restarts, and only for an allow.
  it("is asked for the parent's restart too, on an allow", async () => {
    state.rules.set("tester", [inspected]);
    const restart = restartOf(network("builder"));
    expect(await restart.confirmAllowPath("Allow & restart")).toBe(true);
    expect(state.confirm).toHaveBeenCalledTimes(1);

    state.confirm.mockClear();
    expect(await restart.confirmDenyPath("Deny & restart")).toBe(true);
    expect(state.confirm).not.toHaveBeenCalled();
  });

  it("is not asked when neither restarts, nor for a parent the request does not name", async () => {
    state.rules.set("tester", [inspected]);
    expect(await restartOf(network()).confirmAllowPath("Allow & restart")).toBe(
      true,
    );
    state.rules.set("builder", [inspected]);
    expect(
      await restartOf(network("builder")).confirmAllowPath("Allow & restart"),
    ).toBe(true);
    expect(state.confirm).not.toHaveBeenCalled();
  });
});
