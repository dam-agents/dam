// TEST_OVERVIEW: web search control at the ext_authz gate. For an agent with control on, a model call that declares a native web search tool waits as a web search approval; allow sends it on, deny answers it with a failed search. The agent's web search rule answers without asking, and only that rule: an egress rule that allows every host does not allow a search. A scheduled or channel run nobody attends refuses the search at once and leaves the approval for the owner. A retry of the same search joins the waiting approval, a different search files its own, and a body the gateway did not read, or cannot read, is refused rather than passed. A call that asks the provider for a search no approval can hold, as Codex's hosted search is, is refused whatever the rule says. On an install with a search key the gate holds no search: a Messages search is refused in favour of the platform's own search tool. An agent with control off is gated as before.
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createExtAuthzGate } from "../../modules/approvals/services/ext-authz-gate.js";
import {
  createToolAccessGate,
  type ToolAccessGate,
} from "../../modules/approvals/services/tool-access-gate.js";
import { webSearchStanding } from "../../modules/web-search/domain/search-standing.js";
import { createWebSearchGate } from "../../modules/approvals/services/web-search-gate.js";
import { createPatternQueryInspector } from "../../modules/approvals/services/query-inspector.js";
import {
  readGatewayBody,
  type GatewayBody,
} from "../../modules/approvals/domain/check-body.js";
import * as securityLogModule from "../../core/security-log.js";
import { gatewayBodyOf } from "../../apps/ext-authz/grpc.js";
import {
  makeFakeApprovalsBus,
  makeFakeApprovalsRepo,
  noBounds,
  noToolCallLabels,
} from "../helpers/approvals-fakes.js";

const unlinkedReach = { reachOf: async () => "unlinked" as const };

function withTurnKinds<T extends object>(attendance: T) {
  return {
    channelTurnKinds: async () => [],
    hasAddressedTurn: async () => false,
    hasReleasedTurn: async () => false,
    ...attendance,
  };
}

const allowEverything = {
  match: async () => ({
    verdict: "allow" as const,
    rule: { host: "*", method: "*", pathPattern: "*" },
  }),
};

function searchBody(query: string): GatewayBody {
  return bodyOf({
    model: "claude-sonnet-4-5",
    stream: false,
    messages: [
      { role: "user", content: `Perform a web search for the query: ${query}` },
    ],
    tools: [{ type: "web_search_20250305", name: "web_search" }],
  });
}

function bodyOf(value: unknown): GatewayBody {
  return {
    sent: true,
    partial: false,
    bytes: new TextEncoder().encode(
      typeof value === "string" ? value : JSON.stringify(value),
    ),
  };
}

const chatTurn = bodyOf({
  model: "m",
  messages: [{ role: "user", content: "hello" }],
  tools: [{ name: "WebSearch", input_schema: {} }],
});

interface WorldOptions {
  control?: boolean;
  rule?: "allow" | "deny" | null;
  channelTurn?: boolean;
  scheduled?: boolean;
  outlivesClient?: boolean;
  restricted?: boolean;
  platformSearch?: boolean;
  namedConnection?: string;
  connections?: readonly string[];
  revokeOnRuleMatch?: boolean;
  toolAccess?: ToolAccessGate;
  identity?: {
    ownerSub: string;
    agentId: string;
    own?: { mode: "open" | "scoped"; parentAgentId: string };
  };
}

