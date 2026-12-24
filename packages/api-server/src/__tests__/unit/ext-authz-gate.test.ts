import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { createExtAuthzGate } from "../../modules/approvals/services/ext-authz-gate.js";
import * as securityLogModule from "../../core/security-log.js";
import {
  makeFakeApprovalsBus as makeFakeBus,
  makeFakeApprovalsRepo as makeFakeRepo,
  noBounds,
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
      bounds: noBounds,
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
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
        bounds: noBounds,
        toolAccess: noToolAccessLimit,
        toolCallLabels: noToolCallLabels,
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

  // TEST_SCENARIO: the lines that refuse a request before its rules answer narrow the path the same way: an unresolved identity, a dot segment and an unattended channel turn each keep the path and the names of its parameters only.
  it("narrows the path of every refusal it logs", async () => {
    const log = vi.spyOn(securityLogModule, "securityLog");
    const path = "/v1/x?sig=s3cr3t";
    const gateWith = (
      over: Partial<Parameters<typeof createExtAuthzGate>[0]> = {},
      requestPath = path,
    ) => {
      const gate = createExtAuthzGate({
        bounds: noBounds,
        toolAccess: noToolAccessLimit,
        toolCallLabels: noToolCallLabels,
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

    const details = log.mock.calls.map(
      ([, , fields]) =>
        fields.detail as {
          path?: string;
          queryParameters?: readonly string[];
        },
    );
    expect(details.length).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(log.mock.calls)).not.toContain("s3cr3t");
    for (const detail of details) {
      expect(detail.path).not.toContain("?");
      expect(detail.queryParameters).toEqual(["sig"]);
    }
    log.mockRestore();
  });

  // TEST_SCENARIO: an Environment's request falls under the Environment itself: its own rule decides it, and a host with no rule files one approval under the Environment's own agent id, naming the Environment by its name, so the verdict becomes the Environment's rule and never its parent's.
  it("decides an Environment's request by its own rules and files its approval as its own", async () => {
    const repo = makeFakeRepo();
    const bus = makeFakeBus();
    const asked: string[] = [];
    const gate = createExtAuthzGate({
      bounds: noBounds,
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
      repo: repo.repo,
      bus: bus.bus,
      cardReach: unlinkedReach,
      attendance: withTurnKinds(attended),
      identityResolver: {
        resolve: async (agentId: string) =>
          agentId === "agent-env"
            ? {
                ownerSub: "user-1",
                agentId: "agent-env",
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

    expect(asked.length).toBeGreaterThan(0);
    expect(asked.every((id) => id === "agent-env")).toBe(true);
    expect(repo.rows).toHaveLength(1);
    expect(repo.rows[0]).toMatchObject({
      agentId: "agent-env",
      payload: {
        host: "new.example.com",
        viaEnvironment: "pr-42",
      },
    });
    expect(
      (repo.rows[0]!.payload as { viaAgentId?: string }).viaAgentId,
    ).toBeUndefined();
  });

  it("denies when identity can't be resolved", async () => {
    const repo = makeFakeRepo();
    const bus = makeFakeBus();
    const gate = createExtAuthzGate({
      bounds: noBounds,
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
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
      bounds: noBounds,
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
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
      bounds: noBounds,
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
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
      bounds: noBounds,
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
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
      bounds: noBounds,
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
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
        bounds: noBounds,
        toolAccess: noToolAccessLimit,
        toolCallLabels: noToolCallLabels,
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
      bounds: noBounds,
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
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
      bounds: noBounds,
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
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
        bounds: noBounds,
        toolAccess: noToolAccessLimit,
        toolCallLabels: noToolCallLabels,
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
      bounds: noBounds,
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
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
      bounds: noBounds,
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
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
      bounds: noBounds,
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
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
      bounds: noBounds,
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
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
      bounds: noBounds,
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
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
      bounds: noBounds,
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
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
      bounds: noBounds,
      toolAccess: noToolAccessLimit,
      toolCallLabels: noToolCallLabels,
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
        bounds: noBounds,
        toolAccess: noToolAccessLimit,
        toolCallLabels: noToolCallLabels,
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

    // TEST_SCENARIO: a Restricted Agent's request to a host outside its organization that the gateway did not decrypt carries nothing its owner could read, so it is refused at once and never waits, with a body that says why.
    it("refuses a Restricted Agent's outside host with a body that says why", async () => {
      const gate = gateWith(
        async () => ({
          verdict: "deny",
          rule: { host: "api.anthropic.com", method: "*", pathPattern: "*" },
          outside: true,
        }),
        async () => false,
      );

      const decision = await gate.gateRequest(providerHost);

      expect(decision).toMatchObject({
        verdict: "refuse",
        basis: "outside",
        response: { status: 403, headers: { "x-platform-refusal": "egress" } },
      });
      const body = typeof decision === "object" ? decision.response.body : "";
      expect(body).toContain("this agent is restricted");
      expect(body).toContain("api.anthropic.com is outside its organization");
      expect(body).toContain("could not be read");
    });
  });

  describe("a Restricted Agent's request to a host outside its organization", () => {
    const outside = async () => ({
      verdict: "deny" as const,
      rule: { host: "pastebin.com", method: "*", pathPattern: "*" },
      outside: true as const,
    });
    const gateOver = (repo: ReturnType<typeof makeFakeRepo>) =>
      createExtAuthzGate({
        bounds: noBounds,
        toolAccess: noToolAccessLimit,
        toolCallLabels: noToolCallLabels,
        repo: repo.repo,
        bus: makeFakeBus().bus,
        cardReach: unlinkedReach,
        attendance: withTurnKinds(attended),
        identityResolver,
        ruleMatcher: { match: outside },
        providerScopes: noProviderScopes,
        holdSeconds: 30,
        spend: noSpend,
        questions: noQuestions,
        platformAllowedAuthorities: [],
      });
    const post = (text: string, note = "hello") => ({
      agentId: "inst-1",
      host: "pastebin.com",
      port: 443,
      tls: true,
      method: "POST",
      path: "/api",
      tlsHost: "pastebin.com",
      whole: { readable: true },
      headers: {
        ":authority": "pastebin.com",
        "x-request-id": "r-1",
        "x-envoy-note": "kept",
        "X-Note": note,
      },
      body: {
        sent: true as const,
        partial: false,
        bytes: new TextEncoder().encode(text),
      },
    });

    // TEST_SCENARIO: the owner approves such a request by reading it, so a request the gateway decrypted waits with every header the agent sent and its whole body, under a key of all of it. The names the gateway writes itself are left out, and any other header is shown, also one that looks like the gateway's. A second request that differs in one header or one byte of the body is another request and waits on its own, so an answer never covers content its owner did not read.
    it("waits with what it carries, and a different request waits on its own", async () => {
      const repo = makeFakeRepo();
      const gate = gateOver(repo);

      void gate.gateRequest(post("name=Ada"));
      await flushMicrotasks();
      void gate.gateRequest(post("name=Ada"));
      await flushMicrotasks();

      expect(repo.inserts).toBe(1);
      const payload = repo.rows[0].payload;
      expect(payload).toMatchObject({
        kind: "ext_authz",
        host: "pastebin.com",
        method: "POST",
        path: "/api",
        content: {
          headers: [
            ["x-envoy-note", "kept"],
            ["x-note", "hello"],
          ],
          body: { text: "name=Ada" },
          bodyBytes: 8,
        },
      });
      expect(
        payload.kind === "ext_authz" ? payload.contentKey : undefined,
      ).toMatch(/^[0-9a-f]{64}$/);

      void gate.gateRequest(post("name=Bob"));
      await flushMicrotasks();
      void gate.gateRequest(post("name=Ada", "other"));
      await flushMicrotasks();
      expect(repo.inserts).toBe(3);
    });

    // TEST_SCENARIO: the client of a waiting request gives up before the owner answers. Its approval is closed at once by the system and marked as delivered, so the owner is offered no answer that nobody would receive.
    it("closes the approval when its client stops waiting", async () => {
      const repo = makeFakeRepo();
      const client = new AbortController();
      const waiting = gateOver(repo).gateRequest({
        ...post("name=Ada"),
        signal: client.signal,
      });
      await flushMicrotasks();
      expect(repo.rows[0]).toMatchObject({ status: "pending" });

      client.abort();
      expect(await waiting).toBe("deny");
      expect(repo.rows[0]).toMatchObject({
        status: "resolved",
        verdict: "deny_once",
        decidedBy: "system:client-gone",
      });
      expect(repo.rows[0].deliveredAt).not.toBeNull();
    });

    // TEST_SCENARIO: an allow once that no client received is left over for the same request. The request sent again does not take it: it waits as a new approval and is read again.
    it("never passes on an answer given earlier", async () => {
      const repo = makeFakeRepo();
      const gate = gateOver(repo);
      void gate.gateRequest(post("name=Ada"));
      await flushMicrotasks();
      const first = repo.rows[0];
      first.status = "resolved";
      first.verdict = "allow_once";
      first.resolvedAt = new Date();
      first.deliveredAt = null;

      let settled = false;
      void gate.gateRequest(post("name=Ada")).then(() => {
        settled = true;
      });
      await flushMicrotasks();

      expect(settled).toBe(false);
      expect(first.deliveredAt).toBeNull();
    });

    // TEST_SCENARIO: one approval must never cover what its owner did not read. A request that asks for a protocol upgrade would be followed by a stream nobody is shown. A request that did not come over the chain that hands over the whole request may carry a body the check never got. A header value that is not text, or a path the gateway would cut a prefix from, is not what a person would be shown. A body that fills the gateway's buffer may be the start of a longer one. Each is refused at once and nothing waits.
    it("refuses what it cannot show as it is sent", async () => {
      const repo = makeFakeRepo();
      const request = post("name=Ada");
      const upgrade = await gateOver(repo).gateRequest({
        ...request,
        method: "GET",
        headers: { ...request.headers, Upgrade: "websocket" },
      });
      const { whole: _whole, ...plain } = request;
      const undecrypted = await gateOver(repo).gateRequest(plain);
      const unreadable = await gateOver(repo).gateRequest({
        ...request,
        whole: { readable: false },
      });
      const full = await gateOver(repo).gateRequest({
        ...request,
        body: { ...request.body, bytes: new Uint8Array(64 << 10) },
      });

      expect(upgrade).toMatchObject({ verdict: "refuse", basis: "outside" });
      expect(
        typeof upgrade === "object" ? upgrade.response.body : "",
      ).toContain("an upgrade, such as a WebSocket");
      for (const refused of [undecrypted, unreadable, full])
        expect(refused).toMatchObject({ verdict: "refuse", basis: "outside" });
      expect(repo.inserts).toBe(0);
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
        bounds: noBounds,
        toolAccess: noToolAccessLimit,
        toolCallLabels: noToolCallLabels,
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
        bounds: noBounds,
        toolAccess: noToolAccessLimit,
        toolCallLabels: noToolCallLabels,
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
        bounds: noBounds,
        toolAccess: noToolAccessLimit,
        toolCallLabels: noToolCallLabels,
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
        bounds: noBounds,
        toolAccess: noToolAccessLimit,
        toolCallLabels: noToolCallLabels,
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
        bounds: noBounds,
        toolAccess: noToolAccessLimit,
        toolCallLabels: noToolCallLabels,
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

describe("ext-authz gate: the platform itself, from a Restricted Agent", () => {
  // TEST_SCENARIO: a Restricted Agent's machine reaches the platform with its own key only. Its request to the api-server goes on when it names its platform Connection, and is refused when it names none or another one, so a person's sign-in sent from that machine never arrives; the web app and the sign-in service are refused outright, even where a rule would allow them. The one request that needs no Connection is the version question the CLI asks, with no key, before every command: refused, no command of the Agent would run. An Agent that is not restricted is not held to any of it.
  it("lets only the Agent's platform Connection through", async () => {
    const gateFor = (restricted: boolean) =>
      createExtAuthzGate({
        bounds: noBounds,
        toolAccess: noToolAccessLimit,
        toolCallLabels: noToolCallLabels,
        repo: makeFakeRepo().repo,
        bus: makeFakeBus().bus,
        cardReach: unlinkedReach,
        attendance: withTurnKinds(attended),
        identityResolver,
        ruleMatcher: {
          match: async () => ({ verdict: "allow", rule: anyRule }),
        },
        providerScopes: noProviderScopes,
        holdSeconds: 30,
        spend: noSpend,
        questions: noQuestions,
        platformAllowedAuthorities: [],
        platformItself: {
          apiHost: "platform-apiserver.default.svc",
          signInHosts: new Set(["app.example.test", "keycloak.example.test"]),
          isRestricted: async () => restricted,
          isPlatformConnection: async (id) => id === "conn-dam",
        },
      });
    const ask = (
      gate: ReturnType<typeof gateFor>,
      host: string,
      connectionId: string | null,
      request: { method: string; path: string } = {
        method: "GET",
        path: "/api/trpc/agents.list",
      },
    ) =>
      gate.gateRequest({
        agentId: "inst-1",
        host,
        port: 443,
        tls: true,
        ...request,
        connectionId,
      });
    const refused = { verdict: "refuse", basis: "restricted-platform" };
    const vault = gateFor(true);

    expect(await ask(vault, "platform-apiserver.default.svc", "conn-dam")).toBe(
      "allow",
    );
    for (const connectionId of [null, "conn-other"])
      expect(
        await ask(vault, "platform-apiserver.default.svc", connectionId),
      ).toMatchObject(refused);
    for (const host of ["app.example.test", "keycloak.example.test"])
      expect(await ask(vault, host, "conn-dam")).toMatchObject(refused);
    expect(await ask(vault, "api.x", null)).toBe("allow");
    expect(
      await ask(gateFor(false), "platform-apiserver.default.svc", null),
    ).toBe("allow");

    const api = "platform-apiserver.default.svc";
    expect(
      await ask(vault, api, null, { method: "GET", path: "/api/version" }),
    ).toBe("allow");
    for (const request of [
      { method: "POST", path: "/api/version" },
      { method: "GET", path: "/api/version?x=1" },
      { method: "GET", path: "/api/version/x" },
    ])
      expect(await ask(vault, api, null, request)).toMatchObject(refused);
    expect(
      await ask(vault, "app.example.test", null, {
        method: "GET",
        path: "/api/version",
      }),
    ).toMatchObject(refused);
  });
});
