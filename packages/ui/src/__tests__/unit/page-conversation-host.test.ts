// TEST_OVERVIEW: The app serves a page's conversation calls. A page names a conversation only by a name: the server says which Session that is for the page and its owner, and the app follows that Session alone, started from the metadata the server chose when there is none yet. The page reads only what pageEvents lets through, first as the open answer and then as events, pages back only with a cursor the app gave it, and closing a conversation or the page stops following without stopping the reply. The app also refuses feature-off from the owner's flag itself, and not-sealed for a document rendered without the seal, before it asks the server.
import {
  ARTIFACT_CONVERSATION_EVENT_TYPE,
  ARTIFACT_CONVERSATION_TYPE,
  ARTIFACT_PROMPT_MAX_LENGTH,
  type ArtifactConversationEventMessage,
  artifactConversationMessageSchema,
  type ArtifactListConversationsResult,
  type ArtifactOpenConversationResult,
  type FeatureFlags,
  pageConversationNameSchema,
} from "api-server-api";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { withConversationFeature } from "../../modules/artifacts/lib/conversation-feature.js";
import {
  type ConversationServer,
  createPageConversationHost,
  type WaitingApproval,
} from "../../modules/artifacts/lib/page-conversation-host.js";
import type {
  PageFollow,
  PageFollowers,
} from "../../modules/artifacts/lib/page-followers.js";
import { forShownDocument } from "../../modules/artifacts/lib/sealed-document.js";
import type {
  FollowerSnapshot,
  FollowTarget,
} from "../../modules/sessions/lib/session-follower.js";
import type { Message } from "../../types.js";

const WITHHELD = "WITHHELD-7599";

const MAIN = pageConversationNameSchema.parse("main");

const START = {
  platform: {
    type: "page_conversation" as const,
    threadTs: "page-conversation:art-1:main:ada-sub",
    customTitle: "Board · chat · main",
    model: "claude-haiku",
  },
};

function call(fields: Record<string, unknown>) {
  return artifactConversationMessageSchema.parse({
    type: ARTIFACT_CONVERSATION_TYPE,
    id: "1",
    conversation: "main",
    ...fields,
  });
}

function snapshotOf(extra: Partial<FollowerSnapshot> = {}): FollowerSnapshot {
  return {
    messages: [],
    queue: [],
    turnRunning: false,
    turnFailed: false,
    sessionId: "s-1",
    waitingApproval: false,
    status: "live",
    ...extra,
  };
}

const said = (id: string, text: string): Message => ({
  id,
  role: "user",
  parts: [{ kind: "text", text }],
  streaming: false,
});

const replied = (id: string, text: string, streaming = false): Message => ({
  id,
  role: "assistant",
  parts: [
    { kind: "thought", text: `${WITHHELD} thinking` },
    { kind: "text", text },
  ],
  streaming,
});

const olderMarker = (before: string): Message => ({
  id: `older-${before}`,
  role: "assistant",
  parts: [],
  streaming: false,
  notice: true,
  loadOlderBefore: before,
});

function fakeFollower(ready: Promise<void>, initial: FollowerSnapshot) {
  let current = initial;
  return {
    ready,
    snapshot: () => current,
    send: vi.fn((_text: string) =>
      Promise.resolve({ promptId: "p-1", queued: true }),
    ),
    stop: vi.fn(() => Promise.resolve()),
    loadOlder: vi.fn((_before: string) =>
      Promise.resolve([said("u0", "first")]),
    ),
    close: vi.fn(),
    become: (next: Partial<FollowerSnapshot>) => {
      current = { ...current, ...next };
      return current;
    },
  };
}

interface Followed {
  target: FollowTarget;
  follower: ReturnType<typeof fakeFollower>;
  change: (next: Partial<FollowerSnapshot>) => void;
}