function world(options: WorldOptions = {}) {
  const repo = makeFakeApprovalsRepo();
  const bus = makeFakeApprovalsBus();
  const attendance = withTurnKinds({
    hasOpenChannelTurn: async () => options.channelTurn === true,
    hasInteractiveSession: async () => false,
  });
  const controlReads: string[] = [];
  const ruleReads: string[] = [];
  const held = new Set(
    options.connections ??
      (options.namedConnection === undefined ? [] : [options.namedConnection]),
  );
  let unheldRead = false;
  const ruleMatcher = {
    match: async () => {
      if (options.revokeOnRuleMatch) held.clear();
      return allowEverything.match();
    },
  };
  const gate = createExtAuthzGate({
    bounds: noBounds,
    toolAccess: options.toolAccess ?? {
      check: async () => ({ kind: "pass" as const, connectionIds: [] }),
      stillHeld: async ({ connectionIds }) => {
        if (unheldRead) {
          unheldRead = false;
          return false;
        }
        return connectionIds.every((id) => held.has(id));
      },
    },
    toolCallLabels: noToolCallLabels,
    repo: repo.repo,
    bus: bus.bus,
    cardReach: unlinkedReach,
    attendance,
    identityResolver: {
      resolve: async () =>
        options.identity ?? { ownerSub: "user-1", agentId: "agent-1" },
    },
    ruleMatcher,
    providerScopes: { covers: async () => true },
    holdSeconds: 30,
    spend: { checkCall: async () => ({ verdict: "allow" as const }) },
    questions: { ask: async () => {} },
    platformAllowedAuthorities: [],
    webSearch: createWebSearchGate({
      repo: repo.repo,
      bus: bus.bus,
      cardReach: unlinkedReach,
      attendance,
      holdSeconds: 30,
      control: {
        isOn: async (agentId) => {
          controlReads.push(agentId);
          return options.control ?? true;
        },
      },
      rules: {
        standingOf: async (agentId) => {
          ruleReads.push(agentId);
          return webSearchStanding(options.rule ?? null, null);
        },
      },
      sessions: { isScheduled: async () => options.scheduled === true },
      inspector: createPatternQueryInspector(),
      ...(options.platformSearch ? { platformSearch: true } : {}),
      ...(options.outlivesClient === undefined
        ? {}
        : { allowOnceOutlivesClient: async () => options.outlivesClient! }),
      ...(options.restricted ? { isRestricted: async () => true } : {}),
    }),
  });
  const call = (
    body: GatewayBody | undefined,
    path = "/v1/messages",
    connectionId = options.namedConnection,
    signal?: AbortSignal,
  ) =>
    gate.gateRequest({
      ...(signal ? { signal } : {}),
      agentId: "agent-1",
      host: "llm.example.com",
      port: 443,
      tls: true,
      method: "POST",
      path,
      body,
      connectionId: connectionId ?? null,
      modelCall: { sessionId: "session-1" },
      spendCall: {
        callId: "call-1",
        connectionId: "conn-1",
        providers: ["ibm-litellm"],
        sessionId: "session-1",
        routerCallId: null,
        dialect: "anthropic-messages",
      },
    });
  const uncounted = (body: GatewayBody, path: string, metered: boolean) =>
    gate.gateRequest({
      agentId: "agent-1",
      host: "llm.example.com",
      port: 443,
      tls: true,
      method: "POST",
      path,
      body,
      ...(metered ? { modelCall: { sessionId: null } } : {}),
    });
  return {
    repo,
    bus,
    call,
    uncounted,
    controlReads,
    ruleReads,
    held,
    unheldOnce: () => {
      unheldRead = true;
    },
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

function refusedText(decision: unknown): string {
  const response = (decision as { response: { status: number; body: string } })
    .response;
  expect(response.status).toBe(200);
  const message = JSON.parse(response.body) as {
    content: { type: string; text?: string }[];
  };
  return message.content.find((block) => block.type === "text")?.text ?? "";
}

describe("web search control at the gate", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // TEST_SCENARIO: Codex declares the Responses API's hosted search tool in every model call, and the provider runs that search inside its reply, where no approval can hold it. With control on the gate refuses the whole call with an answer a harness does not retry, which says how to turn the built-in search off. It refuses whatever the agent's rule says, files no approval, and does the same for the Chat Completions search options.
  it.each([
    [
      "the Responses hosted tool",
      "/v1/responses",
      { model: "m", input: "hi", tools: [{ type: "web_search" }] },
    ],
    [
      "the Chat Completions search options",
      "/v1/chat/completions",
      { model: "m", messages: [], web_search_options: {} },
    ],
  ])("refuses a provider search: %s", async (_name, path, request) => {
    for (const rule of [null, "allow", "deny"] as const) {
      const w = world({ rule });
      const decision = await w.call(bodyOf(request), path);
      expect(decision).toMatchObject({
        verdict: "refuse",
        response: { status: 400 },
      });
      const { response } = decision as {
        response: { headers: Record<string, string>; body: string };
      };
      expect(response.headers["x-should-retry"]).toBe("false");
      expect(response.headers["x-platform-refusal"]).toBe("web-search");
      expect(response.body).toContain('web_search = "disabled"');
      expect(w.repo.inserts).toBe(0);
      expect(w.ruleReads).toEqual([]);
    }
  });

  // TEST_SCENARIO: a batch made from an uploaded file runs requests the gate never read, since the upload passed as a file. With control on the gate refuses to create such a batch; a Messages batch carries its requests in its own body and is read as before, and a call that only reads or cancels a batch passes.
  it("refuses a batch made from an uploaded file", async () => {
    const w = world();
    const batch = bodyOf({
      input_file_id: "file-1",
      endpoint: "/v1/responses",
    });
    const decision = await w.call(batch, "/v1/batches");
    expect(decision).toMatchObject({
      verdict: "refuse",
      response: { status: 400 },
    });
    expect(
      (decision as { response: { body: string } }).response.body,
    ).toContain("batch");
    expect(await w.call(bodyOf({}), "/v1/batches/b1/cancel")).toBe("allow");
    expect(w.repo.inserts).toBe(0);
  });

  // TEST_SCENARIO: with control off, a provider search passes as it did before, on every API.
  it("passes a provider search on an agent with control off", async () => {
    const w = world({ control: false });
    expect(
      await w.call(
        bodyOf({ model: "m", input: "hi", tools: [{ type: "web_search" }] }),
        "/v1/responses",
      ),
    ).toBe("allow");
  });

  // TEST_SCENARIO: with control off, a search goes on to the gate's other checks as it did before, and no approval is filed.
  it("passes a search on an agent with control off", async () => {
    const w = world({ control: false });
    expect(await w.call(searchBody("news"))).toBe("allow");
    expect(w.repo.inserts).toBe(0);
    expect(w.ruleReads).toEqual([]);
  });

  // TEST_SCENARIO: a model call that declares no web search tool passes with no approval and no rule read.
  it("passes a model call that declares no search", async () => {
    const w = world();
    expect(await w.call(chatTurn)).toBe("allow");
    expect(w.repo.inserts).toBe(0);
  });

  // TEST_SCENARIO: a search is held as a web search approval that names its query, its in-session prompt goes to attached clients, and the owner's allow sends it on, even though an egress rule already allows every host.
  it("holds a search and sends it on when allowed", async () => {
    const w = world();
    const inflight = w.call(searchBody("dam agents"));
    await flushMicrotasks();

    expect(w.repo.rows).toHaveLength(1);
    const row = w.repo.rows[0]!;
    expect(row.type).toBe("web_search");
    expect(row.payload).toMatchObject({
      kind: "web_search",
      query: "dam agents",
    });
    expect(w.bus.publishes[0]!.channel).toBe("inject:agent-1");
    expect(w.bus.publishes[0]!.payload).toContain("Web search: dam agents");

    w.repo.resolve(row.id, "allow");
    w.bus.fire(`approval:${row.id}`, "");
    expect(await inflight).toBe("allow");
  });

  // TEST_SCENARIO: the agent's rule allows every search, and Claude Code sends a search whose query holds an email address. The rule must not let it through: it waits as an approval that records the kind found, and the owner's approve once sends it on.
  it("holds a search whose query holds personal data although the rule allows search", async () => {
    const w = world({ rule: "allow" });
    const inflight = w.call(searchBody("who is jana.novak@example.com"));
    await flushMicrotasks();

    expect(w.repo.rows).toHaveLength(1);
    const row = w.repo.rows[0]!;
    expect(row.payload).toMatchObject({
      kind: "web_search",
      flagged: {
        kinds: ["email"],
        spans: [{ kind: "email", start: 7, end: 29 }],
      },
    });

    w.repo.resolve(row.id, "allow_once");
    w.bus.fire(`approval:${row.id}`, "");
    expect(await inflight).toBe("allow");
  });

  // TEST_SCENARIO: two searches of the same query wait on one answer, and each names a different Connection that carries its model call. The owner's approve once goes to the search whose Connection the Agent still holds: the other one must not spend it, and is refused.
  it("leaves the shared search answer to the waiter whose Connection is still held", async () => {
    const w = world({ connections: ["conn-a", "conn-b"] });
    const revoked = w.call(searchBody("dam agents"), "/v1/messages", "conn-a");
    await flushMicrotasks();
    const sent = w.call(searchBody("dam agents"), "/v1/messages", "conn-b");
    await flushMicrotasks();
    expect(w.repo.rows).toHaveLength(1);

    w.held.delete("conn-a");
    const row = w.repo.rows[0]!;
    w.repo.resolve(row.id, "allow_once");
    w.bus.fire(`approval:${row.id}`, "");

    expect(await sent).toBe("allow");
    const refused = await revoked;
    expect(refused).toMatchObject({ verdict: "refuse", basis: "web-search" });
    expect(refusedText(refused)).toContain("holds no grant");
  });

  // TEST_SCENARIO: the search names the Connection that carries the model call, the owner approves it, and the grant is revoked while the egress rules are read. The approval must not send the call: no grant holds that Connection any more.
  it("does not send an approved search whose Connection was revoked during the rule lookup", async () => {
    const w = world({ namedConnection: "conn-1", revokeOnRuleMatch: true });
    const inflight = w.call(searchBody("dam agents"));
    await flushMicrotasks();
    const row = w.repo.rows[0]!;
    w.repo.resolve(row.id, "allow_once");
    w.bus.fire(`approval:${row.id}`, "");
    const decision = await inflight;
    expect(decision).toMatchObject({ verdict: "refuse", basis: "tool-access" });
    expect((decision as { response: { status: number } }).response.status).toBe(
      503,
    );
  });

  // TEST_SCENARIO: the owner approves one search, and the grant read that follows finds the Connection it names unheld, while the next read finds it held again. The search must not pass on an answer that another waiter spends, so the refusal of that read is final, and the answer stays for a search that still holds its Connection.
  it("keeps a single-use release refused when one grant read found its Connection gone", async () => {
    const w = world({ namedConnection: "conn-1" });
    const inflight = w.call(searchBody("dam agents"));
    await flushMicrotasks();
    expect(w.repo.rows).toHaveLength(1);

    w.unheldOnce();
    const row = w.repo.rows[0]!;
    w.repo.resolve(row.id, "allow_once");
    w.bus.fire(`approval:${row.id}`, "");

    const decision = await inflight;
    expect(decision).toMatchObject({ verdict: "refuse", basis: "web-search" });
    expect(refusedText(decision)).toContain("holds no grant");
    expect(row.deliveredAt).toBeNull();
  });

  // TEST_SCENARIO: the owner allows a held search, and the check of its tool access before the release cannot be decided. The search is not sent: the agent gets that check's refusal, and one log line records the failure.
  it("does not send an allowed search whose last check cannot be decided", async () => {
    const log = vi.spyOn(securityLogModule, "securityLog");
    const w = world({
      toolAccess: createToolAccessGate({
        connections: {
          forAgent: async () => ({ restricted: false, grants: [] }),
        },
        policy: {
          decide: async () => {
            throw new Error("no decision");
          },
        },
      }),
    });
    const inflight = w.call(searchBody("dam agents"));
    await flushMicrotasks();
    const row = w.repo.rows[0]!;
    w.repo.resolve(row.id, "allow");
    w.bus.fire(`approval:${row.id}`, "");
    expect(await inflight).toMatchObject({
      verdict: "refuse",
      basis: "tool-access",
      response: { status: 403 },
    });
    expect(log.mock.calls.filter(([level]) => level === "error")).toEqual([
      [
        "error",
        "egress.decision",
        expect.objectContaining({ reason: "tool-access-undecided" }),
      ],
    ]);
    log.mockRestore();
  });

  // TEST_SCENARIO: a denied search is answered as a failed search, so the agent keeps working, and the text says the owner denied it.
  it("answers a denied search with a failed search", async () => {
    const w = world();
    const inflight = w.call(searchBody("dam agents"));
    await flushMicrotasks();
    const row = w.repo.rows[0]!;
    w.repo.resolve(row.id, "deny");
    w.bus.fire(`approval:${row.id}`, "");

    const decision = await inflight;
    expect(decision).toMatchObject({ verdict: "refuse", basis: "web-search" });
    expect(refusedText(decision)).toContain("owner denied this one search");
  });

  // TEST_SCENARIO: a search nobody answers in time is refused when its hold expires, as a failed search.
  it("refuses a search whose hold expires", async () => {
    const w = world();
    const inflight = w.call(searchBody("dam agents"));
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(refusedText(await inflight)).toContain("in time");
  });

  // TEST_SCENARIO: on an install with a search key, an agent with control on searches through the platform's own tool. A Messages search is then never held: whatever the agent's rule says, it is answered as a failed search whose text names the tool, so a harness that still has a built-in search moves to the tool, and no approval is filed. A model call with no search passes as before.
  it("refuses a Messages search in favour of the platform tool on an install with a search key", async () => {
    for (const rule of [null, "allow", "deny"] as const) {
      const w = world({ platformSearch: true, rule });
      const decision = await w.call(searchBody("dam agents"));
      expect(decision).toMatchObject({
        verdict: "refuse",
        basis: "web-search",
      });
      expect(refusedText(decision)).toContain(
        "`web_search` of the `platform-outbound` MCP server",
      );
      expect(w.repo.inserts).toBe(0);
      expect(w.ruleReads).toEqual([]);
    }
    expect(await world({ platformSearch: true }).call(chatTurn)).toBe("allow");
  });

  // TEST_SCENARIO: an approve once that no held call took is left over, for example when the harness gave up before the owner answered. For an owner whose approve once outlives the client, the same search sent again uses it up and passes. For any other owner a Messages search does not: it asks again. Only a platform search takes a late approve once for every owner.
  it("uses a leftover approve once only for an owner whose approve once outlives the client, and never for a Restricted Agent", async () => {
    const leftover = (w: ReturnType<typeof world>) => {
      w.repo.setInitial({
        id: "approved-earlier",
        type: "web_search",
        agentId: "agent-1",
        ownerSub: "user-1",
        sessionId: null,
        payload: {
          kind: "web_search",
          query: "dam agents",
          key: `query:${createHash("sha256").update("dam agents").digest("hex")}`,
        },
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + 30_000),
        resolvedAt: new Date(),
        verdict: "allow_once",
        decidedBy: "user-1",
        status: "resolved",
        deliveredAt: null,
      });
    };

    const outlives = world({ outlivesClient: true });
    leftover(outlives);
    expect(await outlives.call(searchBody("dam agents"))).toBe("allow");
    expect(outlives.repo.inserts).toBe(0);

    const other = world({ outlivesClient: false });
    leftover(other);
    void other.call(searchBody("dam agents"));
    await flushMicrotasks();
    expect(other.repo.inserts).toBe(1);
    expect(other.repo.rows[0]!.deliveredAt).toBeNull();

    const restricted = world({ outlivesClient: true, restricted: true });
    leftover(restricted);
    void restricted.call(searchBody("dam agents"));
    await flushMicrotasks();
    expect(restricted.repo.inserts).toBe(1);
    expect(restricted.repo.rows[0]!.deliveredAt).toBeNull();
  });

  // TEST_SCENARIO: an answer to a Restricted Agent's held search is for the client that waits. When that client stops waiting the approval closes at once, so its owner is not offered an answer nobody would receive. An ordinary Agent's approval stays open for the search sent again.
  it("closes a Restricted Agent's search approval when its client stops waiting", async () => {
    const abandoned = async (restricted: boolean) => {
      const w = world({ restricted });
      const client = new AbortController();
      const waiting = w.call(
        searchBody("dam agents"),
        undefined,
        undefined,
        client.signal,
      );
      await flushMicrotasks();
      expect(w.repo.rows[0]).toMatchObject({ status: "pending" });
      client.abort();
      await waiting;
      return w.repo.rows[0]!;
    };

    expect(await abandoned(true)).toMatchObject({
      status: "resolved",
      verdict: "deny_once",
      decidedBy: "system:client-gone",
    });
    expect(await abandoned(false)).toMatchObject({ status: "pending" });
  });

  // TEST_SCENARIO: the search of a holder must carry the grant of the Connection it names. A retry that names a Connection the Agent holds no grant of is refused before it uses up an approve once left over by an earlier answer, so that answer stays for a retry that still holds its Connection.
  it("does not let a retry without its Connection use a leftover approve once", async () => {
    const w = world({ connections: ["conn-a"], outlivesClient: true });
    w.repo.setInitial({
      id: "approved-earlier",
      type: "web_search",
      agentId: "agent-1",
      ownerSub: "user-1",
      sessionId: null,
      payload: {
        kind: "web_search",
        query: "dam agents",
        key: `query:${createHash("sha256").update("dam agents").digest("hex")}`,
      },
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 30_000),
      resolvedAt: new Date(),
      verdict: "allow_once",
      decidedBy: "user-1",
      status: "resolved",
      deliveredAt: null,
    });

    const revoked = await w.call(
      searchBody("dam agents"),
      "/v1/messages",
      "conn-b",
    );
    expect(revoked).toMatchObject({ verdict: "refuse", basis: "web-search" });
    expect(refusedText(revoked)).toContain("holds no grant");
    expect(w.repo.rows[0]!.deliveredAt).toBeNull();

    expect(
      await w.call(searchBody("dam agents"), "/v1/messages", "conn-a"),
    ).toBe("allow");
  });

  // TEST_SCENARIO: a retry of the same search joins the approval already waiting, and a search for another query files one of its own.
  it("joins a retry and files a different search apart", async () => {
    const w = world();
    void w.call(searchBody("first"));
    await flushMicrotasks();
    void w.call(searchBody("first"));
    await flushMicrotasks();
    expect(w.repo.inserts).toBe(1);

    void w.call(searchBody("second"));
    await flushMicrotasks();
    expect(w.repo.inserts).toBe(2);
  });

  // TEST_SCENARIO: two identical searches wait on one approval, and the owner allows one. The answer sends the search that used it up, and the other is refused as a failed search whose text says why, so one press runs one search. The security log names the refusal, not an allow, and carries no query.
  it("sends only the search that an allow once released", async () => {
    const log = vi.spyOn(securityLogModule, "securityLog");
    const w = world();
    const first = w.call(searchBody("dam agents"));
    await flushMicrotasks();
    const second = w.call(searchBody("dam agents"));
    await flushMicrotasks();
    expect(w.repo.inserts).toBe(1);

    const row = w.repo.rows[0]!;
    w.repo.resolve(row.id, "allow_once");
    w.bus.fire(`approval:${row.id}`, "");

    const decisions = await Promise.all([first, second]);
    expect(decisions.filter((decision) => decision === "allow")).toHaveLength(
      1,
    );
    const refused = decisions.find((decision) => decision !== "allow");
    expect(refused).toMatchObject({ verdict: "refuse", basis: "web-search" });
    expect(refusedText(refused)).toContain(
      "this search did not get that answer",
    );
    expect(
      log.mock.calls.map(([, event, fields]) => [
        event,
        fields.decision,
        fields.reason,
      ]),
    ).toContainEqual(["web_search.decision", "deny", "allow-once-taken"]);
    expect(JSON.stringify(log.mock.calls)).not.toContain("dam agents");
    log.mockRestore();
  });

  // TEST_SCENARIO: the answer cannot be spent, because the write fails. The search does not run on an answer another search may already have: it is refused as a failed search, and the security log says the answer could not be read.
  it("refuses a search whose single answer cannot be spent", async () => {
    const log = vi.spyOn(securityLogModule, "securityLog");
    const w = world();
    const inflight = w.call(searchBody("dam agents"));
    await flushMicrotasks();
    w.repo.repo.consumeAllowOnce = async () => {
      throw new Error("connection reset");
    };

    const row = w.repo.rows[0]!;
    w.repo.resolve(row.id, "allow_once");
    w.bus.fire(`approval:${row.id}`, "");

    const decision = await inflight;
    expect(decision).toMatchObject({ verdict: "refuse", basis: "web-search" });
    expect(
      log.mock.calls.map(([, event, fields]) => [
        event,
        fields.decision,
        fields.reason,
      ]),
    ).toContainEqual(["web_search.decision", "deny", "allow-once-unreadable"]);
    log.mockRestore();
  });

  // TEST_SCENARIO: two long searches whose first thousand characters match are two searches: each files its own approval, and each approval shows the shortened query.
  it("files long searches that share a prefix apart", async () => {
    const w = world();
    const prefix = "p".repeat(1000);
    void w.call(searchBody(`${prefix} weather`));
    await flushMicrotasks();
    void w.call(searchBody(`${prefix} exploits`));
    await flushMicrotasks();

    expect(w.repo.inserts).toBe(2);
    expect(w.repo.rows.map((row) => row.payload)).toEqual([
      expect.objectContaining({ query: prefix }),
      expect.objectContaining({ query: prefix }),
    ]);
  });

  // TEST_SCENARIO: the model's own search names no query, so a retry is the same body, and the body decides what joins.
  it("joins a search with no query by its body", async () => {
    const w = world();
    const body = bodyOf({
      messages: [{ role: "user", content: "what's new" }],
      tools: [{ type: "web_search_20250305", name: "web_search" }],
    });
    void w.call(body);
    await flushMicrotasks();
    void w.call(body);
    await flushMicrotasks();
    expect(w.repo.inserts).toBe(1);
    expect(w.repo.rows[0]!.payload).toMatchObject({ query: null });
  });

  // TEST_SCENARIO: the agent's web search rule answers every search without an approval: allow sends it on and deny refuses it as a failed search that says a rule denied it.
  it("answers by the agent's web search rule", async () => {
    const allowed = world({ rule: "allow" });
    expect(await allowed.call(searchBody("q"))).toBe("allow");
    expect(allowed.repo.inserts).toBe(0);

    const denied = world({ rule: "deny" });
    expect(refusedText(await denied.call(searchBody("q")))).toContain(
      "rule denies",
    );
    expect(denied.repo.inserts).toBe(0);
  });

  // TEST_SCENARIO: a channel turn with nobody attached cannot get a verdict, so the search is refused at once with how to allow search in such runs, and the approval stays for the owner to answer with a rule.
  it("refuses a search in an unattended channel turn and records it", async () => {
    const w = world({ channelTurn: true });
    const text = refusedText(await w.call(searchBody("q")));
    expect(text).toContain("Always allow");
    expect(w.repo.inserts).toBe(1);
    expect(w.bus.publishes).toHaveLength(0);
  });

  // TEST_SCENARIO: a scheduled run is unattended too, told by the Session the call names.
  it("refuses a search in a scheduled run", async () => {
    const w = world({ scheduled: true });
    expect(refusedText(await w.call(searchBody("q")))).toContain("scheduled");
  });

  // TEST_SCENARIO: while the agent's gateway still restarts onto control, a call that has a body arrives without it; it is refused with a retryable answer instead of passing unchecked, and a call with no body passes.
  it("refuses a call whose body the gateway did not read", async () => {
    const w = world();
    const decision = await w.call({ sent: false, declared: true });
    expect(decision).toMatchObject({
      verdict: "refuse",
      response: { status: 503 },
    });
    expect(await w.call({ sent: false, declared: false })).toBe("allow");
  });

  // TEST_SCENARIO: a body that is not strict JSON is refused on the Messages, Responses and Chat Completions endpoints, under any spelling of their paths, since a provider might read a search tool in it; on another endpoint, such as a file upload, it passes; a body read only in part is refused like an unreadable one.
  it("refuses an unreadable body on a model endpoint", async () => {
    const w = world();
    const unreadable = bodyOf('{"tools":[],"tools":[{"type":"web_search"}]}');
    for (const path of [
      "/v1/messages",
      "/v1/responses",
      "/v1/responses/compact",
      "/v1/chat/completions",
      "/v1//Chat/Completions/",
      "/openai/v1/respons%65s?api-version=1",
    ])
      expect(await w.call(unreadable, path)).toMatchObject({
        response: { status: 400 },
      });
    expect(await w.call(unreadable, "/v1/files")).toBe("allow");
    expect(
      await w.call({
        ...(searchBody("q") as { bytes: Uint8Array }),
        sent: true,
        partial: true,
      }),
    ).toMatchObject({ response: { status: 400 } });
  });

  // TEST_SCENARIO: a path the spend meter does not count, such as an escaped spelling of the Messages path, still came over a model-provider chain, so its search is held all the same; a request over any other chain is not read.
  it("reads a model call the meter did not count", async () => {
    const w = world();
    void w.uncounted(searchBody("q"), "/v1/messag%65s", true);
    await flushMicrotasks();
    expect(w.repo.inserts).toBe(1);

    expect(await w.uncounted(searchBody("q"), "/repos", false)).toBe("allow");
    expect(w.controlReads).toEqual(["agent-1"]);
  });

  // TEST_SCENARIO: token counting runs no tool, so a search tool on it asks nothing.
  it("passes token counting", async () => {
    const w = world();
    expect(await w.call(searchBody("q"), "/v1/messages/count_tokens")).toBe(
      "allow",
    );
    expect(w.repo.inserts).toBe(0);
  });
});

