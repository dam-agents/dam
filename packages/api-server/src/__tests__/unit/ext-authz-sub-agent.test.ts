// TEST_OVERVIEW: a sub-agent's network request, from the egress check through the owner's answer and back, over the real bound, the real check and the real approvals service, with fake stores. Builder is the parent and tester its sub-agent. A request passes only when both let it through; what either is not allowed is one question to the owner, who allows it for both or denies it for tester alone. The table pins every combination of the two Agents' rules.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createExtAuthzGate } from "../../modules/approvals/services/ext-authz-gate.js";
import { parentRulesBound } from "../../modules/approvals/services/parent-rules-bound.js";
import {
  fakeRuleWriter,
  makeFakeApprovalsBus,
  makeFakeApprovalsRepo,
  makeTestApprovalsService,
  noBounds,
  noToolAccessLimit,
  noToolCallLabels,
} from "../helpers/approvals-fakes.js";

const OWNER = "ada";
const BUILDER = "builder";
const TESTER = "tester";
const HOST = "api.weather.test";
const PATH = "/v1/today";

type Standing = "allow" | "deny" | "none" | "outside";
interface StoredRule {
  agentId: string;
  method: string;
  pathPattern: string;
  verdict: "allow" | "deny";
}

/* UNIT_BOUNDARY_DESCRIPTION: ada's builder and its sub-agent tester. Each holds the network rule named, on the one host every request goes to; "outside" is a Restricted Agent's host outside its organization. What the owner always allows or denies is stored as a rule and read by the next request. */
function family(
  held: { tester?: Standing; builder?: Standing } = {},
  over: Partial<Parameters<typeof createExtAuthzGate>[0]> = {},
) {
  const rules: StoredRule[] = [];
  const state = { [TESTER]: "none", [BUILDER]: "none" } as Record<
    string,
    Standing
  >;
  Object.assign(state, held);
  const repo = makeFakeApprovalsRepo();
  const ruleMatcher = {
    match: async (
      agentId: string,
      host: string,
      _port: number,
      _tls: boolean,
      method: string,
      path: string,
    ) => {
      const stored = rules.find(
        (rule) =>
          rule.agentId === agentId &&
          [method, "*"].includes(rule.method) &&
          [path, "*"].includes(rule.pathPattern),
      );
      const standing = stored?.verdict ?? state[agentId]!;
      if (standing === "none") return null;
      return {
        verdict: standing === "allow" ? ("allow" as const) : ("deny" as const),
        rule: { host, method: "*", pathPattern: "*" },
        ...(standing === "outside" ? { outside: true as const } : {}),
      };
    },
  };
  const providerScopes = { covers: async () => false };
  const gate = createExtAuthzGate({
    bounds: {
      ...noBounds,
      parent: parentRulesBound({
        parentOf: async (id) => (id === TESTER ? BUILDER : null),
        ruleMatcher,
        providerScopes,
        rulesOf: async () => [],
        platformAllowedAuthorities: [],
      }),
    },
    toolAccess: noToolAccessLimit,
    toolCallLabels: noToolCallLabels,
    repo: repo.repo,
    bus: makeFakeApprovalsBus().bus,
    cardReach: { reachOf: async () => "unlinked" as const },
    attendance: {
      channelTurnKinds: async () => [],
      hasAddressedTurn: async () => false,
      hasReleasedTurn: async () => false,
      hasOpenChannelTurn: async () => false,
      hasInteractiveSession: async () => true,
    },
    identityResolver: {
      resolve: async (agentId) => ({ ownerSub: OWNER, agentId }),
    },
    ruleMatcher,
    providerScopes,
    holdSeconds: 30,
    spend: { checkCall: async () => ({ verdict: "allow" as const }) },
    questions: { ask: async () => {} },
    platformAllowedAuthorities: [],
    ...over,
  });
  const answers = makeTestApprovalsService({
    repo: repo.repo,
    ownerSub: OWNER,
    actor: OWNER,
    egressRuleWriter: fakeRuleWriter(
      ({ agentId, method, pathPattern, verdict }) =>
        void rules.push({ agentId, method, pathPattern, verdict }),
    ),
  });
  const send = (
    agentId = TESTER,
    more: Partial<Parameters<typeof gate.gateRequest>[0]> = {},
  ) =>
    gate.gateRequest({
      agentId,
      host: HOST,
      port: 443,
      tls: true,
      method: "GET",
      path: PATH,
      ...more,
    });
  /* UNIT_BOUNDARY_DESCRIPTION: one request that waits for ada, and the one question it is. */
  const ask = async (agentId = TESTER) => {
    const decision = send(agentId);
    await vi.advanceTimersByTimeAsync(0);
    const waiting = repo.rows.filter((row) => row.status === "pending");
    expect(waiting).toHaveLength(1);
    return { decision, question: waiting[0]! };
  };
  return { send, ask, answers, rules, state, rows: repo.rows };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/* UNIT_BOUNDARY_DESCRIPTION: lets a held request read its answer, which it does every 15 seconds, and well before the hold ends. */
const settle = async <T>(decision: Promise<T>): Promise<T> => {
  await vi.advanceTimersByTimeAsync(16_000);
  return decision;
};
const forBoth = { payload: { host: HOST, parentAgentId: BUILDER } };

describe("tester's request, by tester's own rule and builder's", () => {
  // TEST_SCENARIO: all nine combinations. "asks for both" names builder in the question; "asks" is tester's own question, as for an Agent with no parent.
  it.each<
    [Standing, Standing, "passes" | "asks" | "asks for both" | "refused"]
  >([
    ["allow", "allow", "passes"],
    ["none", "allow", "asks"],
    ["deny", "allow", "refused"],
    ["allow", "none", "asks for both"],
    ["none", "none", "asks for both"],
    ["deny", "none", "refused"],
    ["allow", "deny", "refused"],
    ["none", "deny", "refused"],
    ["deny", "deny", "refused"],
  ])("tester %s, builder %s: %s", async (tester, builder, outcome) => {
    const w = family({ tester, builder });
    if (outcome === "passes") {
      expect(await w.send()).toBe("allow");
      expect(w.rows).toEqual([]);
    } else if (outcome === "refused") {
      expect(await w.send()).toMatchObject({ verdict: "refuse" });
      expect(w.rows).toEqual([]);
    } else {
      const { decision, question } = await w.ask();
      expect(question).toMatchObject({ agentId: TESTER, ownerSub: OWNER });
      expect("parentAgentId" in question.payload).toBe(
        outcome === "asks for both",
      );
      await w.answers.dismiss(question.id);
      expect(await settle(decision)).toBe("deny");
    }
  });
});

describe("the owner's answer to one question for both", () => {
  it("always allow: one answer writes both rules, and both reach the host from then on", async () => {
    const w = family();
    const { decision, question } = await w.ask();
    expect(question).toMatchObject(forBoth);
    await w.answers.approvePermanent(question.id);
    expect(await settle(decision)).toBe("allow");
    expect(w.rules.map(({ agentId, verdict }) => [agentId, verdict])).toEqual([
      [TESTER, "allow"],
      [BUILDER, "allow"],
    ]);
    expect(await w.send(TESTER)).toBe("allow");
    expect(await w.send(BUILDER)).toBe("allow");
    expect(w.rows).toHaveLength(1);
  });

  it("allow once: this request passes, no rule is written, and the next one asks again", async () => {
    const w = family({ tester: "allow" });
    const { decision, question } = await w.ask();
    await w.answers.approveOnce(question.id);
    expect(await settle(decision)).toBe("allow");
    expect(w.rules).toEqual([]);
    const next = await w.ask();
    expect(next.question.id).not.toBe(question.id);
    await w.answers.dismiss(next.question.id);
    expect(await settle(next.decision)).toBe("deny");
  });

  it("always deny: only tester is denied, and builder is still asked for itself", async () => {
    const w = family();
    const { decision, question } = await w.ask();
    await w.answers.denyForever(question.id);
    expect(await settle(decision)).toBe("deny");
    expect(w.rules.map(({ agentId, verdict }) => [agentId, verdict])).toEqual([
      [TESTER, "deny"],
    ]);
    const own = await w.ask(BUILDER);
    expect(own.question.agentId).toBe(BUILDER);
    expect("parentAgentId" in own.question.payload).toBe(false);
    await w.answers.dismiss(own.question.id);
    await settle(own.decision);
  });

  it("a deny builder gets while tester waits wins over an allow once", async () => {
    const w = family();
    const { decision, question } = await w.ask();
    w.state[BUILDER] = "deny";
    await w.answers.approveOnce(question.id);
    expect(await settle(decision)).toMatchObject({
      verdict: "refuse",
      basis: "parent",
    });
  });
});

describe("an answer given for tester alone", () => {
  // TEST_SCENARIO: builder may reach the host, so ada is asked for tester alone. While that waits, builder loses its rule: ada's answer said nothing about builder, so the request is refused, and sent again it asks for both.
  it.each(["approveOnce", "approvePermanent"] as const)(
    "does not count for builder, which lost its rule meanwhile: %s",
    async (answer) => {
      const w = family({ builder: "allow" });
      const { decision, question } = await w.ask();
      expect("parentAgentId" in question.payload).toBe(false);
      w.state[BUILDER] = "none";
      await w.answers[answer](question.id);
      expect(await settle(decision)).toMatchObject({
        verdict: "refuse",
        basis: "parent",
      });
      const again = await w.ask();
      expect(again.question).toMatchObject(forBoth);
      await w.answers.dismiss(again.question.id);
      await settle(again.decision);
    },
  );

  // TEST_SCENARIO: ada allowed one request of tester alone after its client gave up, so the answer waits for the next try. Builder has lost its rule by then, so the next try does not take it.
  it("left unused, is not taken by a request that needs both", async () => {
    const w = family({ builder: "allow" });
    const gone = new AbortController();
    const first = w.send(TESTER, { signal: gone.signal });
    await vi.advanceTimersByTimeAsync(0);
    gone.abort();
    await settle(first);
    await w.answers.approveOnce(w.rows[0]!.id);
    w.state[BUILDER] = "none";
    const { decision, question } = await w.ask();
    expect(question).toMatchObject(forBoth);
    await w.answers.dismiss(question.id);
    expect(await settle(decision)).toBe("deny");
  });
});

describe("other ways the check lets a request through", () => {
  it("a provider tester is said to hold does not stand in for builder", async () => {
    const w = family({}, { providerScopes: { covers: async () => true } });
    const { decision, question } = await w.ask();
    expect(question).toMatchObject(forBoth);
    await w.answers.dismiss(question.id);
    expect(await settle(decision)).toBe("deny");
  });

  // TEST_SCENARIO: builder is Restricted and the host lies outside its organization, while a rule of tester's own allows it. The gateway did not hand over the whole request, so ada cannot read it: it is refused at once.
  it("a host outside a Restricted builder's organization is never asked about unread", async () => {
    const w = family({ tester: "allow", builder: "outside" });
    expect(await w.send()).toMatchObject({
      verdict: "refuse",
      basis: "outside",
    });
    expect(w.rows).toEqual([]);
  });

  it("and is shown whole when it can be, for one answer", async () => {
    const w = family({ tester: "outside", builder: "outside" });
    const decision = w.send(TESTER, {
      tlsHost: HOST,
      whole: { readable: true },
      headers: {},
    });
    await vi.advanceTimersByTimeAsync(0);
    const [question] = w.rows;
    expect(question).toMatchObject(forBoth);
    expect(question!.payload).toHaveProperty("contentKey");
    expect((await w.answers.approvePermanent(question!.id)).outcome).toBe(
      "not_actionable",
    );
    await w.answers.approveOnce(question!.id);
    expect(await settle(decision)).toBe("allow");
  });
});