function world(opened?: ArtifactOpenConversationResult) {
  const followed: Followed[] = [];
  let ready: Promise<void> = Promise.resolve();
  let initial = snapshotOf();
  const follow = vi.fn(
    (
      target: FollowTarget,
      onChange: (s: FollowerSnapshot) => void,
    ): PageFollow => {
      const follower = fakeFollower(ready, initial);
      followed.push({
        target,
        follower,
        change: (next) => onChange(follower.become(next)),
      });
      return { ok: true, follower };
    },
  );
  const followers = { follow, closeAll: vi.fn() } satisfies PageFollowers;
  const server = {
    open: vi.fn((): Promise<ArtifactOpenConversationResult> =>
      Promise.resolve(
        opened ?? { ok: true, agentId: "agent-1", sessionId: "s-1" },
      ),
    ),
    list: vi.fn(() =>
      Promise.resolve<ArtifactListConversationsResult>({
        ok: true,
        agentId: "agent-1",
        conversations: [
          {
            name: MAIN,
            sessionId: "s-1",
            updatedAt: "2026-12-17T08:00Z",
            title: "Is the board green?",
          },
        ],
      }),
    ),
  } satisfies ConversationServer;
  const pushed: ArtifactConversationEventMessage[] = [];
  const waiting: (readonly WaitingApproval[])[] = [];
  const host = createPageConversationHost({
    server,
    followers,
    push: (event) => pushed.push(event),
    onWaiting: (w) => waiting.push(w),
  });
  return {
    host,
    server,
    followers,
    followed,
    pushed,
    waiting,
    startWith: (snapshot: Partial<FollowerSnapshot>) => {
      initial = snapshotOf(snapshot);
    },
    failFirstLoad: () => {
      ready = Promise.reject(new Error("load failed"));
      ready.catch(() => {});
    },
    holdFirstLoad: () => {
      let done = () => {};
      ready = new Promise<void>((resolve) => {
        done = resolve;
      });
      return () => done();
    },
  };
}

