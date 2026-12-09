// TEST_OVERVIEW: what the web search decision does with a query that looks like it holds personal data or a secret. Such a search never runs on the agent's "always allow" rule: it waits for the owner as an approval that records the kinds found and where, and that offers the once answers only. A deny rule still refuses it, and a run nobody attends is refused at once with a text that names the kinds and not the data. A query the inspector could not check is refused, never run unchecked. A query with nothing found follows the rule as before. The security log names the kinds and never the query or the data.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPlatformSearchHold } from "../../modules/approvals/services/platform-search-hold.js";
import { createPatternQueryInspector } from "../../modules/approvals/services/query-inspector.js";
import type { QueryInspector } from "../../modules/approvals/services/web-search-hold.js";
import * as securityLogModule from "../../core/security-log.js";
import {
  makeFakeApprovalsBus,
  makeFakeApprovalsRepo,
} from "../helpers/approvals-fakes.js";

const WAIT_MS = 4_000;
const FLAGGED = "who is jana.novak@example.com";
const CLEAN = "dam agents release notes";

interface WorldOptions {
  rule?: "allow" | "deny" | null;
  openChild?: boolean;
  scheduled?: boolean;
  channelTurn?: boolean;
  inspector?: QueryInspector;
}

function world(options: WorldOptions = {}) {
  const repo = makeFakeApprovalsRepo();
  const bus = makeFakeApprovalsBus();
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
    holdSeconds: 30,
    allowOnceOutlivesClient: async () => false,
    rules: { verdictOf: async () => options.rule ?? null },
    sessions: { isScheduled: async () => options.scheduled === true },
    inspector: options.inspector ?? createPatternQueryInspector(),
  });
  const search = (query: string) =>
    hold.decide({
      agentId: "agent-1",
      identity: {
        ownerSub: "user-1",
        agentId: "agent-1",
        ...(options.openChild
          ? { own: { mode: "open" as const, parentAgentId: "parent-1" } }
          : {}),
      },
      query,
      sessionId: "session-1",
      waitMs: WAIT_MS,
      signal: new AbortController().signal,
    });
  const answer = (verdict: "allow_once" | "deny_once") => {
    const row = repo.rows.at(-1)!;
    repo.resolve(row.id, verdict);
    bus.fire(`approval:${row.id}`, "");
  };
  return { repo, bus, search, answer };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

