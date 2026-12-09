import { describe, expect, it } from "vitest";
import type { InProcessCaller } from "../../modules/acp/infrastructure/in-process-request.js";
import type {
  SessionMetaEntry,
  SessionMetadataStore,
} from "../../modules/acp/infrastructure/session-metadata-store.js";
import { createSessionChanges } from "../../modules/acp/services/session-changes.js";
import { createSessionsService } from "../../modules/acp/services/sessions-service.js";

// TEST_OVERVIEW: the pod's session service — lists sessions from platform metadata without opening a harness, adopts terminal titles from the harness on demand, renames sessions, and reads session history tails.

function fakeStore(): SessionMetadataStore {
  return {
    get: () => undefined,
    set: () => {},
    recordActivity: () => {},
    recordSeen: () => {},
    startRun: () => null,
    finishRun: () => {},
    markFailed: () => {},
    clearFailed: () => {},
    runStartsOf: () => [],
    recordSender: () => {},
    recordContinuation: () => {},
    sendersOf: () => [],
    recordVerdict: () => {},
    verdictsOf: () => [],
    recordCutToolCalls: () => {},
    cutToolCallsOf: () => [],
    copyAttribution: () => {},
    markUnstored: () => {},
    markStored: () => {},
    clearFireEvent: () => {},
    all: () => ({}),
    adopt: () => {},
    tombstone: () => {},
    isTombstoned: () => false,
    findByRef: () => undefined,
  };
}

const noCaller = (): InProcessCaller => {
  throw new Error("list must not open a harness caller");
};

