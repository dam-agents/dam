// TEST_OVERVIEW: a card outside the web UI offers an answer that is remembered as an allowance only to an owner who holds the permission that opens the Agent's network. Nobody holds it on a Restricted Agent, so its card keeps the once answers and the remembered denial, and loses "Always allow".
import { describe, expect, it } from "vitest";
import { createOwnerRequestPorts } from "../../modules/approvals/services/owner-request-ports.js";
import {
  type CardRow,
  hostRow,
  type OwnerRequestView,
} from "../../modules/channels/domain/owner-request-cards.js";
import {
  makeFakeApprovalsRepo,
  makePendingApprovalRow,
} from "../helpers/approvals-fakes.js";

const APP_URL = "https://dam.example.com";

function viewOf(opensNetwork?: (owner: string, agent: string) => boolean) {
  const fake = makeFakeApprovalsRepo();
  fake.setInitial(
    makePendingApprovalRow({
      id: "request-1",
      type: "web_search",
      payload: {
        kind: "web_search",
        key: "search-key",
        query: "dam release notes",
      },
      status: "pending",
    }),
  );
  return createOwnerRequestPorts({
    repo: fake.repo,
    waiters: { count: () => 0 } as never,
    releaseTurnWaits: async () => 0 as never,
    promotionRulesOf: async () => [],
    ...(opensNetwork
      ? {
          opensNetwork: async (owner: string, agent: string) =>
            opensNetwork(owner, agent),
        }
      : {}),
  }).view("request-1");
}

function cardView(overrides: Partial<OwnerRequestView>): OwnerRequestView {
  return {
    id: "request-1",
    kind: "web_search",
    status: "pending",
    agentId: "agent-1",
    agentName: "vault",
    ownerSub: "user-1",
    route: "background",
    summary: "Web search: dam release notes",
    host: "web search",
    createdAt: "2026-12-13T10:00:00Z",
    expiresAt: "2026-12-13T10:30:00Z",
    resolvedAt: null,
    verdict: null,
    decidedBy: null,
    call: null,
    network: null,
    search: { query: "dam release notes", followUps: 0, flagged: null },
    from: null,
    refusedIn: null,
    timesToday: 1,
    restart: { path: false, host: false },
    prompt: null,
    ...overrides,
  };
}

function labelsOf(view: OwnerRequestView): string[] {
  const row: CardRow = {
    view,
    nobodyWaits: true,
    dismissed: false,
    answeredHere: false,
    deciderName: null,
  };
  const actions = hostRow([row], APP_URL).find(
    (block) => block.type === "actions",
  ) as { elements: { text?: { text: string } }[] } | undefined;
  return (actions?.elements ?? []).map((element) => element.text?.text ?? "");
}

const NETWORK = {
  kind: "ext_authz" as const,
  summary: "GET api.example.com/v1",
  host: "api.example.com",
  search: null,
  network: {
    method: "GET",
    host: "api.example.com",
    port: null,
    path: "/v1",
    query: null,
  },
};

describe("the remembered allowance on a card outside the web UI", () => {
  // TEST_SCENARIO: the access decision refuses the request's owner the opening permission on its Agent. The view says so, and the decision was asked for that owner on that Agent.
  it("marks the view of an owner who may not open the Agent's network", async () => {
    const asked: string[] = [];
    const view = await viewOf((owner, agent) => {
      asked.push(`${owner} on ${agent}`);
      return false;
    });

    expect(view?.noRememberedAllow).toBe(true);
    expect(asked).toEqual([`${view?.ownerSub} on ${view?.agentId}`]);
  });

  // TEST_SCENARIO: an owner who holds the permission, and a composition that asks no decision, leave the view unmarked.
  it("leaves the view of an owner who may open it unmarked", async () => {
    expect((await viewOf(() => true))?.noRememberedAllow).toBeUndefined();
    expect((await viewOf())?.noRememberedAllow).toBeUndefined();
  });

  // TEST_SCENARIO: a marked web search keeps "Always deny web search…" and loses "Always allow web search"; an unmarked one has both.
  it("offers no always-allow on a marked web search", () => {
    const marked = labelsOf(cardView({ noRememberedAllow: true }));
    expect(marked).toContain("Always deny web search…");
    expect(marked).not.toContain("Always allow web search");
    expect(labelsOf(cardView({}))).toContain("Always allow web search");
  });

  // TEST_SCENARIO: a marked network request keeps "Always deny…" and loses both "Always allow this path" and "Allow whole host"; an unmarked one has all three.
  it("offers no always-allow on a marked network request", () => {
    const marked = labelsOf(cardView({ ...NETWORK, noRememberedAllow: true }));
    expect(marked).toContain("Always deny…");
    expect(marked).not.toContain("Always allow this path");
    expect(marked).not.toContain("Allow whole host");
    expect(labelsOf(cardView(NETWORK))).toEqual(
      expect.arrayContaining([
        "Always allow this path",
        "Allow whole host",
        "Always deny…",
      ]),
    );
  });
});
