// TEST_OVERVIEW: the service behind an Agent's session procedures, over a fake runtime: the list says what a caller needs to pick a session and nothing about who prompted it or when its owner read it; a rename of a session the runtime does not track is not found; a message goes only into a chat session of the same Agent, never into the session that sends it, and names its sender only when that sender is one of the Agent's own sessions.
import type { Session, SessionMessageEventPayload } from "agent-runtime-api";
import { describe, expect, it, vi } from "vitest";
import { createAgentSessionsService } from "../../modules/agent-sessions/index.js";

const session = (over: Partial<Session> & { sessionId: string }): Session =>
  ({
    mode: "chat",
    type: "regular",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-02T00:00:00.000Z",
    title: null,
    scheduleId: null,
    threadTs: null,
    seenAt: "2026-12-03T00:00:00.000Z",
    runStartedAt: null,
    runTotalMs: 5,
    runCount: 1,
    running: false,
    startedBy: { sub: "owner-1", email: "ada@example.test" },
    lastPrompts: [{ sub: "owner-1", at: "2026-12-02T00:00:00.000Z" }],
    ...over,
  }) as Session;

function world(sessions: Session[], opts: { accepts?: boolean } = {}) {
  const sent: { agentId: string; payload: SessionMessageEventPayload }[] = [];
  const list = vi.fn(
    async (
      _agentId: string,
      query: { sessionId?: string; limit: number },
    ): Promise<Session[]> =>
      query.sessionId
        ? sessions.filter((s) => s.sessionId === query.sessionId)
        : sessions.slice(0, query.limit),
  );
  const service = createAgentSessionsService({
    list,
    setTitle: async (_agentId, input) =>
      sessions.some((s) => s.sessionId === input.sessionId),
    acceptsSessionMessages: async () => opts.accepts ?? true,
    send: async (agentId, payload) => {
      sent.push({ agentId, payload });
    },
  });
  return { service, sent, list };
}

const AGENT = "agent-1";

describe("the list of an Agent's sessions", () => {
  // TEST_SCENARIO: each session is listed with its id, title, type, mode, whether a turn runs and when, and its last activity; who started or prompted it and when its owner read it are left out.
  it("says what picks a session and nothing about who prompted it", async () => {
    const { service } = world([
      session({ sessionId: "s-1", title: "Report", running: true }),
    ]);
    const { sessions } = await service.list({ agentId: AGENT });
    expect(sessions).toEqual([
      {
        sessionId: "s-1",
        title: "Report",
        type: "regular",
        mode: "chat",
        running: true,
        runStartedAt: null,
        createdAt: "2026-12-01T00:00:00.000Z",
        lastActivityAt: "2026-12-02T00:00:00.000Z",
      },
    ]);
  });

  // TEST_SCENARIO: runningOnly keeps the sessions with a turn running, and the limit cuts the list after that.
  it("keeps the running ones and cuts at the limit", async () => {
    const { service } = world([
      session({ sessionId: "s-1", running: true }),
      session({ sessionId: "s-2" }),
      session({ sessionId: "s-3", running: true }),
    ]);
    const running = await service.list({ agentId: AGENT, runningOnly: true });
    expect(running.sessions.map((s) => s.sessionId)).toEqual(["s-1", "s-3"]);
    const one = await service.list({ agentId: AGENT, limit: 1 });
    expect(one.sessions.map((s) => s.sessionId)).toEqual(["s-1"]);
  });
});

describe("renaming a session", () => {
  // TEST_SCENARIO: a session the runtime tracks is renamed or cleared; one it does not is not found.
  it("renames a tracked session and refuses another", async () => {
    const { service } = world([session({ sessionId: "s-1" })]);
    expect(
      await service.rename({ agentId: AGENT, sessionId: "s-1", title: "x" }),
    ).toEqual({ sessionId: "s-1", title: "x" });
    expect(
      await service.rename({ agentId: AGENT, sessionId: "s-1", title: null }),
    ).toEqual({ sessionId: "s-1", title: null });
    await expect(
      service.rename({ agentId: AGENT, sessionId: "nope", title: "x" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("a message between sessions", () => {
  // TEST_SCENARIO: a message into a chat session of the Agent from another of its sessions is queued for that Agent, naming the sender's id, title and type.
  it("queues the message and names a sender of the same Agent", async () => {
    const { service, sent } = world([
      session({ sessionId: "s-1", title: "Planner", type: "schedule_cron" }),
      session({ sessionId: "s-2", running: true }),
    ]);
    const queued = await service.sendMessage({
      agentId: AGENT,
      sessionId: "s-2",
      text: "the plan changed",
      fromSessionId: "s-1",
    });
    expect(queued).toMatchObject({ queued: true, running: true });
    expect(queued.failures).toBeUndefined();
    expect(sent).toEqual([
      {
        agentId: AGENT,
        payload: {
          sessionId: "s-2",
          text: "the plan changed",
          from: { sessionId: "s-1", title: "Planner", type: "schedule_cron" },
        },
      },
    ]);
  });

  // TEST_SCENARIO: a sender the Agent has no session for is left out of the message, so a failed delivery is reported into no session, and the answer says so.
  it("names no sender it does not find among the Agent's sessions", async () => {
    const { service, sent } = world([session({ sessionId: "s-2" })]);
    const queued = await service.sendMessage({
      agentId: AGENT,
      sessionId: "s-2",
      text: "hi",
      fromSessionId: "another-agents-session",
    });
    expect(sent[0]?.payload.from).toEqual({});
    expect(queued.failures).toBeDefined();
  });

  // TEST_SCENARIO: a message to the sending session itself, to a session the Agent does not have, to a terminal session, or to a runtime too old to take one is refused and nothing is queued.
  it("refuses itself, an unknown or terminal session and an old runtime", async () => {
    const sessions = [
      session({ sessionId: "s-1" }),
      session({ sessionId: "t-1", mode: "terminal" }),
    ];
    const { service, sent } = world(sessions);
    const to = (sessionId: string) =>
      service.sendMessage({
        agentId: AGENT,
        sessionId,
        text: "hi",
        fromSessionId: "s-1",
      });
    await expect(to("s-1")).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(to("nope")).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(to("t-1")).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const old = world([session({ sessionId: "s-2" })], { accepts: false });
    await expect(
      old.service.sendMessage({ agentId: AGENT, sessionId: "s-2", text: "hi" }),
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(sent).toEqual([]);
    expect(old.sent).toEqual([]);
  });
});