describe("which Session a page's conversation follows", () => {
  // TEST_SCENARIO: page code is untrusted and may post any field. The app reads the call through the contract, asks the server for the conversation by its name alone, and follows the Session the server names, never one the page named.
  it("follows only the Session the server names for the page's name", async () => {
    const w = world();
    await w.host.serve(
      call({
        op: "open",
        sessionId: "s-evil",
        agentId: "agent-evil",
        start: { platform: { threadTs: "someone-else" } },
      }),
    );
    expect(w.server.open).toHaveBeenCalledExactlyOnceWith("main");
    expect(w.followed.map((f) => f.target)).toEqual([
      { agentId: "agent-1", sessionId: "s-1" },
    ]);
  });

  // TEST_SCENARIO: a conversation that has no Session yet is started by its first message from the metadata the server chose, so the page cannot shape the key, the title or the model; until then it reads as empty and idle.
  it("starts a new conversation only from the server's metadata", async () => {
    const w = world({
      ok: true,
      agentId: "agent-1",
      sessionId: null,
      start: START,
    });
    w.startWith({ sessionId: null, status: "unstarted" });
    const answer = await w.host.serve(call({ op: "open" }));
    expect(w.followed[0]?.target).toEqual({
      agentId: "agent-1",
      sessionId: null,
      start: START,
    });
    expect(answer).toEqual({
      ok: true,
      messages: [],
      steps: [],
      queue: [],
      state: "idle",
      older: null,
    });
  });

  // TEST_SCENARIO: the server refuses, for example because the page's agent is gone; the page gets that reason, nothing is followed, and a later call asks the server again.
  it("passes the server's refusal on and follows nothing", async () => {
    const w = world({ ok: false, reason: "agent-gone" });
    await expect(w.host.serve(call({ op: "open" }))).resolves.toEqual({
      ok: false,
      reason: "agent-gone",
    });
    expect(w.followers.follow).not.toHaveBeenCalled();
    await w.host.serve(call({ op: "open" }));
    expect(w.server.open).toHaveBeenCalledTimes(2);
  });

  // TEST_SCENARIO: a page that opens names in a loop gets at most eight conversations, those still opening included; the ninth is refused at once and the server is not asked.
  it("refuses a ninth conversation without asking the server", async () => {
    const w = world();
    const opens = Array.from({ length: 8 }, (_, i) =>
      w.host.serve(call({ op: "open", conversation: `c${String(i)}` })),
    );
    await expect(
      w.host.serve(call({ op: "open", conversation: "c8" })),
    ).resolves.toEqual({ ok: false, reason: "too-many-open" });
    await Promise.all(opens);
    expect(w.server.open).toHaveBeenCalledTimes(8);
  });

  // TEST_SCENARIO: a page opens and closes names in a loop while the server still looks them up. A closed conversation keeps its place until its lookup settles, so at most eight lookups run at once, and a conversation the page closed is never followed.
  it("keeps a closed conversation's place until its lookup settles", async () => {
    const w = world();
    const answers: (() => void)[] = [];
    w.server.open.mockImplementation(
      () =>
        new Promise<ArtifactOpenConversationResult>((resolve) =>
          answers.push(() =>
            resolve({ ok: true, agentId: "agent-1", sessionId: "s-1" }),
          ),
        ),
    );
    const calls: Promise<unknown>[] = [];
    for (let i = 0; i < 9; i += 1) {
      const conversation = `c${String(i)}`;
      calls.push(w.host.serve(call({ op: "open", conversation })));
      calls.push(w.host.serve(call({ op: "close", conversation })));
    }
    await Promise.resolve();
    expect(w.server.open).toHaveBeenCalledTimes(8);
    await expect(calls[16]).resolves.toEqual({
      ok: false,
      reason: "too-many-open",
    });
    for (const answer of answers) answer();
    await Promise.all(calls);
    expect(w.followers.follow).not.toHaveBeenCalled();
    void w.host.serve(call({ op: "open", conversation: "after" }));
    await vi.waitFor(() => expect(w.server.open).toHaveBeenCalledTimes(9));
  });

  // TEST_SCENARIO: an unexpected failure while serving a call is answered agent-unreachable, and the conversation is dropped, so the next call on that name looks it up again instead of finding a broken one.
  it("drops a conversation whose call failed", async () => {
    const w = world();
    w.startWith({ messages: [said("u1", "Hello")] });
    await w.host.serve(call({ op: "open" }));
    const broken = w.followed[0];
    if (broken === undefined) throw new Error("no follower");
    broken.follower.snapshot = () => {
      throw new Error("broken");
    };
    await expect(w.host.serve(call({ op: "open" }))).resolves.toEqual({
      ok: false,
      reason: "agent-unreachable",
    });
    await vi.waitFor(() => expect(broken.follower.close).toHaveBeenCalled());
    await w.host.serve(call({ op: "open" }));
    expect(w.server.open).toHaveBeenCalledTimes(2);
  });

  // TEST_SCENARIO: the lookup of a conversation fails outright, as when the call to the server throws before it is sent. The page is told agent-unreachable, and dropping that conversation or the whole document leaves no promise rejected with nobody to hear it.
  it("leaves no rejection unheard when a lookup fails", async () => {
    const unheard: unknown[] = [];
    const hear = (reason: unknown) => unheard.push(reason);
    process.on("unhandledRejection", hear);
    try {
      const w = world();
      w.server.open.mockImplementation(() => {
        throw new Error("the call never left");
      });
      await expect(w.host.serve(call({ op: "open" }))).resolves.toEqual({
        ok: false,
        reason: "agent-unreachable",
      });
      await w.host.serve(call({ op: "close" }));
      w.host.closeAll();
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unheard).toEqual([]);
    } finally {
      process.off("unhandledRejection", hear);
    }
  });

  // TEST_SCENARIO: the agent cannot be reached for the first load; the page is told agent-unreachable and the follower is closed, so no socket stays open for it.
  it("closes the follower when its first load fails", async () => {
    const w = world();
    w.failFirstLoad();
    await expect(w.host.serve(call({ op: "open" }))).resolves.toEqual({
      ok: false,
      reason: "agent-unreachable",
    });
    expect(w.followed[0]?.follower.close).toHaveBeenCalledOnce();
  });
});