describe("the body a Check carries", () => {
  const bytes = new TextEncoder().encode("{}");

  // TEST_SCENARIO: only the gateway fills the body field, so the body's own length decides: a filled body is sent whole when its length matches, in part when it is shorter or Envoy marks it partial.
  it("reads a sent body", () => {
    expect(
      gatewayBodyOf({ headers: { "content-length": "2" }, rawBody: bytes }),
    ).toEqual({ sent: true, partial: false, bytes });
    expect(
      gatewayBodyOf({ headers: { "content-length": "9" }, rawBody: bytes }),
    ).toMatchObject({ partial: true });
    expect(
      gatewayBodyOf({
        headers: { "x-envoy-auth-partial-body": "true" },
        rawBody: bytes,
      }),
    ).toMatchObject({ partial: true });
  });

  // TEST_SCENARIO: an empty body field on a request whose length headers say it has a body is a body the gateway did not read, whatever partial-body header the agent set.
  it("tells a body the gateway did not read from no body", () => {
    const empty = new Uint8Array(0);
    expect(
      gatewayBodyOf({
        headers: {
          "content-length": "10",
          "x-envoy-auth-partial-body": "false",
        },
        rawBody: empty,
      }),
    ).toEqual({ sent: false, declared: true });
    expect(
      gatewayBodyOf({
        headers: { "transfer-encoding": "chunked" },
        rawBody: empty,
      }),
    ).toEqual({ sent: false, declared: true });
    expect(gatewayBodyOf({ headers: {}, rawBody: empty })).toEqual({
      sent: false,
      declared: false,
    });
  });
});

