// TEST_OVERVIEW: the decision about a call of the platform's own search tool. It is the web search decision of the gateway in a tool's shape: the agent's web search rule answers without asking, a scheduled run and a channel turn nobody attends are refused at once, and anything else waits as a web search approval marked as a platform search. A tool call cannot wait as long as an approval stays open, so the wait stops at its cap with "waiting" and leaves the approval open; a call with the same query joins it, and an approve once the owner gives after the call returned lets exactly one later call through, until the approval's expiry, and a deny once given then refuses the next call without asking again. The security log names the decision and never the query.
import { webSearchStanding } from "../../modules/web-search/domain/search-standing.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPlatformSearchHold } from "../../modules/approvals/services/platform-search-hold.js";
import { createPatternQueryInspector } from "../../modules/approvals/services/query-inspector.js";
import * as securityLogModule from "../../core/security-log.js";
import {
  makeFakeApprovalsBus,
  makeFakeApprovalsRepo,
} from "../helpers/approvals-fakes.js";

const WAIT_MS = 4_000;
const HOLD_SECONDS = 30;

type Rule = "allow" | "deny" | null;

interface WorldOptions {
  rule?: Rule;
  /* TEST_SCENARIO: the web search rule of the Agent's parent at each read, the last one for every later read; an Agent without it has no parent. */
  parentRules?: Rule[];
  channelTurn?: boolean;
  scheduled?: boolean;
  outlivesClient?: boolean;
  identity?: {
    ownerSub: string;
    agentId: string;
    own?: { mode: "open" | "scoped"; parentAgentId: string };
  };
}