describe("what a page reads of its conversation", () => {
  // TEST_SCENARIO: the open answer is the conversation as pageEvents gives it, and every later change of the Session reaches the page as an event that names its conversation; a change before the page was told is not pushed, and no thought ever reaches the page.
  it("answers open through pageEvents and pushes each change after it", async () => {
    const w = world();
    w.startWith({ messages: [said("u1", "Hello")] });
    const loaded = w.holdFirstLoad();
    const first = w.host.serve(call({ op: "open" }));
    await vi.waitFor(() => expect(w.followed).toHaveLength(1));
    w.followed[0]?.change({ turnRunning: true });
    expect(w.pushed).toEqual([]);
    loaded();
    const answer = await first;
    expect(answer).toMatchObject({
      ok: true,
      messages: [{ id: "u1", role: "user", text: "Hello" }],
    });
    w.followed[0]?.change({
      messages: [said("u1", "Hello"), replied("a1", "Hi", true)],
      turnRunning: true,
    });
    w.followed[0]?.change({
      messages: [said("u1", "Hello"), replied("a1", "Hi there")],
      turnRunning: false,
    });
    expect(w.pushed).toEqual([
      {
        type: ARTIFACT_CONVERSATION_EVENT_TYPE,
        conversation: "main",
        kind: "message",
        message: {
          id: "a1",
          role: "agent",
          text: "Hi",
          streaming: true,
          at: null,
        },
      },
      {
        type: ARTIFACT_CONVERSATION_EVENT_TYPE,
        conversation: "main",
        kind: "message",
        message: {
          id: "a1",
          role: "agent",
          text: "Hi there",
          streaming: false,
          at: null,
        },
      },
      {
        type: ARTIFACT_CONVERSATION_EVENT_TYPE,
        conversation: "main",
        kind: "state",
        state: "idle",
      },
    ]);
    expect(JSON.stringify([answer, w.pushed])).not.toContain(WITHHELD);
  });

  // TEST_SCENARIO: a page asks twice for the page of history before one cursor, as a double click on "load earlier" does; the app loads that page once and answers both, and a cursor it has used is not used again.
  it("loads a page of history once per cursor", async () => {
    const w = world();
    w.startWith({ messages: [olderMarker("cur-1"), said("u1", "Hello")] });
    await w.host.serve(call({ op: "open" }));
    const [first, second] = await Promise.all([
      w.host.serve(call({ op: "history", before: "cur-1" })),
      w.host.serve(call({ op: "history", before: "cur-1" })),
    ]);
    expect(first).toEqual(second);
    expect(first).toMatchObject({ ok: true, older: null });
    expect(w.followed[0]?.follower.loadOlder).toHaveBeenCalledOnce();
    await expect(
      w.host.serve(call({ op: "history", before: "cur-1" })),
    ).resolves.toEqual({ ok: false, reason: "invalid-request" });
  });

  // TEST_SCENARIO: a page pages back only with a cursor that an answer of the app gave it; any other cursor is refused without a load.
  it("pages back only with a cursor the app gave", async () => {
    const w = world();
    w.startWith({ messages: [olderMarker("cur-1"), said("u1", "Hello")] });
    const opened = await w.host.serve(call({ op: "open" }));
    expect(opened).toMatchObject({ older: "cur-1" });
    await expect(
      w.host.serve(call({ op: "history", before: "cur-forged" })),
    ).resolves.toEqual({ ok: false, reason: "invalid-request" });
    expect(w.followed[0]?.follower.loadOlder).not.toHaveBeenCalled();
    await expect(
      w.host.serve(call({ op: "history", before: "cur-1" })),
    ).resolves.toEqual({
      ok: true,
      messages: [
        { id: "u0", role: "user", text: "first", streaming: false, at: null },
      ],
      steps: [],
      older: null,
    });
  });

  // TEST_SCENARIO: list gives the page each conversation's name, the title its first message gave it and when it changed, so the page shows a list a person reads, never the Session behind it.
  it("lists names, titles and times only", async () => {
    const w = world();
    await expect(w.host.serve(call({ op: "list" }))).resolves.toEqual({
      ok: true,
      conversations: [
        {
          name: "main",
          updatedAt: "2026-12-17T08:00Z",
          title: "Is the board green?",
        },
      ],
    });
  });
});

