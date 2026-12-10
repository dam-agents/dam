import { ruleSpeaksFor } from "../../modules/egress-rules/domain/rule-speaks-for.js";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { createExtAuthzGate } from "../../modules/approvals/services/ext-authz-gate.js";
import * as securityLogModule from "../../core/security-log.js";
import {
  makeFakeApprovalsBus as makeFakeBus,
  makeFakeApprovalsRepo as makeFakeRepo,
  noToolAccessLimit,
  noToolCallLabels,
} from "../helpers/approvals-fakes.js";
import {
  events$,
  ofType,
  EventType,
  type ApprovalResolved,
} from "../../events.js";

const unlinkedReach = { reachOf: async () => "unlinked" as const };

function withTurnKinds<T extends object>(attendance: T) {
  return {
    channelTurnKinds: async () => [],
    hasAddressedTurn: async () => false,
    hasReleasedTurn: async () => false,
    ...attendance,
  };
}

const noSpend = {
  checkCall: async () => ({ verdict: "allow" as const, rule: anyRule }),
};
const noQuestions = { ask: async () => {} };

const identityResolver = {
  resolve: async (agentId: string) =>
    agentId === "missing" ? null : { ownerSub: "user-1", agentId: "agent-1" },
};

const noMatchRules = { match: async () => null };

const noProviderScopes = { covers: async () => false };

const anyRule = { host: "api.x", method: "*", pathPattern: "*" };

const attended = {
  hasOpenChannelTurn: async () => false,
  hasInteractiveSession: async () => false,
};

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