function world(options: WorldOptions = {}) {
  const repo = makeFakeApprovalsRepo();
  const bus = makeFakeApprovalsBus();
  const { parentRules } = options;
  const parentNow = () =>
    parentRules
      ? {
          id: "builder",
          verdict:
            (parentRules.length > 1 ? parentRules.shift() : parentRules[0]) ??
            null,
        }
      : null;
  const hold = createPlatformSearchHold({
    repo: repo.repo,
    bus: bus.bus,
    cardReach: { reachOf: async () => "unlinked" as const },
    attendance: {
      channelTurnKinds: async () => [],
      hasAddressedTurn: async () => false,
      hasReleasedTurn: async () => false,
      hasOpenChannelTurn: async () => options.channelTurn === true,
      hasInteractiveSession: async () => false,
    },
    holdSeconds: HOLD_SECONDS,
    allowOnceOutlivesClient: async () => options.outlivesClient === true,
    rules: {
      standingOf: async () =>
        webSearchStanding(options.rule ?? null, parentNow()),
    },
    sessions: { isScheduled: async () => options.scheduled === true },
    inspector: createPatternQueryInspector(),
  });
  const identity = options.identity ?? {
    ownerSub: "user-1",
    agentId: "agent-1",
  };
  const search = (query: string, signal = new AbortController().signal) =>
    hold.decide({
      agentId: "agent-1",
      identity,
      query,
      sessionId: "session-1",
      waitMs: WAIT_MS,
      signal,
    });
  const answer = (verdict: "allow_once" | "deny_once" | "allow" | "deny") => {
    const row = repo.rows.at(-1)!;
    repo.resolve(row.id, verdict);
    bus.fire(`approval:${row.id}`, "");
  };
  return { repo, bus, search, answer };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

describe("the hold of a platform search", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // TEST_SCENARIO: the agent's web search rule answers a platform search as it answers a Messages search, and files no approval.
  it("answers by the agent's web search rule", async () => {
    const allowed = world({ rule: "allow" });
    expect(await allowed.search("dam agents")).toEqual({
      kind: "allow",
      released: false,
    });
    expect(allowed.repo.inserts).toBe(0);

    const denied = world({ rule: "deny" });
    expect(await denied.search("dam agents")).toMatchObject({
      kind: "refuse",
      reason: "rule",
    });
    expect(denied.repo.inserts).toBe(0);
  });

  // TEST_SCENARIO: a search with no rule waits as a web search approval. The approval names the query and is marked as a platform search, so the views do not promise follow-up queries, and the in-session prompt goes to attached clients. The owner's approve once lets the waiting call through.
  it("holds a search as a platform approval and allows it once approved", async () => {
    const w = world();
    const inflight = w.search("dam agents");
    await flushMicrotasks();

    expect(w.repo.rows).toHaveLength(1);
    expect(w.repo.rows[0]).toMatchObject({
      type: "web_search",
      agentId: "agent-1",
      ownerSub: "user-1",
      payload: { kind: "web_search", query: "dam agents", platform: true },
    });
    expect(w.bus.publishes[0]!.channel).toBe("inject:agent-1");
    expect(w.bus.publishes[0]!.payload).toContain("Web search: dam agents");

    w.answer("allow_once");
    expect(await inflight).toEqual({ kind: "allow", released: true });
  });

  // TEST_SCENARIO: the owner's deny refuses the waiting call with the reason the tool tells the agent.
  it("refuses a search the owner denies", async () => {
    const w = world();
    const inflight = w.search("dam agents");
    await flushMicrotasks();
    w.answer("deny_once");
    const outcome = await inflight;
    expect(outcome).toMatchObject({ kind: "refuse", reason: "denied" });
    expect((outcome as { text: string }).text).toContain(
      "The agent's owner denied this one search.",
    );
    expect((outcome as { text: string }).text).not.toContain("gateway");
  });

  // TEST_SCENARIO: a tool call must end before its request times out, long before the approval does. At the wait cap the call gets "waiting", and the approval is still pending with the expiry it was filed with, so the owner can still answer.
  it("stops waiting at the cap and leaves the approval open", async () => {
    const w = world();
    const inflight = w.search("dam agents");
    await flushMicrotasks();
    const expiresAt = w.repo.rows[0]!.expiresAt;

    await vi.advanceTimersByTimeAsync(WAIT_MS);

    expect(await inflight).toEqual({ kind: "waiting" });
    expect(w.repo.rows[0]).toMatchObject({ status: "pending", expiresAt });
    expect(w.repo.expirePendingCalls).toEqual([]);
  });

  // TEST_SCENARIO: the agent calls again with the same query after "waiting". The second call joins the open approval and files none, so the owner sees one request; another query files its own.
  it("joins the open approval when the same query is searched again", async () => {
    const w = world();
    const first = w.search("dam agents");
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    await first;

    const second = w.search("dam agents");
    await flushMicrotasks();
    expect(w.repo.inserts).toBe(1);

    w.answer("allow_once");
    expect(await second).toEqual({ kind: "allow", released: true });

    void w.search("another query");
    await flushMicrotasks();
    expect(w.repo.inserts).toBe(2);
  });

  // TEST_SCENARIO: the owner answers approve once after the call returned "waiting" and before the agent calls again. The answer reaches no waiting call, so the next call with that query uses it up and runs; the call after that asks again. This holds for an owner without owner requests in Slack too, whose approve once does not outlive the client for a Messages search.
  it("lets one later call use an approve once given after the wait ended", async () => {
    const w = world({ outlivesClient: false });
    const first = w.search("dam agents");
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    await first;

    w.answer("allow_once");

    expect(await w.search("dam agents")).toEqual({
      kind: "allow",
      released: true,
    });
    expect(w.repo.inserts).toBe(1);

    void w.search("dam agents");
    await flushMicrotasks();
    expect(w.repo.inserts).toBe(2);
  });

  // TEST_SCENARIO: the owner denies after the call returned "waiting". The next call with that query reads the deny and is refused without a new approval, so the owner is not asked again for the search they just denied; the call after that asks again, as after any deny of one search.
  it("tells the next call about a deny given after the wait ended", async () => {
    const w = world();
    const first = w.search("dam agents");
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    await first;

    w.answer("deny_once");

    expect(await w.search("dam agents")).toMatchObject({
      kind: "refuse",
      reason: "denied",
    });
    expect(w.repo.inserts).toBe(1);

    void w.search("dam agents");
    await flushMicrotasks();
    expect(w.repo.inserts).toBe(2);
  });

  // TEST_SCENARIO: a deny that a waiting call received is used up by that call, so it does not also refuse the next call with the same query without asking.
  it("does not carry a deny that a waiting call received over to the next call", async () => {
    const w = world();
    const inflight = w.search("dam agents");
    await flushMicrotasks();
    w.answer("deny_once");
    await inflight;

    void w.search("dam agents");
    await flushMicrotasks();
    expect(w.repo.inserts).toBe(2);
  });

  // TEST_SCENARIO: two calls with the same query wait on one approval. One approve once runs one search: the first call is allowed, the second is told the search still waits, and its next call asks the owner again. An always allow lets both through, because it is a rule and not one answer.
  it("lets one approve once run one of two calls that waited together", async () => {
    const w = world();
    const first = w.search("dam agents");
    await flushMicrotasks();
    const second = w.search("dam agents");
    await flushMicrotasks();
    expect(w.repo.inserts).toBe(1);

    w.answer("allow_once");

    expect([await first, await second].map((o) => o.kind).sort()).toEqual([
      "allow",
      "waiting",
    ]);

    const always = world();
    const a = always.search("dam agents");
    await flushMicrotasks();
    const b = always.search("dam agents");
    await flushMicrotasks();
    always.answer("allow");
    expect([await a, await b].map((o) => o.kind)).toEqual(["allow", "allow"]);
  });

  // TEST_SCENARIO: a call that joins a waiting approval sends no second in-session prompt, so an owner who takes a while does not get the same prompt again each time the agent calls again.
  it("sends the in-session prompt once for an approval that calls keep joining", async () => {
    const w = world();
    const first = w.search("dam agents");
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    await first;
    void w.search("dam agents");
    await flushMicrotasks();

    expect(
      w.bus.publishes.filter((p) => p.channel === "inject:agent-1"),
    ).toHaveLength(1);
  });

  // TEST_SCENARIO: an approve once is good until its approval's expiry and no longer: a call after the hold window files a new approval.
  it("does not use an approve once after its approval's expiry", async () => {
    const w = world({ outlivesClient: false });
    const first = w.search("dam agents");
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    await first;
    w.answer("allow_once");

    await vi.advanceTimersByTimeAsync(HOLD_SECONDS * 1000);

    void w.search("dam agents");
    await flushMicrotasks();
    expect(w.repo.inserts).toBe(2);
  });

  // TEST_SCENARIO: nobody answers within the hold window while a call waits. The call that waits at the expiry is refused as expired.
  it("refuses a search whose approval expires while a call waits", async () => {
    const w = world();
    const first = w.search("dam agents");
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    await first;

    await vi.advanceTimersByTimeAsync(HOLD_SECONDS * 1000 - WAIT_MS - 1_000);
    const last = w.search("dam agents");
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(await last).toMatchObject({ kind: "refuse", reason: "expired" });
  });

  // TEST_SCENARIO: the agent's tool call goes away while it waits. The wait ends and the approval stays open for the owner and for a later call.
  it("leaves the approval open when the tool call goes away", async () => {
    const w = world();
    const caller = new AbortController();
    const inflight = w.search("dam agents", caller.signal);
    await flushMicrotasks();

    caller.abort();

    expect(await inflight).toEqual({ kind: "waiting" });
    expect(w.repo.rows[0]!.status).toBe("pending");
  });

  // TEST_SCENARIO: a channel turn nobody attends and a scheduled run have no one to ask, so the search is refused at once, and the approval is left for the owner to set a rule from.
  it("refuses a search nobody attends at once", async () => {
    const channel = world({ channelTurn: true });
    expect(await channel.search("dam agents")).toMatchObject({
      kind: "refuse",
      reason: "unattended",
    });
    expect(channel.repo.rows).toHaveLength(1);

    const scheduled = world({ scheduled: true });
    expect(await scheduled.search("dam agents")).toMatchObject({
      kind: "refuse",
      reason: "unattended",
    });
  });

  // TEST_SCENARIO: a query can hold private data, so no security log line of a platform search carries the query or a hash of it, on any path: a rule, a hold, a capped wait.
  it("never writes the query to the security log", async () => {
    const log = vi.spyOn(securityLogModule, "securityLog");
    await world({ rule: "allow" }).search("a very private query");
    const w = world();
    const inflight = w.search("a very private query");
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    await inflight;

    expect(log.mock.calls.length).toBeGreaterThanOrEqual(3);
    const written = JSON.stringify(log.mock.calls);
    expect(written).not.toContain("a very private query");
    expect(written).not.toContain(
      (w.repo.rows[0]!.payload as { key: string }).key,
    );
    expect(
      log.mock.calls.map(([, event, fields]) => [event, fields.surface]),
    ).toEqual([
      ["web_search.decision", "mcp"],
      ["web_search.hold", "mcp"],
      ["web_search.hold", "mcp"],
    ]);
  });
});