describe("sending, stopping and closing", () => {
  // TEST_SCENARIO: a message goes through the follower as the owner's chat prompt, and the page gets its prompt id and whether it waits; a page that sends before it opened gets no events, as it was never told the conversation.
  it("sends through the follower, also before open", async () => {
    const w = world();
    await expect(
      w.host.serve(call({ op: "send", text: "Why did revenue drop?" })),
    ).resolves.toEqual({ ok: true, promptId: "p-1", queued: true });
    expect(w.followed[0]?.follower.send).toHaveBeenCalledExactlyOnceWith(
      "Why did revenue drop?",
    );
    w.followed[0]?.change({ turnRunning: true });
    expect(w.pushed).toEqual([]);
  });

  // TEST_SCENARIO: the model call is refused by a spend limit; the page is told spend-limit, not a generic failure.
  it("tells a spend refusal as spend-limit", async () => {
    const w = world();
    await w.host.serve(call({ op: "open" }));
    w.followed[0]?.follower.send.mockRejectedValueOnce(
      new Error("Spend quota exceeded for this agent"),
    );
    await expect(
      w.host.serve(call({ op: "send", text: "Go" })),
    ).resolves.toEqual({ ok: false, reason: "spend-limit" });
  });

  // TEST_SCENARIO: the page closes a conversation while its reply runs; the app stops following it and never cancels the turn, and later changes are not pushed.
  it("closes without stopping the reply", async () => {
    const w = world();
    await w.host.serve(call({ op: "open" }));
    await expect(w.host.serve(call({ op: "close" }))).resolves.toEqual({
      ok: true,
    });
    const only = w.followed[0];
    expect(only?.follower.close).toHaveBeenCalledOnce();
    expect(only?.follower.stop).not.toHaveBeenCalled();
    only?.change({ turnRunning: true });
    expect(w.pushed).toEqual([]);
  });

  // TEST_SCENARIO: the frame goes or shows another version; every follower closes, none is stopped, and the approval notice clears.
  it("closes every follower when the frame goes", async () => {
    const w = world();
    await w.host.serve(call({ op: "open", conversation: "a" }));
    await w.host.serve(call({ op: "open", conversation: "b" }));
    w.host.closeAll();
    await Promise.resolve();
    expect(w.followers.closeAll).toHaveBeenCalledOnce();
    for (const f of w.followed) {
      expect(f.follower.close).toHaveBeenCalled();
      expect(f.follower.stop).not.toHaveBeenCalled();
    }
    expect(w.waiting[w.waiting.length - 1]).toEqual([]);
  });

  // TEST_SCENARIO: page code closes its conversation while a reply waits for the owner's approval, as if to hide the notice. The app keeps watching that Session, without a word to the page, and the notice stays until the wait ends; then the follower closes.
  it("keeps the approval notice of a closed conversation until the wait ends", async () => {
    const w = world();
    await w.host.serve(call({ op: "open" }));
    const only = w.followed[0];
    only?.change({ waitingApproval: true });
    await w.host.serve(call({ op: "close" }));
    const told = w.pushed.length;
    expect(w.waiting[w.waiting.length - 1]).toEqual([
      { agentId: "agent-1", sessionId: "s-1" },
    ]);
    expect(only?.follower.close).not.toHaveBeenCalled();
    only?.change({ waitingApproval: false, turnRunning: true });
    expect(w.waiting[w.waiting.length - 1]).toEqual([]);
    await vi.waitFor(() => expect(only?.follower.close).toHaveBeenCalled());
    expect(w.pushed).toHaveLength(told);
  });

  // TEST_SCENARIO: a step of the reply waits for the owner's approval; the app hears which Session waits, for the notice outside the page, and hears again when the wait ends.
  it("reports a waiting approval with its Session", async () => {
    const w = world();
    await w.host.serve(call({ op: "open" }));
    w.followed[0]?.change({ waitingApproval: true });
    w.followed[0]?.change({ waitingApproval: false });
    expect(w.waiting).toEqual([[{ agentId: "agent-1", sessionId: "s-1" }], []]);
  });
});

