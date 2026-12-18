import { describe, expect, it } from "vitest";
import type { Session, SessionListQuery } from "agent-runtime-api";
import {
  composeSessionList,
  pageSessions,
  type SessionMetaLike,
} from "../../modules/acp/domain/session-list.js";

// TEST_OVERVIEW: the one session-list composition both read paths share — union, tombstones, every session listed as a chat, terminal pins, schema narrowing — and the filtered, newest-first pages cut from it.

function entry(meta: SessionMetaLike["meta"]): SessionMetaLike {
  return { meta, createdAt: "2026-08-27T10:00:00.000Z" };
}

const notTombstoned = () => false;
const notRunning = () => false;

describe("composeSessionList", () => {
  it("enriches a harness session from its store entry", () => {
    const out = composeSessionList(
      [{ sessionId: "s1", title: "t", updatedAt: "2026-08-27T11:00:00.000Z" }],
      { s1: entry({ mode: "chat", type: "schedule_cron", scheduleId: "sch" }) },
      { isTombstoned: notTombstoned, isRunning: () => true },
    );
    expect(out).toEqual([
      expect.objectContaining({
        sessionId: "s1",
        mode: "chat",
        type: "schedule_cron",
        scheduleId: "sch",
        title: "t",
        running: true,
      }),
    ]);
  });

  it("prefers a title the platform set over the harness's own", () => {
    const out = composeSessionList(
      [{ sessionId: "s1", title: "harness title", updatedAt: null }],
      {
        s1: entry({
          mode: "chat",
          title: "first prompt",
          customTitle: "Daily brief",
        }),
      },
      { isTombstoned: notTombstoned, isRunning: notRunning },
    );
    expect(out[0]?.title).toBe("Daily brief");
  });

  /** TEST_SCENARIO: The web UI's rename dialog prefills only a title that was
   * set explicitly and offers the automatic one as its placeholder, so each
   * listed Session says which title it shows and what the automatic one is. */
  it("tells an explicit title from the automatic one", () => {
    const out = composeSessionList(
      [
        { sessionId: "renamed", title: "harness title", updatedAt: null },
        { sessionId: "auto", title: "harness title", updatedAt: null },
        { sessionId: "harness-only", title: "terminal chat", updatedAt: null },
      ],
      {
        renamed: entry({
          mode: "chat",
          title: "first prompt",
          customTitle: "Daily brief",
        }),
        auto: entry({ mode: "chat", title: "first prompt" }),
        fresh: entry({ mode: "chat", title: "first prompt" }),
      },
      { isTombstoned: notTombstoned, isRunning: notRunning },
    );
    const byId = Object.fromEntries(out.map((s) => [s.sessionId, s]));
    expect(byId.renamed).toMatchObject({
      title: "Daily brief",
      customTitle: "Daily brief",
      autoTitle: "harness title",
    });
    expect(byId.auto).toMatchObject({
      title: "harness title",
      customTitle: null,
      autoTitle: "harness title",
    });
    expect(byId.fresh).toMatchObject({
      title: "first prompt",
      customTitle: null,
      autoTitle: "first prompt",
    });
    expect(byId["harness-only"]).toMatchObject({
      title: "terminal chat",
      customTitle: null,
      autoTitle: "terminal chat",
    });
  });

  /** TEST_SCENARIO: A page lists its chats by the start of the first message
   * the person typed. The harness's own title can sum up tool output, which a
   * page must never read, so the prompt's title is a field of its own that
   * never takes the harness's title, and a Session the store does not know
   * has none. */
  it("gives the first prompt's title apart from the harness's title", () => {
    const out = composeSessionList(
      [
        { sessionId: "listed", title: "harness title", updatedAt: null },
        { sessionId: "untitled", title: "harness title", updatedAt: null },
        { sessionId: "harness-only", title: "harness title", updatedAt: null },
      ],
      {
        listed: entry({
          mode: "chat",
          title: "first prompt",
          customTitle: "Board · chat · a1",
        }),
        untitled: entry({ mode: "chat" }),
        fresh: entry({ mode: "chat", title: "first prompt" }),
      },
      { isTombstoned: notTombstoned, isRunning: notRunning },
    );
    const byId = Object.fromEntries(out.map((s) => [s.sessionId, s]));
    expect(byId.listed?.promptTitle).toBe("first prompt");
    expect(byId.untitled?.promptTitle).toBeNull();
    expect(byId.fresh?.promptTitle).toBe("first prompt");
    expect(byId["harness-only"]?.promptTitle).toBeNull();
  });

  it("lists a store-only session with a null title", () => {
    const out = composeSessionList(
      [],
      { fresh: entry({ mode: "chat", type: "schedule_cron" }) },
      { isTombstoned: notTombstoned, isRunning: notRunning },
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ sessionId: "fresh", title: null });
  });

  /** TEST_SCENARIO: A session on a harness that is not running, such as Codex
   * beside a Claude Code agent's default, is listed from the store alone with
   * the harness, provider and model it runs on, and the title its first
   * prompt gave it. */
  it("lists a store-only session with its lease and remembered title", () => {
    const out = composeSessionList(
      [],
      {
        cx: entry({
          mode: "chat",
          harness: "codex",
          provider: "conn-b",
          model: "glm",
          title: "fix the build",
        }),
      },
      { isTombstoned: notTombstoned, isRunning: notRunning },
    );
    expect(out[0]).toMatchObject({
      title: "fix the build",
      harness: "codex",
      provider: "conn-b",
      model: "glm",
    });
  });

  // TEST_SCENARIO: the web terminal and its PTY are gone, so a Session it left behind, whether the store marked it terminal or only its harness lists it, opens as a chat.
  it("lists a terminal or harness-only session as a chat", () => {
    const out = composeSessionList(
      [{ sessionId: "tui" }],
      { term: entry({ mode: "terminal" }) },
      { isTombstoned: notTombstoned, isRunning: notRunning },
    );
    expect(out.map((s) => s.mode)).toEqual(["chat", "chat"]);
  });

  it("filters tombstoned sessions from both sources", () => {
    const out = composeSessionList(
      [{ sessionId: "gone" }],
      { gone: entry({}), alsoGone: entry({}) },
      { isTombstoned: () => true, isRunning: notRunning },
    );
    expect(out).toEqual([]);
  });

  it("falls back on an unknown stored mode or type", () => {
    const out = composeSessionList(
      [],
      { odd: entry({ mode: "vr", type: "channel_myspace" }) },
      { isTombstoned: notTombstoned, isRunning: notRunning },
    );
    expect(out[0]).toMatchObject({ mode: "chat", type: "regular" });
  });

  // TEST_SCENARIO: a harness that mints its own id for a terminal conversation lists it under that id; with a pin it must show as one row under the terminal Session id, carrying the harness title, so opening it resumes the conversation. A store entry left under the harness id by opening the duplicate row before must not come back as a row of its own.
  it("lists a pinned harness session once, under its terminal session", () => {
    const out = composeSessionList(
      [{ sessionId: "task-1", title: "kolik je 1+1?" }],
      {
        "term-1": entry({ mode: "terminal" }),
        "task-1": entry({ mode: "terminal" }),
      },
      {
        isTombstoned: notTombstoned,
        isRunning: notRunning,
        platformSessionOf: (id) => (id === "task-1" ? "term-1" : undefined),
      },
    );
    expect(out).toEqual([
      expect.objectContaining({
        sessionId: "term-1",
        mode: "chat",
        title: "kolik je 1+1?",
      }),
    ]);
  });

  // TEST_SCENARIO: deleting a terminal Session tombstones its platform id; the pinned harness conversation must disappear with it rather than resurface under the harness id.
  it("hides a pinned harness session whose terminal session was deleted", () => {
    const out = composeSessionList(
      [{ sessionId: "task-1", title: "t" }],
      { "term-1": entry({ mode: "terminal" }) },
      {
        isTombstoned: (id) => id === "term-1",
        isRunning: notRunning,
        platformSessionOf: (id) => (id === "task-1" ? "term-1" : undefined),
      },
    );
    expect(out).toEqual([]);
  });
});