describe("createSessionsService", () => {
  // TEST_SCENARIO: the sessions list reads directly from platform session metadata without opening a harness caller, ordered newest-first with cursor paging and preserving both custom and automatic titles.
  it("lists and pages sessions from metadata without calling a harness", async () => {
    const store = fakeStore();
    store.all = () => ({
      older: {
        meta: { mode: "chat" },
        createdAt: "2026-08-27T09:00:00.000Z",
      },
      newer: {
        meta: {
          mode: "chat",
          title: "Summarize the open pull requests",
          customTitle: "Daily brief",
        },
        createdAt: "2026-08-27T11:00:00.000Z",
      },
    });
    const service = createSessionsService({
      subAgentContextOf: () => ({ harness: "claude-code", inherited: {} }),
      openCaller: noCaller,
      sessionMetadata: store,
      isRunning: () => false,
      changes: createSessionChanges(0),
      sessionFrames: () => ({ frames: [], truncated: false }),
      delegations: { store: () => ({ truncated: false }), read: () => null },
      log: () => {},
    });

    const first = await service.list({ limit: 1 });
    expect(first.sessions.map((s) => s.sessionId)).toEqual(["newer"]);
    expect(first.sessions[0]).toMatchObject({
      title: "Daily brief",
      customTitle: "Daily brief",
      autoTitle: "Summarize the open pull requests",
    });
    expect(first.nextCursor).not.toBeNull();

    const second = await service.list({ after: first.nextCursor! });
    expect(second.sessions.map((s) => s.sessionId)).toEqual(["older"]);
    expect(second.nextCursor).toBeNull();
  });

  // TEST_SCENARIO: the sessions list shows a badge per repository a session touched, with its pull request; the list carries what the changes module recorded for each session, and nothing for a session that edited no repository.
  it("carries the repositories each session touched", async () => {
    const touched = {
      name: "acme/app",
      path: "/home/agent/work/app",
      branch: "feat/x",
      pullRequest: { number: 7, url: "https://github.com/acme/app/pull/7" },
    };
    const store = fakeStore();
    store.all = () => ({
      newer: {
        meta: { mode: "chat" },
        createdAt: "2026-08-27T11:00:00.000Z",
      },
      older: {
        meta: { mode: "chat" },
        createdAt: "2026-08-27T09:00:00.000Z",
      },
    });
    const service = createSessionsService({
      subAgentContextOf: () => ({ harness: "claude-code", inherited: {} }),
      openCaller: noCaller,
      sessionMetadata: store,
      isRunning: () => false,
      changes: createSessionChanges(0),
      sessionFrames: () => ({ frames: [], truncated: false }),
      delegations: { store: () => ({ truncated: false }), read: () => null },
      sessionRepositories: (sessionId) =>
        sessionId === "newer" ? [touched] : [],
      log: () => {},
    });

    const { sessions } = await service.list();

    expect(sessions.find((s) => s.sessionId === "newer")?.repositories).toEqual(
      [touched],
    );
    expect(sessions.find((s) => s.sessionId === "older")).not.toHaveProperty(
      "repositories",
    );
  });

  // TEST_SCENARIO: the agent renames its own session through the platform tool, which knows the session only by its reference; clearing the title hands the row back to the automatic title, and unknown session ids are refused.
  it("sets a title on the session a reference names, clears it with null, and refuses unknown ids", async () => {
    const entries: Record<string, SessionMetaEntry> = {
      s1: { meta: { mode: "chat", ref: "ref-1" }, createdAt: "2026-10-08" },
    };
    const service = createSessionsService({
      subAgentContextOf: () => ({ harness: "claude-code", inherited: {} }),
      openCaller: noCaller,
      sessionMetadata: {
        ...fakeStore(),
        get: (id) => entries[id],
        findByRef: (ref) =>
          Object.keys(entries).find((id) => entries[id]?.meta.ref === ref),
        set: (id, meta) => {
          entries[id] = { ...entries[id]!, meta };
        },
      },
      isRunning: () => false,
      changes: createSessionChanges(0),
      sessionFrames: () => ({ frames: [], truncated: false }),
      delegations: { store: () => ({ truncated: false }), read: () => null },
      log: () => {},
    });

    expect(
      await service.setTitle({ ref: "ref-1", title: "Release notes" }),
    ).toBe(true);
    expect(entries.s1?.meta).toEqual({
      mode: "chat",
      ref: "ref-1",
      customTitle: "Release notes",
    });
    await service.setTitle({ sessionId: "s1", title: null });
    expect(entries.s1?.meta).toEqual({ mode: "chat", ref: "ref-1" });
    expect(await service.setTitle({ ref: "gone", title: "x" })).toBe(false);
    expect(await service.setTitle({ sessionId: "unknown", title: "x" })).toBe(
      false,
    );

    // TEST_SCENARIO: the api-server reads a session's settings by its ref when the session spawns a platform sub-agent; a session with none answers empty settings, an untracked ref null.
    expect((await service.settings({ ref: "ref-1" }))?.settings).toEqual({});
    entries.s1 = {
      ...entries.s1!,
      meta: { ...entries.s1!.meta, settings: { subagentModel: "ibm/gpt-5.5" } },
    };
    expect((await service.settings({ ref: "ref-1" }))?.settings).toEqual({
      subagentModel: "ibm/gpt-5.5",
    });
    expect(await service.settings({ ref: "gone" })).toBeNull();
  });
});