describe("ext-authz gate", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns the matched verdict without writing a pending row", async () => {
    const repo = makeFakeRepo();
    const bus = makeFakeBus();
    const gate = createExtAuthzGate({
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
      waitingRuleSpeaksFor: ruleSpeaksFor,
      repo: repo.repo,
      bus: bus.bus,
      cardReach: unlinkedReach,
      attendance: withTurnKinds(attended),
      identityResolver,
      ruleMatcher: { match: async () => ({ verdict: "allow", rule: anyRule }) },
      providerScopes: noProviderScopes,
      holdSeconds: 30,
      spend: noSpend,
      questions: noQuestions,
      platformAllowedAuthorities: [],
    });

    const verdict = await gate.gateRequest({
      agentId: "inst-1",
      host: "api.x",
      port: 443,
      tls: true,
      method: "GET",
      path: "/",
    });

    expect(verdict).toBe("allow");
    expect(repo.inserts).toBe(0);
    expect(bus.publishes).toHaveLength(0);
  });

  // TEST_SCENARIO: a request's query can carry a signed link's signature or a token the caller put there, so no audit log line of any decision carries a query value: every line keeps the path and the names of its parameters, while the rules still match the whole path and the approval still shows it.
  it("records the path and query parameter names, never a value", async () => {
    const log = vi.spyOn(securityLogModule, "securityLog");
    const path = "/v1/x?X-Amz-Signature=s3cr3t&sig=a%20b";
    const asked: string[] = [];
    const gateWith = (
      over: Partial<Parameters<typeof createExtAuthzGate>[0]> = {},
    ) =>
      createExtAuthzGate({
        toolAccess: noToolAccessLimit,
        toolCallLabels: noToolCallLabels,
        waitingRuleSpeaksFor: ruleSpeaksFor,
        repo: makeFakeRepo().repo,
        bus: makeFakeBus().bus,
        cardReach: unlinkedReach,
        attendance: withTurnKinds(attended),
        identityResolver,
        ruleMatcher: {
          match: async (_id, host, _port, _tls, _method, requested) => {
            asked.push(requested);
            return host === "h"
              ? { verdict: "deny" as const, rule: anyRule }
              : null;
          },
        },
        providerScopes: noProviderScopes,
        holdSeconds: 30,
        spend: noSpend,
        questions: noQuestions,
        platformAllowedAuthorities: [],
        ...over,
      });
    const request = {
      agentId: "inst-1",
      host: "h",
      port: 443,
      tls: true,
      method: "GET",
      path,
    };
    const held = makeFakeRepo();
    const heldBus = makeFakeBus();

    expect(await gateWith().gateRequest(request)).toMatchObject({
      verdict: "refuse",
      basis: "rule",
    });
    expect(
      await gateWith({ platformAllowedAuthorities: ["h:443"] }).gateRequest(
        request,
      ),
    ).toBe("allow");
    void gateWith({ repo: held.repo, bus: heldBus.bus }).gateRequest({
      ...request,
      host: "unlisted",
    });
    await flushMicrotasks();
    expect(
      await gateWith().gateRequest({ ...request, path: "/v1/x" }),
    ).toMatchObject({ verdict: "refuse", basis: "rule" });

    expect(asked).toEqual([path, path, "/v1/x"]);
    const lines = JSON.stringify(log.mock.calls);
    expect(lines).not.toContain("s3cr3t");
    expect(lines).not.toContain("a%20b");
    const details = log.mock.calls.map(
      ([, , fields]) =>
        fields.detail as {
          path?: string;
          queryParameters?: readonly string[];
        },
    );
    expect(details).toHaveLength(4);
    for (const detail of details) expect(detail.path).toBe("/v1/x");
    expect(details.filter((d) => d.queryParameters === undefined)).toHaveLength(
      1,
    );
    for (const detail of details) {
      if (detail.queryParameters === undefined) continue;
      expect(detail.queryParameters).toEqual(["X-Amz-Signature", "sig"]);
    }

    expect(held.rows[0].payload).toMatchObject({ kind: "ext_authz", path });
    expect(heldBus.publishes[0].payload).toContain(path);
    log.mockRestore();
  });

  // TEST_SCENARIO: the lines that refuse a request before its rules answer, and the one an unlisted open child gets, narrow the path the same way: an unresolved identity, a dot segment, an unattended channel turn and an open child each keep the path and the names of its parameters only.
  it("narrows the path of every refusal it logs", async () => {
    const log = vi.spyOn(securityLogModule, "securityLog");
    const path = "/v1/x?sig=s3cr3t";
    const gateWith = (
      over: Partial<Parameters<typeof createExtAuthzGate>[0]> = {},
      requestPath = path,
    ) => {
      const gate = createExtAuthzGate({
        toolAccess: noToolAccessLimit,
        toolCallLabels: noToolCallLabels,
        waitingRuleSpeaksFor: ruleSpeaksFor,
        repo: makeFakeRepo().repo,
        bus: makeFakeBus().bus,
        cardReach: unlinkedReach,
        attendance: withTurnKinds(attended),
        identityResolver,
        ruleMatcher: noMatchRules,
        providerScopes: noProviderScopes,
        holdSeconds: 30,
        spend: noSpend,
        questions: noQuestions,
        platformAllowedAuthorities: [],
        ...over,
      });
      return gate.gateRequest({
        agentId: "inst-1",
        host: "h",
        port: 443,
        tls: true,
        method: "GET",
        path: requestPath,
      });
    };

    expect(await gateWith({}, "/v1/../x?sig=s3cr3t")).toBe("deny");
    expect(
      await gateWith({ identityResolver: { resolve: async () => null } }),
    ).toBe("deny");
    expect(
      await gateWith({
        attendance: withTurnKinds({
          hasOpenChannelTurn: async () => true,
          hasInteractiveSession: async () => false,
        }),
      }),
    ).toBe("deny");
    expect(
      await gateWith({
        identityResolver: {
          resolve: async () => ({
            ownerSub: "user-1",
            agentId: "agent-child",
            own: { mode: "open" as const, parentAgentId: "agent-driver" },
          }),
        },
      }),
    ).toBe("deny");

    const details = log.mock.calls.map(
      ([, , fields]) =>
        fields.detail as {
          path?: string;
          queryParameters?: readonly string[];
        },
    );
    expect(details.length).toBeGreaterThanOrEqual(4);
    expect(JSON.stringify(log.mock.calls)).not.toContain("s3cr3t");
    for (const detail of details) {
      expect(detail.path).not.toContain("?");
      expect(detail.queryParameters).toEqual(["sig"]);
    }
    log.mockRestore();
  });

  // TEST_SCENARIO: a child launched with open egress is decided by its own rules alone: a host they allow passes, and a host they do not list is denied with no prompt, since the user chose not to see that child's traffic.
  it("denies an open child's unlisted host without holding", async () => {
    const repo = makeFakeRepo();
    const bus = makeFakeBus();
    const gate = createExtAuthzGate({
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
      waitingRuleSpeaksFor: ruleSpeaksFor,
      repo: repo.repo,
      bus: bus.bus,
      cardReach: unlinkedReach,
      attendance: withTurnKinds(attended),
      identityResolver: {
        resolve: async () => ({
          ownerSub: "user-1",
          agentId: "agent-child",
          own: { mode: "open" as const, parentAgentId: "agent-driver" },
        }),
      },
      ruleMatcher: {
        match: async (_agentId: string, host: string) =>
          host === "allowed.example.com"
            ? {
                verdict: "allow" as const,
                rule: { host, method: "*", pathPattern: "*" },
              }
            : null,
      },
      providerScopes: noProviderScopes,
      holdSeconds: 30,
      spend: noSpend,
      questions: noQuestions,
      platformAllowedAuthorities: [],
    });
    const request = (host: string) =>
      gate.gateRequest({
        agentId: "agent-child",
        host,
        port: 443,
        tls: true,
        method: "GET",
        path: "/",
      });
    expect(await request("allowed.example.com")).toBe("allow");
    expect(await request("other.example.com")).toBe("deny");
    expect(repo.rows).toHaveLength(0);
    expect(bus.publishes).toHaveLength(0);
  });

  // TEST_SCENARIO: an open child's driver asked for a rule that waits for the owner. A request that rule would allow is held on that request, not refused: it passes when the owner allows the rule, and is refused with the reason in the answer when the owner declines it. The gate files no request of its own, and a host the driver never asked for is still denied at once.
  it("holds an open child's request that a waiting rule would allow", async () => {
    const repo = makeFakeRepo();
    const bus = makeFakeBus();
    const waiting = (id: string, host: string) =>
      repo.setInitial({
        id,
        type: "egress_proposal",
        agentId: "agent-child",
        ownerSub: "user-1",
        sessionId: null,
        payload: {
          kind: "egress_proposal",
          host,
          method: "GET",
          path: "/api/*",
          reason: "",
          forAgentId: "agent-driver",
          widerThanDriver: true,
        },
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + 1_800_000),
        resolvedAt: null,
        verdict: null,
        decidedBy: null,
        status: "pending",
        deliveredAt: null,
      });
    waiting("ask-1", "allowed-later.example.com");
    waiting("ask-2", "declined-later.example.com");
    repo.repo.listPendingChildEgressRequests = async (childId) =>
      repo.rows.filter((r) => r.agentId === childId && r.status === "pending");
    const gate = createExtAuthzGate({
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
      waitingRuleSpeaksFor: ruleSpeaksFor,
      repo: repo.repo,
      bus: bus.bus,
      cardReach: unlinkedReach,
      attendance: withTurnKinds(attended),
      identityResolver: {
        resolve: async () => ({
          ownerSub: "user-1",
          agentId: "agent-child",
          own: { mode: "open" as const, parentAgentId: "agent-driver" },
        }),
      },
      ruleMatcher: { match: async () => null },
      providerScopes: noProviderScopes,
      holdSeconds: 30,
      spend: noSpend,
      questions: noQuestions,
      platformAllowedAuthorities: [],
    });
    const request = (host: string, path: string) =>
      gate.gateRequest({
        agentId: "agent-child",
        host,
        port: 443,
        tls: true,
        method: "GET",
        path,
      });

    expect(await request("allowed-later.example.com", "/other")).toBe("deny");
    expect(await request("never-asked.example.com", "/api/x")).toBe("deny");

    const allowed = request("allowed-later.example.com", "/api/x");
    const declined = request("declined-later.example.com", "/api/x");
    await flushMicrotasks();
    repo.resolve("ask-1", "allow");
    bus.fire("approval:ask-1", "");
    repo.resolve("ask-2", "deny");
    bus.fire("approval:ask-2", "");

    expect(await allowed).toBe("allow");
    expect(await declined).toMatchObject({
      verdict: "refuse",
      response: { status: 403, body: expect.stringContaining("declined") },
    });
    expect(repo.inserts).toBe(0);
    expect(repo.expirePendingCalls).toHaveLength(0);
  });

  // TEST_SCENARIO: a child launched with scoped egress holds a host its copied rules do not list as its own approval, so approving widens the child's rules alone, and the approval names the parent whose page shows it; whether anyone attends is the parent's, since the child has no session.
  it("holds a scoped child's unlisted host as its own, shown on the parent", async () => {
    const repo = makeFakeRepo();
    const bus = makeFakeBus();
    const attendanceAsked: string[] = [];
    const gate = createExtAuthzGate({
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
      waitingRuleSpeaksFor: ruleSpeaksFor,
      repo: repo.repo,
      bus: bus.bus,
      cardReach: unlinkedReach,
      attendance: withTurnKinds({
        hasOpenChannelTurn: async (agentId: string) => {
          attendanceAsked.push(agentId);
          return false;
        },
        hasInteractiveSession: async () => false,
      }),
      identityResolver: {
        resolve: async () => ({
          ownerSub: "user-1",
          agentId: "agent-child",
          own: { mode: "scoped" as const, parentAgentId: "agent-driver" },
        }),
      },
      ruleMatcher: noMatchRules,
      providerScopes: noProviderScopes,
      holdSeconds: 30,
      spend: noSpend,
      questions: noQuestions,
      platformAllowedAuthorities: [],
    });
    void gate.gateRequest({
      agentId: "agent-child",
      host: "new.example.com",
      port: 443,
      tls: true,
      method: "GET",
      path: "/",
    });
    await flushMicrotasks();
    expect(repo.rows).toHaveLength(1);
    expect(repo.rows[0]).toMatchObject({
      agentId: "agent-child",
      payload: { host: "new.example.com", forAgentId: "agent-driver" },
    });
    expect(attendanceAsked).toEqual(["agent-driver"]);
  });

  // TEST_SCENARIO: an Environment's request falls under its Owning Agent: the Owning Agent's rule decides it, and a host with no rule files one approval as the Owning Agent's, naming the Environment it came from, so the verdict becomes the Owning Agent's rule.
  it("decides an Environment's request by its Owning Agent's rules and files its approval as theirs", async () => {
    const repo = makeFakeRepo();
    const bus = makeFakeBus();
    const asked: string[] = [];
    const gate = createExtAuthzGate({
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
      waitingRuleSpeaksFor: ruleSpeaksFor,
      repo: repo.repo,
      bus: bus.bus,
      cardReach: unlinkedReach,
      attendance: withTurnKinds(attended),
      identityResolver: {
        resolve: async (agentId: string) =>
          agentId === "agent-env"
            ? {
                ownerSub: "user-1",
                agentId: "agent-owning",
                environment: "pr-42",
              }
            : null,
      },
      ruleMatcher: {
        match: async (agentId: string, host: string) => {
          asked.push(agentId);
          return host === "registry.example.com"
            ? {
                verdict: "allow" as const,
                rule: { host, method: "*", pathPattern: "*" },
              }
            : null;
        },
      },
      providerScopes: noProviderScopes,
      holdSeconds: 30,
      spend: noSpend,
      questions: noQuestions,
      platformAllowedAuthorities: [],
    });

    const request = (host: string) =>
      gate.gateRequest({
        agentId: "agent-env",
        host,
        port: 443,
        tls: true,
        method: "GET",
        path: "/",
      });
    expect(await request("registry.example.com")).toBe("allow");
    void request("new.example.com");
    await flushMicrotasks();

    expect(asked.every((id) => id === "agent-owning")).toBe(true);
    expect(repo.rows).toHaveLength(1);
    expect(repo.rows[0]).toMatchObject({
      agentId: "agent-owning",
      payload: {
        host: "new.example.com",
        viaAgentId: "agent-env",
        viaEnvironment: "pr-42",
      },
    });
  });

  it("denies when identity can't be resolved", async () => {
    const repo = makeFakeRepo();
    const bus = makeFakeBus();
    const gate = createExtAuthzGate({
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
      waitingRuleSpeaksFor: ruleSpeaksFor,
      repo: repo.repo,
      bus: bus.bus,
      cardReach: unlinkedReach,
      attendance: withTurnKinds(attended),
      identityResolver,
      ruleMatcher: noMatchRules,
      providerScopes: noProviderScopes,
      holdSeconds: 30,
      spend: noSpend,
      questions: noQuestions,
      platformAllowedAuthorities: [],
    });

    const verdict = await gate.gateRequest({
      agentId: "missing",
      host: "x",
      port: 443,
      tls: true,
      method: "GET",
      path: "/",
    });

    expect(verdict).toBe("deny");
    expect(repo.inserts).toBe(0);
  });

  // TEST_SCENARIO: a sub-agent's model call is refused at a spend limit. The spend check found the payer, the sub-agent's parent, and the gate asks the owner its questions for that payer; the call itself names no payer.
  it("asks a refused call's spend questions for the payer the check found", async () => {
    const asked: { agentId: string; ownerSub: string }[] = [];
    const checked: Record<string, unknown>[] = [];
    const gate = createExtAuthzGate({
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
      waitingRuleSpeaksFor: ruleSpeaksFor,
      repo: makeFakeRepo().repo,
      bus: makeFakeBus().bus,
      cardReach: unlinkedReach,
      attendance: withTurnKinds(attended),
      identityResolver,
      ruleMatcher: noMatchRules,
      providerScopes: noProviderScopes,
      holdSeconds: 30,
      spend: {
        checkCall: async (call) => {
          checked.push({ ...call });
          return {
            verdict: "refuse",
            payer: "builder",
            reason: "limit",
            response: { status: 429, headers: {}, body: "" },
            questions: [],
          };
        },
      },
      questions: {
        ask: async ({ agentId, ownerSub }) => {
          asked.push({ agentId, ownerSub });
        },
      },
      platformAllowedAuthorities: [],
    });

    const verdict = await gate.gateRequest({
      agentId: "tester",
      host: "llm.example.com",
      port: 443,
      tls: true,
      method: "POST",
      path: "/v1/messages",
      spendCall: {
        callId: "call-1",
        connectionId: "conn-1",
        providers: ["anthropic"],
        sessionId: null,
        dialect: "anthropic-messages",
      },
    });

    expect(verdict).toMatchObject({ verdict: "refuse", basis: "spend" });
    expect(checked).toEqual([
      expect.not.objectContaining({ payer: expect.anything() }),
    ]);
    expect(asked).toEqual([{ agentId: "builder", ownerSub: "user-1" }]);
  });

  // TEST_SCENARIO: the spend check cannot say who pays, because the store of parents is down. The gate does not decide the call: the check's failure is the gate's, which the gateway's check server answers with a denial.
  it("fails with the spend check when the check cannot find the payer", async () => {
    const gate = createExtAuthzGate({
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
      waitingRuleSpeaksFor: ruleSpeaksFor,
      repo: makeFakeRepo().repo,
      bus: makeFakeBus().bus,
      cardReach: unlinkedReach,
      attendance: withTurnKinds(attended),
      identityResolver,
      ruleMatcher: { match: async () => ({ verdict: "allow", rule: anyRule }) },
      providerScopes: noProviderScopes,
      holdSeconds: 30,
      spend: {
        checkCall: async () => {
          throw new Error("parents unreadable");
        },
      },
      questions: noQuestions,
      platformAllowedAuthorities: [],
    });

    await expect(
      gate.gateRequest({
        agentId: "tester",
        host: "api.x",
        port: 443,
        tls: true,
        method: "POST",
        path: "/v1/messages",
        spendCall: {
          callId: "call-1",
          connectionId: "conn-1",
          providers: ["anthropic"],
          sessionId: null,
          dialect: "anthropic-messages",
        },
      }),
    ).rejects.toThrow("parents unreadable");
  });

  it("inserts a pending row, publishes the synth frame, and waits for verdict via bus", async () => {
    const repo = makeFakeRepo();
    const bus = makeFakeBus();
    const gate = createExtAuthzGate({
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
      waitingRuleSpeaksFor: ruleSpeaksFor,
      repo: repo.repo,
      bus: bus.bus,
      cardReach: unlinkedReach,
      attendance: withTurnKinds(attended),
      identityResolver,
      ruleMatcher: noMatchRules,
      providerScopes: noProviderScopes,
      holdSeconds: 30,
      spend: noSpend,
      questions: noQuestions,
      platformAllowedAuthorities: [],
    });

    const inflight = gate.gateRequest({
      agentId: "inst-1",
      host: "h",
      port: 443,
      tls: true,
      method: "GET",
      path: "/p",
    });
    await flushMicrotasks();

    expect(repo.inserts).toBe(1);
    expect(bus.publishes).toHaveLength(1);
    expect(bus.publishes[0].channel).toBe("inject:agent-1");

    const id = repo.rows[0].id;
    repo.resolve(id, "allow");
    bus.fire(`approval:${id}`, "");

    expect(await inflight).toBe("allow");
  });

  it("hold-timeout denies the held call and marks the row expired", async () => {
    const repo = makeFakeRepo();
    const bus = makeFakeBus();
    const gate = createExtAuthzGate({
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
      waitingRuleSpeaksFor: ruleSpeaksFor,
      repo: repo.repo,
      bus: bus.bus,
      cardReach: unlinkedReach,
      attendance: withTurnKinds(attended),
      identityResolver,
      ruleMatcher: noMatchRules,
      providerScopes: noProviderScopes,
      holdSeconds: 30,
      spend: noSpend,
      questions: noQuestions,
      platformAllowedAuthorities: [],
    });

    const inflight = gate.gateRequest({
      agentId: "inst-1",
      host: "h",
      port: 443,
      tls: true,
      method: "GET",
      path: "/p",
    });
    await flushMicrotasks();

    await vi.advanceTimersByTimeAsync(30_000);

    expect(await inflight).toBe("deny");
    expect(repo.expirePendingCalls).toEqual([repo.rows[0].id]);
  });

  it("announces the expiry only when the hold timeout itself expired the row", async () => {
    const resolutions: ApprovalResolved[] = [];
    const sub = events$()
      .pipe(ofType<ApprovalResolved>(EventType.ApprovalResolved))
      .subscribe((e) => resolutions.push(e));

    for (const decidedMeanwhile of [false, true]) {
      const repo = makeFakeRepo();
      if (decidedMeanwhile) repo.repo.expirePending = async () => false;
      const gate = createExtAuthzGate({
        toolAccess: noToolAccessLimit,
        toolCallLabels: noToolCallLabels,
        waitingRuleSpeaksFor: ruleSpeaksFor,
        repo: repo.repo,
        bus: makeFakeBus().bus,
        cardReach: unlinkedReach,
        attendance: withTurnKinds(attended),
        identityResolver,
        ruleMatcher: noMatchRules,
        providerScopes: noProviderScopes,
        holdSeconds: 30,
        spend: noSpend,
        questions: noQuestions,
        platformAllowedAuthorities: [],
      });
      const inflight = gate.gateRequest({
        agentId: "inst-1",
        host: "h",
        port: 443,
        tls: true,
        method: "GET",
        path: "/p",
      });
      await flushMicrotasks();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await inflight).toBe("deny");
    }
    sub.unsubscribe();

    expect(resolutions.map((e) => e.resolution)).toEqual(["expired"]);
  });

  it("dedupes retries against an existing pending row of the same shape (#4)", async () => {
    const repo = makeFakeRepo();
    const bus = makeFakeBus();
    const gate = createExtAuthzGate({
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
      waitingRuleSpeaksFor: ruleSpeaksFor,
      repo: repo.repo,
      bus: bus.bus,
      cardReach: unlinkedReach,
      attendance: withTurnKinds(attended),
      identityResolver,
      ruleMatcher: noMatchRules,
      providerScopes: noProviderScopes,
      holdSeconds: 30,
      spend: noSpend,
      questions: noQuestions,
      platformAllowedAuthorities: [],
    });

    const first = gate.gateRequest({
      agentId: "inst-1",
      host: "h",
      port: 443,
      tls: true,
      method: "GET",
      path: "/p",
    });
    await flushMicrotasks();
    expect(repo.inserts).toBe(1);
    expect(bus.publishes).toHaveLength(1);
    const id = repo.rows[0].id;

    const retry = gate.gateRequest({
      agentId: "inst-1",
      host: "h",
      port: 443,
      tls: true,
      method: "GET",
      path: "/p",
    });
    await flushMicrotasks();

    expect(repo.inserts).toBe(1);
    expect(bus.publishes).toHaveLength(2);
    expect(bus.publishes[1].payload).toBe(bus.publishes[0].payload);

    repo.resolve(id, "allow");
    bus.fire(`approval:${id}`, "");
    expect(await first).toBe("allow");
    expect(await retry).toBe("allow");
  });

  // TEST_SCENARIO: two identical requests wait on one network approval, and the owner allows one. The answer releases the request that used it up, and the other is refused with a body that says why, so one press sends one request and no more.
  it("sends only the request that an allow once released", async () => {
    const repo = makeFakeRepo();
    const bus = makeFakeBus();
    const gate = createExtAuthzGate({
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
      waitingRuleSpeaksFor: ruleSpeaksFor,
      repo: repo.repo,
      bus: bus.bus,
      cardReach: unlinkedReach,
      attendance: withTurnKinds(attended),
      identityResolver,
      ruleMatcher: noMatchRules,
      providerScopes: noProviderScopes,
      holdSeconds: 30,
      spend: noSpend,
      questions: noQuestions,
      platformAllowedAuthorities: [],
    });
    const request = {
      agentId: "inst-1",
      host: "h",
      port: 443,
      tls: true,
      method: "GET",
      path: "/p",
    };

    const first = gate.gateRequest(request);
    await flushMicrotasks();
    const second = gate.gateRequest(request);
    await flushMicrotasks();
    expect(repo.inserts).toBe(1);

    const id = repo.rows[0].id;
    repo.resolve(id, "allow_once");
    bus.fire(`approval:${id}`, "");

    const decisions = await Promise.all([first, second]);
    expect(decisions.filter((decision) => decision === "allow")).toHaveLength(
      1,
    );
    const refused = decisions.find((decision) => decision !== "allow");
    expect(refused).toMatchObject({
      verdict: "refuse",
      basis: "allow-once-taken",
      response: { status: 403 },
    });
    const body = typeof refused === "object" ? refused.response.body : "";
    expect(body).toContain("the owner allowed one request to h");
    expect(body).toContain("another request was already made with that answer");
  });

  // TEST_SCENARIO: two identical requests with a query wait on one allow once, and the audit lines of a request that is sent, one refused for losing the answer and one refused for an answer that cannot be spent keep the path and the parameter names, never a value.
  it.each(["taken", "unreadable"])(
    "logs the requests of an allow once without their query values (%s)",
    async (outcome) => {
      const log = vi.spyOn(securityLogModule, "securityLog");
      const repo = makeFakeRepo();
      const bus = makeFakeBus();
      const gate = createExtAuthzGate({
        toolAccess: noToolAccessLimit,
        toolCallLabels: noToolCallLabels,
        waitingRuleSpeaksFor: ruleSpeaksFor,
        repo: repo.repo,
        bus: bus.bus,
        cardReach: unlinkedReach,
        attendance: withTurnKinds(attended),
        identityResolver,
        ruleMatcher: noMatchRules,
        providerScopes: noProviderScopes,
        holdSeconds: 30,
        spend: noSpend,
        questions: noQuestions,
        platformAllowedAuthorities: [],
      });
      const request = {
        agentId: "inst-1",
        host: "h",
        port: 443,
        tls: true,
        method: "GET",
        path: "/p?sig=s3cr3t",
      };
      const first = gate.gateRequest(request);
      await flushMicrotasks();
      const second = gate.gateRequest(request);
      await flushMicrotasks();
      if (outcome === "unreadable")
        repo.repo.consumeAllowOnce = async () => {
          throw new Error("write failed");
        };
      const id = repo.rows[0].id;
      repo.resolve(id, "allow_once");
      bus.fire(`approval:${id}`, "");
      await Promise.all([first, second]);

      expect(JSON.stringify(log.mock.calls)).not.toContain("s3cr3t");
      const decided = log.mock.calls
        .filter(([, event, fields]) => {
          const f = fields as { correlationId?: string };
          return event === "egress.decision" && f.correlationId === id;
        })
        .map(([, , fields]) => fields.detail);
      expect(decided).toHaveLength(2);
      for (const detail of decided)
        expect(detail).toMatchObject({ path: "/p", queryParameters: ["sig"] });
      log.mockRestore();
    },
  );

  it("raises the prompt of a hold opened before the current session attached (#4327)", async () => {
    const repo = makeFakeRepo();
    const bus = makeFakeBus();
    repo.setInitial({
      id: "held-earlier",
      type: "ext_authz",
      agentId: "agent-1",
      ownerSub: "user-1",
      sessionId: null,
      payload: { kind: "ext_authz", host: "h", method: "GET", path: "/p" },
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 1_800_000),
      resolvedAt: null,
      verdict: null,
      decidedBy: null,
      status: "pending",
      deliveredAt: null,
    });
    const gate = createExtAuthzGate({
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
      waitingRuleSpeaksFor: ruleSpeaksFor,
      repo: repo.repo,
      bus: bus.bus,
      cardReach: unlinkedReach,
      attendance: withTurnKinds(attended),
      identityResolver,
      ruleMatcher: noMatchRules,
      providerScopes: noProviderScopes,
      holdSeconds: 1800,
      spend: noSpend,
      questions: noQuestions,
      platformAllowedAuthorities: [],
    });

    const inflight = gate.gateRequest({
      agentId: "inst-1",
      host: "h",
      port: 443,
      tls: true,
      method: "GET",
      path: "/p",
    });
    await flushMicrotasks();

    expect(repo.inserts).toBe(0);
    expect(bus.publishes).toHaveLength(1);
    expect(bus.publishes[0].channel).toBe("inject:agent-1");
    expect(JSON.parse(bus.publishes[0].payload)).toMatchObject({
      id: "held-earlier",
      method: "session/request_permission",
      params: { toolCall: { rawInput: { approvalId: "held-earlier" } } },
    });

    repo.resolve("held-earlier", "allow");
    bus.fire("approval:held-earlier", "");
    expect(await inflight).toBe("allow");
  });

  it("allows a platform-provided host without consulting rules or holding", async () => {
    const repo = makeFakeRepo();
    const bus = makeFakeBus();
    const ruleMatch = vi.fn(async () => null);
    const gate = createExtAuthzGate({
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
      waitingRuleSpeaksFor: ruleSpeaksFor,
      repo: repo.repo,
      bus: bus.bus,
      cardReach: unlinkedReach,
      attendance: withTurnKinds(attended),
      identityResolver,
      ruleMatcher: { match: ruleMatch },
      providerScopes: noProviderScopes,
      holdSeconds: 30,
      spend: noSpend,
      questions: noQuestions,
      platformAllowedAuthorities: [
        "platform-seaweedfs.platform.svc.cluster.local:8333",
      ],
    });

    const verdict = await gate.gateRequest({
      agentId: "inst-1",
      host: "platform-seaweedfs.platform.svc.cluster.local",
      port: 8333,
      tls: false,
      method: "PUT",
      path: "/platform-artifacts/exp/agent/u/c.bin",
    });

    expect(verdict).toBe("allow");
    expect(ruleMatch).not.toHaveBeenCalled();
    expect(repo.inserts).toBe(0);
    expect(bus.publishes).toHaveLength(0);
  });

  it("still fails closed on unresolved identity even for a platform host", async () => {
    const repo = makeFakeRepo();
    const bus = makeFakeBus();
    const gate = createExtAuthzGate({
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
      waitingRuleSpeaksFor: ruleSpeaksFor,
      repo: repo.repo,
      bus: bus.bus,
      cardReach: unlinkedReach,
      attendance: withTurnKinds(attended),
      identityResolver,
      ruleMatcher: noMatchRules,
      providerScopes: noProviderScopes,
      holdSeconds: 30,
      spend: noSpend,
      questions: noQuestions,
      platformAllowedAuthorities: ["store.internal:443"],
    });

    const verdict = await gate.gateRequest({
      agentId: "missing",
      host: "store.internal",
      port: 443,
      tls: true,
      method: "PUT",
      path: "/b/k",
    });

    expect(verdict).toBe("deny");
  });

  // TEST_SCENARIO: an agent allowed `contents/qa/*` must not read the rest of the repository through a dot segment GitHub resolves, so such a path is denied before the rules are read and never held; dots elsewhere still reach the rules.
  it("denies a path with a dot segment without reading rules or holding", async () => {
    const repo = makeFakeRepo();
    const bus = makeFakeBus();
    const ruleMatch = vi.fn(async () => ({
      verdict: "allow" as const,
      rule: anyRule,
    }));
    const gate = createExtAuthzGate({
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
      waitingRuleSpeaksFor: ruleSpeaksFor,
      repo: repo.repo,
      bus: bus.bus,
      cardReach: unlinkedReach,
      attendance: withTurnKinds(attended),
      identityResolver,
      ruleMatcher: { match: ruleMatch },
      providerScopes: noProviderScopes,
      holdSeconds: 30,
      spend: noSpend,
      questions: noQuestions,
      platformAllowedAuthorities: [],
    });
    const gateContents = (rest: string) =>
      gate.gateRequest({
        agentId: "inst-1",
        host: "api.github.com",
        port: 443,
        tls: true,
        method: "GET",
        path: `/repos/dam-agents/dam/contents/qa${rest}`,
      });

    for (const rest of [
      "/../packages/x",
      "/%2e%2e/x",
      "/%2E%2E/x",
      "/..;x/packages",
      "/./x",
      "/..",
    ]) {
      expect(await gateContents(rest), rest).toBe("deny");
    }
    expect(ruleMatch).not.toHaveBeenCalled();
    expect(repo.inserts).toBe(0);

    for (const rest of [
      "/qi-profile-dam/SKILL.md?ref=0123abc",
      "/.github/..x",
      "?ref=../main",
    ]) {
      expect(await gateContents(rest), rest).toBe("allow");
    }
  });

  // TEST_SCENARIO: the agent writes the Host header, and DNS and GitHub ignore its letter case, so `API.GitHub.com` must meet the rules for api.github.com rather than slip past them to a wildcard allow.
  it("asks the rules with the host in lower case", async () => {
    const repo = makeFakeRepo();
    const ruleMatch = vi.fn(async () => ({
      verdict: "deny" as const,
      rule: anyRule,
    }));
    const gate = createExtAuthzGate({
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
      waitingRuleSpeaksFor: ruleSpeaksFor,
      repo: repo.repo,
      bus: makeFakeBus().bus,
      cardReach: unlinkedReach,
      attendance: withTurnKinds(attended),
      identityResolver,
      ruleMatcher: { match: ruleMatch },
      providerScopes: noProviderScopes,
      holdSeconds: 30,
      spend: noSpend,
      questions: noQuestions,
      platformAllowedAuthorities: [],
    });

    const verdict = await gate.gateRequest({
      agentId: "inst-1",
      host: "API.GitHub.com",
      port: 443,
      tls: true,
      method: "GET",
      path: "/repos/dam-agents/dam/contents/",
    });

    expect(verdict).toMatchObject({ verdict: "refuse", basis: "rule" });
    expect(ruleMatch).toHaveBeenCalledWith(
      "agent-1",
      "api.github.com",
      443,
      true,
      "GET",
      "/repos/dam-agents/dam/contents/",
    );
  });

  // TEST_SCENARIO: the object store is allowed on its own port only; the same host on another port must reach the rules like any other request.
  it("allows the platform host only on its own port, and asks the rules with port and scheme", async () => {
    const repo = makeFakeRepo();
    const bus = makeFakeBus();
    const ruleMatch = vi.fn(async () => ({
      verdict: "deny" as const,
      rule: anyRule,
    }));
    const gate = createExtAuthzGate({
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
      waitingRuleSpeaksFor: ruleSpeaksFor,
      repo: repo.repo,
      bus: bus.bus,
      cardReach: unlinkedReach,
      attendance: withTurnKinds(attended),
      identityResolver,
      ruleMatcher: { match: ruleMatch },
      providerScopes: noProviderScopes,
      holdSeconds: 30,
      spend: noSpend,
      questions: noQuestions,
      platformAllowedAuthorities: ["store.internal:8333"],
    });

    const verdict = await gate.gateRequest({
      agentId: "inst-1",
      host: "store.internal",
      port: 9000,
      tls: false,
      method: "PUT",
      path: "/b/k",
    });

    expect(verdict).toMatchObject({ verdict: "refuse", basis: "rule" });
    expect(ruleMatch).toHaveBeenCalledWith(
      "agent-1",
      "store.internal",
      9000,
      false,
      "PUT",
      "/b/k",
    );
  });

  // TEST_SCENARIO: approving a held request writes a rule from its payload, so a hold on a non-default port must carry that port or the approved rule would never match it.
  it("records a non-default port on the held request, and leaves a default port out", async () => {
    const repo = makeFakeRepo();
    const bus = makeFakeBus();
    const gate = createExtAuthzGate({
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
      waitingRuleSpeaksFor: ruleSpeaksFor,
      repo: repo.repo,
      bus: bus.bus,
      cardReach: unlinkedReach,
      attendance: withTurnKinds(attended),
      identityResolver,
      ruleMatcher: noMatchRules,
      providerScopes: noProviderScopes,
      holdSeconds: 30,
      spend: noSpend,
      questions: noQuestions,
      platformAllowedAuthorities: [],
    });

    void gate.gateRequest({
      agentId: "inst-1",
      host: "api.x",
      port: 8080,
      tls: true,
      method: "GET",
      path: "/",
    });
    void gate.gateRequest({
      agentId: "inst-1",
      host: "api.x",
      port: 443,
      tls: true,
      method: "GET",
      path: "/",
    });
    await flushMicrotasks();

    expect(repo.rows.map((r) => r.payload)).toEqual([
      expect.objectContaining({ host: "api.x", port: 8080 }),
      expect.not.objectContaining({ port: expect.anything() }),
    ]);
  });

  describe("model provider hosts", () => {
    const providerHost = {
      agentId: "inst-1",
      host: "api.anthropic.com",
      port: 443,
      tls: true,
      method: "POST",
      path: "/v1/messages",
    };
    const gateWith = (
      ruleMatch: Parameters<
        typeof createExtAuthzGate
      >[0]["ruleMatcher"]["match"],
      covers: Parameters<
        typeof createExtAuthzGate
      >[0]["providerScopes"]["covers"],
      repo = makeFakeRepo(),
    ) =>
      createExtAuthzGate({
        toolAccess: noToolAccessLimit,
        toolCallLabels: noToolCallLabels,
        waitingRuleSpeaksFor: ruleSpeaksFor,
        repo: repo.repo,
        bus: makeFakeBus().bus,
        cardReach: unlinkedReach,
        attendance: withTurnKinds(attended),
        identityResolver,
        ruleMatcher: { match: ruleMatch },
        providerScopes: { covers },
        holdSeconds: 30,
        spend: noSpend,
        questions: noQuestions,
        platformAllowedAuthorities: [],
      });

    // TEST_SCENARIO: a user denies api.anthropic.com while the agent runs on LiteLLM, then switches the agent to the Claude subscription Connection; every model call then hit the deny rule and the session ended on a bare 403. The attached provider's host must pass over the rule.
    it("allows a provider Connection's host over a deny rule, and asks the scopes as the calling agent", async () => {
      const covers = vi.fn(async () => true);
      const gate = gateWith(
        async () => ({
          verdict: "deny",
          rule: { host: "api.anthropic.com", method: "*", pathPattern: "*" },
        }),
        covers,
      );

      expect(await gate.gateRequest(providerHost)).toBe("allow");
      expect(covers).toHaveBeenCalledWith("inst-1", {
        host: "api.anthropic.com",
        port: 443,
        tls: true,
        path: "/v1/messages",
      });
    });

    // TEST_SCENARIO: a user rule on the provider host keeps the connection sync from writing its allow row, so with no rule matching the request the provider host must still pass without a hold.
    it("allows a provider Connection's host that no rule matches, without holding", async () => {
      const repo = makeFakeRepo();
      const gate = gateWith(
        async () => null,
        async () => true,
        repo,
      );

      expect(await gate.gateRequest(providerHost)).toBe("allow");
      expect(repo.inserts).toBe(0);
    });

    it("never reads the provider scopes when a rule allows", async () => {
      const covers = vi.fn(async () => true);
      const gate = gateWith(
        async () => ({ verdict: "allow", rule: anyRule }),
        covers,
      );

      expect(await gate.gateRequest(providerHost)).toBe("allow");
      expect(covers).not.toHaveBeenCalled();
    });

    // TEST_SCENARIO: a request the rules deny used to get a 403 with no body, which the harness shows with no cause; the refusal must name the rule and say the egress gateway refused it, not the upstream.
    it("refuses a host a rule denies with a body that names the rule", async () => {
      const gate = gateWith(
        async () => ({
          verdict: "deny",
          rule: {
            host: "*.anthropic.com",
            port: 8443,
            method: "POST",
            pathPattern: "/v1/*",
          },
        }),
        async () => false,
      );

      const decision = await gate.gateRequest(providerHost);

      expect(decision).toMatchObject({
        verdict: "refuse",
        basis: "rule",
        response: {
          status: 403,
          headers: { "x-platform-refusal": "egress" },
        },
      });
      const body = typeof decision === "object" ? decision.response.body : "";
      expect(body).toContain(
        'Blocked by network rule "deny *.anthropic.com:8443, method POST, path /v1/*"',
      );
      expect(body).toContain("api.anthropic.com");
    });
  });

  describe("unattended channel turns", () => {
    const unattended = {
      hasOpenChannelTurn: async () => true,
      hasInteractiveSession: async () => false,
    };

    it("denies at once instead of holding, and records the row for the inbox", async () => {
      const repo = makeFakeRepo();
      const bus = makeFakeBus();
      const gate = createExtAuthzGate({
        toolAccess: noToolAccessLimit,
        toolCallLabels: noToolCallLabels,
        waitingRuleSpeaksFor: ruleSpeaksFor,
        repo: repo.repo,
        bus: bus.bus,
        cardReach: unlinkedReach,
        attendance: withTurnKinds(unattended),
        identityResolver,
        ruleMatcher: noMatchRules,
        providerScopes: noProviderScopes,
        holdSeconds: 1800,
        spend: noSpend,
        questions: noQuestions,
        platformAllowedAuthorities: [],
      });

      const verdict = await gate.gateRequest({
        agentId: "inst-1",
        host: "h",
        port: 443,
        tls: true,
        method: "GET",
        path: "/p",
      });

      expect(verdict).toBe("deny");
      expect(repo.inserts).toBe(1);
      expect(repo.rows[0].status).toBe("pending");
      expect(repo.expirePendingCalls).toHaveLength(0);
    });

    it("publishes no in-session prompt — nothing is attached to consume it", async () => {
      const repo = makeFakeRepo();
      const bus = makeFakeBus();
      const gate = createExtAuthzGate({
        toolAccess: noToolAccessLimit,
        toolCallLabels: noToolCallLabels,
        waitingRuleSpeaksFor: ruleSpeaksFor,
        repo: repo.repo,
        bus: bus.bus,
        cardReach: unlinkedReach,
        attendance: withTurnKinds(unattended),
        identityResolver,
        ruleMatcher: noMatchRules,
        providerScopes: noProviderScopes,
        holdSeconds: 1800,
        spend: noSpend,
        questions: noQuestions,
        platformAllowedAuthorities: [],
      });

      await gate.gateRequest({
        agentId: "inst-1",
        host: "h",
        port: 443,
        tls: true,
        method: "GET",
        path: "/p",
      });

      expect(bus.publishes).toHaveLength(0);
    });

    it("reuses one row across retries so the inbox gets a single entry", async () => {
      const repo = makeFakeRepo();
      const bus = makeFakeBus();
      const gate = createExtAuthzGate({
        toolAccess: noToolAccessLimit,
        toolCallLabels: noToolCallLabels,
        waitingRuleSpeaksFor: ruleSpeaksFor,
        repo: repo.repo,
        bus: bus.bus,
        cardReach: unlinkedReach,
        attendance: withTurnKinds(unattended),
        identityResolver,
        ruleMatcher: noMatchRules,
        providerScopes: noProviderScopes,
        holdSeconds: 1800,
        spend: noSpend,
        questions: noQuestions,
        platformAllowedAuthorities: [],
      });

      const request = {
        agentId: "inst-1",
        host: "h",
        port: 443,
        tls: true,
        method: "GET",
        path: "/p",
      };
      expect(await gate.gateRequest(request)).toBe("deny");
      expect(await gate.gateRequest(request)).toBe("deny");
      expect(await gate.gateRequest(request)).toBe("deny");

      expect(repo.inserts).toBe(1);
    });

    it("holds as usual when an interactive session is attached alongside", async () => {
      const repo = makeFakeRepo();
      const bus = makeFakeBus();
      const gate = createExtAuthzGate({
        toolAccess: noToolAccessLimit,
        toolCallLabels: noToolCallLabels,
        waitingRuleSpeaksFor: ruleSpeaksFor,
        repo: repo.repo,
        bus: bus.bus,
        cardReach: unlinkedReach,
        attendance: withTurnKinds({
          hasOpenChannelTurn: async () => true,
          hasInteractiveSession: async () => true,
        }),
        identityResolver,
        ruleMatcher: noMatchRules,
        providerScopes: noProviderScopes,
        holdSeconds: 30,
        spend: noSpend,
        questions: noQuestions,
        platformAllowedAuthorities: [],
      });

      const inflight = gate.gateRequest({
        agentId: "inst-1",
        host: "h",
        port: 443,
        tls: true,
        method: "GET",
        path: "/p",
      });
      await flushMicrotasks();

      expect(bus.publishes).toHaveLength(1);

      const id = repo.rows[0].id;
      repo.resolve(id, "allow");
      bus.fire(`approval:${id}`, "");

      expect(await inflight).toBe("allow");
    });

    it("never reaches the attendance check when a rule already decides", async () => {
      const repo = makeFakeRepo();
      const bus = makeFakeBus();
      const hasOpenChannelTurn = vi.fn(async () => true);
      const gate = createExtAuthzGate({
        toolAccess: noToolAccessLimit,
        toolCallLabels: noToolCallLabels,
        waitingRuleSpeaksFor: ruleSpeaksFor,
        repo: repo.repo,
        bus: bus.bus,
        cardReach: unlinkedReach,
        attendance: withTurnKinds({
          hasOpenChannelTurn,
          hasInteractiveSession: async () => false,
        }),
        identityResolver,
        ruleMatcher: {
          match: async () => ({ verdict: "allow", rule: anyRule }),
        },
        providerScopes: noProviderScopes,
        holdSeconds: 1800,
        spend: noSpend,
        questions: noQuestions,
        platformAllowedAuthorities: [],
      });

      expect(
        await gate.gateRequest({
          agentId: "inst-1",
          host: "allowed.example",
          port: 443,
          tls: true,
          method: "GET",
          path: "/",
        }),
      ).toBe("allow");
      expect(hasOpenChannelTurn).not.toHaveBeenCalled();
    });
  });
});