function session(
  sessionId: string,
  updatedAt: string,
  extra: Partial<Session> = {},
): Session {
  return {
    sessionId,
    mode: "chat",
    type: "regular",
    createdAt: "2026-08-27T00:00:00.000Z",
    updatedAt,
    title: null,
    scheduleId: null,
    threadTs: null,
    seenAt: null,
    runStartedAt: null,
    runTotalMs: null,
    runCount: null,
    running: false,
    ...extra,
  };
}

describe("pageSessions", () => {
  // TEST_SCENARIO: Several sessions share one activity time, so a cursor on time alone would skip or repeat them; following nextCursor must return every session once, newest first.
  it("walks every session exactly once across pages, even on tied activity times", () => {
    const tie = "2026-08-27T12:00:00.000Z";
    const all = [
      session("c", tie),
      session("old", "2026-08-27T09:00:00.000Z"),
      session("a", tie),
      session("new", "2026-08-27T13:00:00.000Z"),
      session("b", tie),
    ];
    const seen: string[] = [];
    let query: SessionListQuery = { limit: 2 };
    for (;;) {
      const page = pageSessions(all, query);
      seen.push(...page.sessions.map((s) => s.sessionId));
      if (!page.nextCursor) break;
      query = { limit: 2, after: page.nextCursor };
    }
    expect(seen).toEqual(["new", "a", "b", "c", "old"]);
  });

  // TEST_SCENARIO: The filter runs before the cut, so a page is full of matching sessions rather than a page of everything with most rows hidden.
  it("filters by category and schedule before cutting the page", () => {
    const all = [
      session("chat", "2026-08-27T15:00:00.000Z"),
      session("term", "2026-08-27T14:00:00.000Z", {
        mode: "terminal",
        type: "schedule_cron",
        scheduleId: "s1",
      }),
      session("other", "2026-08-27T13:00:00.000Z", {
        type: "schedule_cron",
        scheduleId: "s2",
      }),
      session("run", "2026-08-27T12:00:00.000Z", {
        type: "schedule_cron",
        scheduleId: "s1",
      }),
    ];
    const page = pageSessions(all, {
      categories: ["scheduled"],
      scheduleId: "s1",
      limit: 1,
    });
    expect(page.sessions.map((s) => s.sessionId)).toEqual(["run"]);
    expect(page.nextCursor).toBeNull();
  });

  // TEST_SCENARIO: The sidebar's filter on an Agent goes with the page request: Slack and Telegram are told apart, a schedule's chat counts as a schedule, In progress is a running turn and Unread is activity newer than the viewer last saw. The filter runs before the cut, so each page holds up to its limit of matches, however few of the newest sessions match.
  it("narrows a page by channel type and status before cutting it", () => {
    const seen = "2026-08-27T12:00:00.000Z";
    const all = [
      session("chat-new", "2026-08-27T16:00:00.000Z", { seenAt: seen }),
      session("slack-read", "2026-08-27T15:00:00.000Z", {
        type: "channel_slack",
        seenAt: "2026-08-27T15:00:00.000Z",
      }),
      session("telegram", "2026-08-27T14:30:00.000Z", {
        type: "channel_telegram",
        running: true,
      }),
      session("slack-run", "2026-08-27T14:00:00.000Z", {
        type: "channel_slack",
        running: true,
      }),
      session("scheduled-chat", "2026-08-27T13:00:00.000Z", {
        scheduleId: "s1",
        running: true,
      }),
      session("slack-new", "2026-08-27T13:30:00.000Z", {
        type: "channel_slack",
        seenAt: seen,
      }),
    ];
    const ids = (query: SessionListQuery) =>
      pageSessions(all, query).sessions.map((s) => s.sessionId);
    expect(ids({ channelTypes: ["slack"] })).toEqual([
      "slack-read",
      "slack-run",
      "slack-new",
    ]);
    expect(ids({ channelTypes: ["chat"] })).toEqual(["chat-new"]);
    expect(ids({ channelTypes: ["schedule"] })).toEqual(["scheduled-chat"]);
    expect(ids({ status: "running" })).toEqual([
      "telegram",
      "slack-run",
      "scheduled-chat",
    ]);
    expect(ids({ channelTypes: ["slack"], status: "unread" })).toEqual([
      "slack-run",
      "slack-new",
    ]);
    const page = pageSessions(all, { channelTypes: ["slack"], limit: 1 });
    expect(page.sessions.map((s) => s.sessionId)).toEqual(["slack-read"]);
    expect(page.nextCursor).not.toBeNull();
  });

  // TEST_SCENARIO: A one-time task that continued a chat ran its turn in a session it did not open, so the schedule's filter also matches a session that names the schedule among the ones that continued it.
  it("lists a session a schedule continued under that schedule", () => {
    const all = [
      session("chat", "2026-08-27T15:00:00.000Z", {
        continuedScheduleIds: ["once-1"],
      }),
      session("unrelated", "2026-08-27T14:00:00.000Z", {
        continuedScheduleIds: ["once-2"],
      }),
      session("opened", "2026-08-27T13:00:00.000Z", {
        type: "schedule_once",
        scheduleId: "once-1",
      }),
    ];
    const page = pageSessions(all, { scheduleId: "once-1" });
    expect(page.sessions.map((s) => s.sessionId)).toEqual(["chat", "opened"]);
  });
});