// TEST_SCENARIO: the Agent is a sub-agent of builder. A search its own rule allows still needs builder's rule to allow it, or the owner's answer for both.
describe("the hold of a sub-agent's search", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("asks the owner for both when the parent's rule does not allow it", async () => {
    const w = world({ rule: "allow", parentRules: [null] });
    const inflight = w.search("dam agents");
    await flushMicrotasks();
    expect(w.repo.rows[0]!.payload).toMatchObject({ parentAgentId: "builder" });
    expect(w.bus.publishes[0]!.payload).toContain(
      "For this agent and its parent: Web search: dam agents",
    );
    w.answer("allow_once");
    expect(await inflight).toEqual({ kind: "allow", released: true });
  });

  it("asks for the sub-agent alone when the parent's rule allows it", async () => {
    const w = world({ parentRules: ["allow"] });
    const inflight = w.search("dam agents");
    await flushMicrotasks();
    expect(w.repo.rows[0]!.payload).not.toHaveProperty("parentAgentId");
    w.answer("allow_once");
    expect(await inflight).toEqual({ kind: "allow", released: true });
  });

  it("is refused at once by the parent's deny, and asks nobody", async () => {
    const w = world({ rule: "allow", parentRules: ["deny"] });
    expect(await w.search("dam agents")).toMatchObject({
      kind: "refuse",
      reason: "parent",
    });
    expect(w.repo.inserts).toBe(0);
  });

  it.each<[string, Rule]>([
    ["starts to deny it", "deny"],
    ["stops allowing it", null],
  ])(
    "is refused although the owner allowed it, when the parent's rule %s meanwhile",
    async (_name, now) => {
      const w = world({ parentRules: ["allow", now] });
      const inflight = w.search("dam agents");
      await flushMicrotasks();
      w.answer("allow");
      expect(await inflight).toMatchObject({
        kind: "refuse",
        reason: "parent",
      });
    },
  );

  it("does not run on an allow once given for the sub-agent alone", async () => {
    const w = world({ outlivesClient: true, parentRules: ["allow", null] });
    const first = w.search("dam agents");
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    expect(await first).toEqual({ kind: "waiting" });
    w.answer("allow_once");

    const second = w.search("dam agents");
    await flushMicrotasks();
    expect(w.repo.rows).toHaveLength(2);
    expect(w.repo.rows[1]!.payload).toMatchObject({ parentAgentId: "builder" });
    w.answer("deny_once");
    expect(await second).toMatchObject({ kind: "refuse", reason: "denied" });
  });
});