describe("adoptHarnessTitle", () => {
  function titled(meta: SessionMetaEntry["meta"], failedOpens = 0) {
    const entries = new Map<string, SessionMetaEntry>([
      ["term", { meta, createdAt: "2026-10-20T00:00:00.000Z" }],
    ]);
    const asked: unknown[] = [];
    const caller: InProcessCaller = {
      request: async <T>(method: string, params: unknown): Promise<T> => {
        if (method !== "session/list") return {} as T;
        asked.push(params);
        return {
          sessions: [{ sessionId: "term", title: "fix the login\nmore" }],
        } as T;
      },
      notify: () => {},
      notifyUntil: async () => {},
      signal: () => {},
      close: () => {},
    };
    const service = createSessionsService({
      defaultHarness: "claude-code",
      subAgentContextOf: () => ({ harness: "claude-code", inherited: {} }),
      openCaller: () => {
        if (failedOpens-- > 0) throw new Error("the runtime is closed");
        return caller;
      },
      sessionMetadata: {
        ...fakeStore(),
        get: (id) => entries.get(id),
        set: (id, m) => {
          entries.set(id, { ...entries.get(id)!, meta: m });
        },
      },
      isRunning: () => false,
      changes: createSessionChanges(0),
      sessionFrames: () => ({ frames: [], truncated: false }),
      delegations: { store: () => ({ truncated: false }), read: () => null },
      log: () => {},
    });
    return { service, asked, meta: () => entries.get("term")?.meta };
  }

  // TEST_SCENARIO: A terminal Session sends no prompt, so its title is the one its own harness lists; the list is asked of that harness, and the first line is kept as the Session's title.
  it("keeps the harness's title for a terminal session", async () => {
    const t = titled({ mode: "terminal", harness: "copilot" });
    await t.service.adoptHarnessTitle("term");
    expect(t.asked).toEqual([
      { cwd: ".", _meta: { platform: { harness: "copilot" } } },
    ]);
    expect(t.meta()?.title).toBe("fix the login");
  });

  // TEST_SCENARIO: A title a person set wins over the harness's, and a chat Session already takes its title from its first prompt, so neither asks the harness.
  it("leaves a set title and a chat session alone", async () => {
    for (const meta of [
      { mode: "terminal", customTitle: "mine" },
      { mode: "chat" },
    ]) {
      const t = titled(meta);
      await t.service.adoptHarnessTitle("term");
      expect(t.asked).toEqual([]);
      expect(t.meta()?.title).toBeUndefined();
    }
  });

  // TEST_SCENARIO: No channel to the harness opens; the read fails without throwing, and the next read of the same Session asks again.
  it("asks again after no channel to the harness opened", async () => {
    const t = titled({ mode: "terminal", harness: "copilot" }, 1);
    await expect(t.service.adoptHarnessTitle("term")).resolves.toBeUndefined();
    expect(t.meta()?.title).toBeUndefined();
    await t.service.adoptHarnessTitle("term");
    expect(t.meta()?.title).toBe("fix the login");
  });
});

describe("sessions service history read of a windowed transcript", () => {
  const service = (live: { frames: string[]; partial: boolean }) =>
    createSessionsService({
      subAgentContextOf: () => ({ role: "main" }) as never,
      openCaller: () => ({}) as never,
      sessionMetadata: fakeStore(),
      isRunning: () => false,
      changes: createSessionChanges(0),
      sessionFrames: () => ({ ...live, truncated: false }),
      delegations: {} as never,
      historyProvider: { fetch: async () => ["s1", "s2", "s3"] },
      log: () => {},
    });

  // TEST_SCENARIO: a transcript filled from the newest window of the harness's own history holds a tail, not the conversation, so a caller keeping the whole conversation reads the provider instead.
  it("reads the provider for the whole conversation", async () => {
    const read = await service({ frames: ["s3"], partial: true }).history(
      "s",
      {},
    );
    expect(read.frames).toEqual(["s1", "s2", "s3"]);
  });

  // TEST_SCENARIO: the chat's preview of a session nobody opened yet asks for a tail; a provider that reads windows reads only that tail, not the whole history.
  it("reads a tail of a cold session as a window", async () => {
    const windows: unknown[] = [];
    const cold = createSessionsService({
      subAgentContextOf: () => ({ role: "main" }) as never,
      openCaller: () => ({}) as never,
      sessionMetadata: fakeStore(),
      isRunning: () => false,
      changes: createSessionChanges(0),
      sessionFrames: () => ({ frames: [], truncated: false }),
      delegations: {} as never,
      historyProvider: {
        fetch: async () => {
          throw new Error("the whole history was read");
        },
        window: async (_sessionId, ask) => {
          windows.push(ask);
          return { lines: ["w1", "w2", "w3"], older: "c" };
        },
      },
      log: () => {},
    });
    expect(await cold.history("s", { tail: 2 })).toEqual({
      frames: ["w2", "w3"],
      truncated: true,
    });
    expect(windows).toEqual([{ frames: 2 }]);
  });

  it("answers a tail the window holds from the transcript", async () => {
    const read = await service({ frames: ["l2", "l3"], partial: true }).history(
      "s",
      { tail: 2 },
    );
    expect(read.frames).toEqual(["l2", "l3"]);
  });
});