describe("the reading of a body every step of the check shares", () => {
  const whole = (text: string) => ({
    sent: true as const,
    partial: false,
    bytes: new TextEncoder().encode(text),
  });

  // TEST_SCENARIO: a step decides on the whole text only. A body the gateway sent in part, or whose bytes are not valid UTF-8, is unreadable, since the upstream could still read it another way.
  it("gives the text of a whole body only", () => {
    expect(readGatewayBody(whole('{"a":"č"}'))).toEqual({
      kind: "text",
      text: '{"a":"č"}',
    });
    expect(readGatewayBody({ ...whole("{}"), partial: true })).toEqual({
      kind: "unreadable",
    });
    expect(
      readGatewayBody({
        sent: true,
        partial: false,
        bytes: new Uint8Array([0x7b, 0xff, 0x7d]),
      }),
    ).toEqual({ kind: "unreadable" });
  });

  // TEST_SCENARIO: a check with no HTTP request and a body the gateway did not send are different cases, because the steps answer them differently: the web search step passes the first and the tool access step refuses both.
  it("tells a check with no request from a body that was not sent", () => {
    expect(readGatewayBody(undefined)).toEqual({ kind: "absent" });
    expect(readGatewayBody({ sent: false, declared: true })).toEqual({
      kind: "unsent",
      declared: true,
    });
  });
});