describe("a web search whose query looks sensitive", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // TEST_SCENARIO: the owner chose "always allow", and the agent then writes a query with an email address in it. The rule must not send that query out: the search waits as an approval that records the kind and the place of the find, and it runs only after the owner's approve once.
  it("holds a flagged search although the rule allows search", async () => {
    const w = world({ rule: "allow" });
    const inflight = w.search(FLAGGED);
    await flushMicrotasks();

    expect(w.repo.rows).toHaveLength(1);
    expect(w.repo.rows[0]!.payload).toMatchObject({
      kind: "web_search",
      query: FLAGGED,
      platform: true,
      flagged: {
        kinds: ["email"],
        spans: [{ kind: "email", start: 7, end: 29 }],
      },
    });

    w.answer("allow_once");
    expect(await inflight).toEqual({ kind: "allow", released: true });
  });

  // TEST_SCENARIO: with the same "always allow" rule, a query with nothing found runs at once and files no approval, as before the check existed.
  it("lets a clean search run on the allow rule", async () => {
    const w = world({ rule: "allow" });
    expect(await w.search(CLEAN)).toEqual({ kind: "allow", released: false });
    expect(w.repo.inserts).toBe(0);
  });

  // TEST_SCENARIO: an agent with no rule asks about a flagged query as it asks about any query, and the approval carries what was found. The owner's deny refuses it.
  it("records the find on the approval of an agent with no rule", async () => {
    const w = world();
    const inflight = w.search(FLAGGED);
    await flushMicrotasks();
    expect(w.repo.rows[0]!.payload).toMatchObject({
      flagged: { kinds: ["email"] },
    });
    w.answer("deny_once");
    expect(await inflight).toMatchObject({ kind: "refuse", reason: "denied" });
  });

  // TEST_SCENARIO: a deny rule refuses every search, flagged or not, without asking the inspector's opinion of the owner's choice: no approval is filed.
  it("refuses a flagged search by the deny rule", async () => {
    const inspect = vi.fn(createPatternQueryInspector().inspect);
    const w = world({ rule: "deny", inspector: { inspect } });
    expect(await w.search(FLAGGED)).toMatchObject({
      kind: "refuse",
      reason: "rule",
    });
    expect(w.repo.inserts).toBe(0);
    expect(inspect).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: the in-session prompt of a flagged search names the kind found and offers allow once and deny once only, so an attached client such as the CLI cannot write a rule from it. A clean search keeps the rule options.
  it("prompts with once options only", async () => {
    const w = world();
    void w.search(FLAGGED);
    await flushMicrotasks();
    const frame = JSON.parse(w.bus.publishes[0]!.payload) as {
      params: {
        options: { kind: string }[];
        toolCall: { title: string };
      };
    };
    expect(frame.params.options.map((option) => option.kind)).toEqual([
      "allow_once",
      "reject_once",
    ]);
    expect(frame.params.toolCall.title).toBe(
      `Web search that looks like it holds an email address: ${FLAGGED}`,
    );

    const clean = world();
    void clean.search(CLEAN);
    await flushMicrotasks();
    expect(clean.bus.publishes[0]!.payload).toContain("allow_always");
  });

  // TEST_SCENARIO: a scheduled run and a channel turn nobody attends cannot ask the owner. Their flagged search is refused at once even on an "always allow" rule, the approval is left for the owner to see, and the text the agent reads names the kind found, not the address, and does not tell it to ask for "always allow", which would not help.
  it("refuses a flagged search of a run nobody attends", async () => {
    for (const unattended of [{ scheduled: true }, { channelTurn: true }]) {
      const w = world({ rule: "allow", ...unattended });
      const outcome = await w.search(FLAGGED);
      expect(outcome).toMatchObject({
        kind: "refuse",
        reason: "sensitive",
        flagged: ["email"],
      });
      const { text } = outcome as { text: string };
      expect(text).toContain("looks like it holds an email address");
      expect(text).not.toContain("jana.novak");
      expect(text).not.toContain("Always allow");
      expect(w.repo.rows).toHaveLength(1);
      expect(w.repo.rows[0]!.payload).toMatchObject({
        flagged: { kinds: ["email"] },
      });
    }
  });

  // TEST_SCENARIO: a sub-agent in open mode cannot ask the owner. With an "always allow" rule its clean search runs, and its flagged search is refused with the text about sensitive data and files no approval. The log gives the flag as the reason, not a missing rule.
  it("refuses a flagged search of an open child", async () => {
    const log = vi.spyOn(securityLogModule, "securityLog");
    const w = world({ rule: "allow", openChild: true });
    expect(await w.search(CLEAN)).toEqual({ kind: "allow", released: false });
    expect(await w.search(FLAGGED)).toMatchObject({
      kind: "refuse",
      reason: "sensitive",
      flagged: ["email"],
    });
    expect(w.repo.inserts).toBe(0);
    expect(log.mock.calls.at(-1)![2]).toMatchObject({
      decision: "deny",
      reason: "flagged-open-child",
    });
  });

  // TEST_SCENARIO: an approve once given for a flagged query while no call waited is used by the agent's next call with the same query, as for any search. A third call asks again.
  it("uses an earlier approve once for the same flagged query", async () => {
    const w = world({ rule: "allow" });
    const first = w.search(FLAGGED);
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(WAIT_MS);
    expect(await first).toEqual({ kind: "waiting" });

    w.answer("allow_once");
    expect(await w.search(FLAGGED)).toEqual({ kind: "allow", released: true });

    void w.search(FLAGGED);
    await flushMicrotasks();
    expect(w.repo.rows).toHaveLength(2);
    expect(w.repo.rows[1]!.status).toBe("pending");
  });

  // TEST_SCENARIO: the inspector fails, as a classifier behind the port could. The search is refused with a text that asks for a retry, on an allow rule too, and no approval is filed: an unchecked query never leaves.
  it("refuses a search whose query could not be checked", async () => {
    const w = world({
      rule: "allow",
      inspector: { inspect: () => Promise.reject(new Error("down")) },
    });
    const outcome = await w.search(CLEAN);
    expect(outcome).toMatchObject({ kind: "refuse", reason: "unchecked" });
    expect((outcome as { text: string }).text).toContain("could not check");
    expect(w.repo.inserts).toBe(0);
  });

  // TEST_SCENARIO: a Messages search can carry a query of any length, and the check must not read one so long that it would hold up the api-server. Such a search is refused with a text that asks for a short query, and the inspector never sees it.
  it("refuses a query too long to check", async () => {
    const inspect = vi.fn(createPatternQueryInspector().inspect);
    const w = world({ rule: "allow", inspector: { inspect } });
    const outcome = await w.search("a".repeat(4001));
    expect(outcome).toMatchObject({ kind: "refuse", reason: "too-long" });
    expect((outcome as { text: string }).text).toContain("too long");
    expect(inspect).not.toHaveBeenCalled();
    expect(w.repo.inserts).toBe(0);
  });

  // TEST_SCENARIO: the inspector gets the whole query, also the part past what an approval shows, so a secret at the end of a long query is found. The approval then records the kind and has no place to mark.
  it("checks the part of the query that an approval does not show", async () => {
    const long = `${"word ".repeat(250)}jana.novak@example.com`;
    const w = world({ rule: "allow" });
    void w.search(long);
    await flushMicrotasks();
    expect(w.repo.rows[0]!.payload).toMatchObject({
      flagged: { kinds: ["email"], spans: [] },
    });
  });

  // TEST_SCENARIO: the security log says that a search was flagged and with which kinds, on the hold and on the refusal, and never holds the query or the address found in it.
  it("logs the kinds and never the data", async () => {
    const log = vi.spyOn(securityLogModule, "securityLog");
    const held = world({ rule: "allow" });
    void held.search(FLAGGED);
    await flushMicrotasks();
    await world({ rule: "allow", scheduled: true }).search(FLAGGED);

    const written = JSON.stringify(log.mock.calls);
    expect(written).not.toContain("jana.novak");
    expect(written).not.toContain("example.com");
    const flaggedLines = log.mock.calls.filter(
      ([, , fields]) =>
        (fields as { detail?: { flagged?: string[] } }).detail?.flagged?.[0] ===
        "email",
    );
    expect(flaggedLines.map(([, event]) => event)).toEqual(
      expect.arrayContaining(["web_search.hold", "web_search.decision"]),
    );
  });
});