describe("the page conversations feature", () => {
  const server = {
    open: vi.fn((): Promise<ArtifactOpenConversationResult> =>
      Promise.resolve({ ok: true, agentId: "agent-1", sessionId: "s-1" }),
    ),
    list: vi.fn(() =>
      Promise.resolve<ArtifactListConversationsResult>({
        ok: true,
        agentId: "agent-1",
        conversations: [],
      }),
    ),
  };
  const flags = (on: Partial<FeatureFlags>) => () =>
    Promise.resolve({ ...on } as FeatureFlags);

  beforeEach(() => vi.clearAllMocks());

  // TEST_SCENARIO: in the app the viewer is the page's owner, so with the feature off the page is told feature-off at once and the server is not asked; sealing is not this rule's, so a sealing flag changes nothing here.
  it.each([
    [{}],
    [{ "sealed-artifacts": true }],
    [{ "page-conversations": false, "sealed-artifacts": true }],
  ] as const)("refuses with %j as feature-off", async (on) => {
    const offered = withConversationFeature(server, flags(on));
    const reason = "feature-off";
    await expect(offered.open(MAIN)).resolves.toEqual({ ok: false, reason });
    await expect(offered.list()).resolves.toEqual({ ok: false, reason });
    expect(server.open).not.toHaveBeenCalled();
    expect(server.list).not.toHaveBeenCalled();
  });

  // TEST_SCENARIO: with the feature on the server is asked, also with the sealing flag off, since the shown document alone decides sealing; flags that cannot be read are told agent-unreachable, which the page may try again.
  it("asks the server with the feature on, and refuses unread flags", async () => {
    await withConversationFeature(
      server,
      flags({ "page-conversations": true, "sealed-artifacts": false }),
    ).open(MAIN);
    expect(server.open).toHaveBeenCalledExactlyOnceWith(MAIN);
    await expect(
      withConversationFeature(server, () =>
        Promise.reject(new Error("offline")),
      ).open(MAIN),
    ).resolves.toEqual({ ok: false, reason: "agent-unreachable" });
  });
});

describe("the document on screen", () => {
  // TEST_SCENARIO: the shown document was rendered without the seal; its calls are refused not-sealed and the server is never asked, while a sealed document's calls go through.
  it("refuses a document rendered unsealed before the server", async () => {
    const server = {
      open: vi.fn(() =>
        Promise.resolve<ArtifactOpenConversationResult>({
          ok: true,
          agentId: "agent-1",
          sessionId: "s-1",
        }),
      ),
      list: vi.fn(() =>
        Promise.resolve<ArtifactListConversationsResult>({
          ok: true,
          agentId: "agent-1",
          conversations: [],
        }),
      ),
    };
    const unsealed = forShownDocument(server, false);
    await expect(unsealed.open(MAIN)).resolves.toEqual({
      ok: false,
      reason: "not-sealed",
    });
    await expect(unsealed.list()).resolves.toEqual({
      ok: false,
      reason: "not-sealed",
    });
    expect(server.open).not.toHaveBeenCalled();
    expect(server.list).not.toHaveBeenCalled();
    await forShownDocument(server, true).open(MAIN);
    expect(server.open).toHaveBeenCalledOnce();
  });
});

describe("reading a page's call", () => {
  it.each([
    { op: "open", conversation: "a b" },
    { op: "open", conversation: "x".repeat(65) },
    { op: "send", text: "   " },
    { op: "send", text: "x".repeat(ARTIFACT_PROMPT_MAX_LENGTH + 1) },
    { op: "history" },
    { op: "delete" },
  ])("refuses a call the contract does not allow: %j", (fields) => {
    expect(
      artifactConversationMessageSchema.safeParse({
        type: ARTIFACT_CONVERSATION_TYPE,
        id: "1",
        conversation: "main",
        ...fields,
      }).success,
    ).toBe(false);
  });
});
